// Primero: IPv4 antes que IPv6 y más tiempo por intento de conexión (ver red.js). fetch conecta con
// `net`, así que también lo respeta, igual en los scripts y pruebas que no pasan por server.js.
import '../../config/red.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { logger } from '../../utils/logger.js';
import EscuelaService from '../escuela/escuela.service.js';

// Todo el acceso a Telegram está en este archivo: un cliente pequeño de la Bot API con el fetch de
// Node (sin dependencias; antes node-telegram-bot-api, que arrastraba `request` y 9 avisos de npm
// audit, AUDITORIA.md B20). Solo se usan getUpdates, sendMessage y getMe, siempre con texto plano
// (sin parse_mode), así que lo que escriba un padre nunca se interpreta como HTML o Markdown.
// Texto de un error de Telegram para el log, con la causa real y sin datos sensibles.
// "EFATAL: AggregateError" no dice nada: la causa está en error.cause (la petición que falló) y, si
// fallaron IPv4 e IPv6, en un AggregateError con un error de red por intento (código, IP y puerto
// de api.telegram.org). De la API se toma error_code y description. El token nunca sale: se tacha su
// valor y cualquier "bot<id>:<secreto>" (las URLs de la API lo llevan). Sin datos de chats ni mensajes.
const TOKEN_EN_URL = /bot\d+:[A-Za-z0-9_-]+/g;
const MAX_CAUSAS = 5;

const tacharToken = (texto, token) => {
	let limpio = String(texto ?? '');
	if (token) limpio = limpio.split(token).join('<token>');
	return limpio.replace(TOKEN_EN_URL, 'bot<token>');
};

const detalleDeRed = error => {
	const partes = [error.code, error.syscall, error.address && `${error.address}${error.port ? `:${error.port}` : ''}`].filter(Boolean);
	return partes.length ? partes.join(' ') : error.name || 'Error';
};

export const describeTelegramError = (error, token = env.telegram.botToken) => {
	if (!error || typeof error !== 'object') return tacharToken(error, token);
	const partes = [tacharToken(error.message || error.code || error.name, token)];
	const api = error.response?.body;
	if (api && (api.error_code || api.description)) partes.push(`Telegram ${api.error_code ?? '?'}: ${tacharToken(api.description ?? '', token)}`);
	const vistos = new Set([error]);
	let causa = error.cause;
	for (let i = 0; causa && typeof causa === 'object' && !vistos.has(causa) && i < MAX_CAUSAS; i++) {
		vistos.add(causa);
		if (Array.isArray(causa.errors) && causa.errors.length) {
			partes.push(`${causa.name || 'AggregateError'} [${causa.errors.map(detalleDeRed).join(', ')}]`);
		} else {
			partes.push(detalleDeRed(causa));
		}
		causa = causa.cause;
	}
	return tacharToken(partes.join(' | causa: '), token);
};

// ---------- Cliente de la Bot API ----------
// peticionMs: tope de sendMessage y getMe (una conexión colgada no debe frenar el aviso de "no llegó").
// getUpdates espera hasta longPollS en Telegram, así que su tope (getUpdatesMs) debe ser mayor.
export const TIEMPOS = Object.freeze({
	peticionMs: 30_000,
	longPollS: 25,
	getUpdatesMs: 35_000,
	esperaConflictoMs: 60_000, // 409 (otro proceso con el mismo token) o token inválido
	esperaErrorMs: 5_000, // red caída o 5xx al escuchar
	maxRetryAfterS: 5, // 429: se reintenta una vez solo si Telegram pide esperar esto o menos
});
const MAX_DESCRIPCION = 200;

const esperar = (ms, signal) => new Promise(resolve => {
	if (signal?.aborted) return resolve();
	const timer = setTimeout(resolve, ms);
	signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

// Error de la API con la forma que leen isPermanentTelegramError, describeTelegramError y el scheduler.
const errorDeApi = (statusCode, body) => Object.assign(new Error(`ETELEGRAM: ${body.error_code} ${body.description}`), {
	code: 'ETELEGRAM', response: { statusCode, body },
});

export const createTelegramClient = (token, { polling = true, fetchImpl = globalThis.fetch, sleep = esperar, log = logger, tiempos = TIEMPOS } = {}) => {
	const llamar = async (metodo, params, { timeoutMs = tiempos.peticionMs, signal } = {}) => {
		const tope = AbortSignal.timeout(timeoutMs);
		const res = await fetchImpl(`https://api.telegram.org/bot${token}/${metodo}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(params ?? {}),
			signal: signal ? AbortSignal.any([signal, tope]) : tope,
		});
		let body = null;
		try { body = await res.json(); } catch { /* no es JSON: abajo */ }
		if (body?.ok === true) return body.result;
		// Algo que no es una respuesta de la Bot API (un proxy, una página de error): error temporal,
		// sin copiar la respuesta al log.
		if (!body || typeof body !== 'object' || body.ok !== false) {
			throw Object.assign(new Error(`Respuesta inesperada de Telegram (HTTP ${res.status})`), { code: 'ETELEGRAM_RESPUESTA' });
		}
		const retryAfter = Number(body.parameters?.retry_after);
		throw errorDeApi(res.status, {
			ok: false,
			error_code: Number(body.error_code) || res.status,
			description: String(body.description ?? '').slice(0, MAX_DESCRIPCION),
			...(retryAfter > 0 ? { parameters: { retry_after: retryAfter } } : {}),
		});
	};

	// 429: un solo reintento si Telegram pide esperar poco; si pide más, falla como error temporal (el
	// escaneo no espera y el scheduler reintenta el minuto siguiente).
	const llamarConReintento = async (metodo, params) => {
		try {
			return await llamar(metodo, params);
		} catch (error) {
			const espera = error.response?.body?.parameters?.retry_after;
			if (error.response?.body?.error_code !== 429 || !(espera <= tiempos.maxRetryAfterS)) throw error;
			await sleep(espera * 1000);
			return llamar(metodo, params);
		}
	};

	const manejadores = [];
	let offset = 0;
	let control = null;
	let ciclo = null;

	const atender = mensaje => {
		if (typeof mensaje?.text !== 'string') return;
		for (const { regexp, callback } of manejadores) {
			const match = regexp.exec(mensaje.text);
			if (match) callback(mensaje, match);
		}
	};

	const escuchar = async signal => {
		const pedir = { timeout: tiempos.longPollS, allowed_updates: ['message'] };
		while (!signal.aborted) {
			try {
				const updates = await llamar('getUpdates', { ...pedir, offset }, { timeoutMs: tiempos.getUpdatesMs, signal });
				const nuevos = (Array.isArray(updates) ? updates : []).filter(u => Number.isInteger(u?.update_id) && u.update_id >= offset);
				if (!nuevos.length) continue;
				const siguiente = Math.max(...nuevos.map(u => u.update_id)) + 1;
				// Se confirman ANTES de atenderlos: si el proceso se reinicia a la mitad, Telegram no los
				// reenvía y un /start nunca se procesa dos veces. Lo que traiga esta llamada no se atiende
				// aquí: sigue sin confirmar y llega en la siguiente vuelta.
				await llamar('getUpdates', { ...pedir, offset: siguiente, timeout: 0, limit: 1 }, { signal });
				offset = siguiente;
				for (const update of nuevos) atender(update.message);
			} catch (error) {
				if (signal.aborted) break;
				const codigo = error.response?.body?.error_code;
				if (codigo === 409) {
					log.error(`Telegram 409: otro proceso escucha al bot con el mismo token (otra instancia de la API o el bot usado en otra PC). Se vuelve a intentar en ${tiempos.esperaConflictoMs / 1000} s.`);
					await sleep(tiempos.esperaConflictoMs, signal);
				} else if (codigo === 401 || codigo === 404) {
					log.error(`Telegram ${codigo}: el token no es válido (revisa TELEGRAM_BOT_TOKEN en .env). Se vuelve a intentar en ${tiempos.esperaConflictoMs / 1000} s.`);
					await sleep(tiempos.esperaConflictoMs, signal);
				} else {
					log.error('Telegram polling', describeTelegramError(error, token));
					const espera = error.response?.body?.parameters?.retry_after;
					await sleep(codigo === 429 && espera ? espera * 1000 : tiempos.esperaErrorMs, signal);
				}
			}
		}
	};

	return {
		getMe: () => llamarConReintento('getMe'),
		sendMessage: (chatId, text) => llamarConReintento('sendMessage', { chat_id: chatId, text }),
		// Registra un manejador de texto; el primero empieza a escuchar (solo si polling está activo).
		onText(regexp, callback) {
			manejadores.push({ regexp, callback });
			if (!polling || control) return;
			control = new AbortController();
			ciclo = escuchar(control.signal);
		},
		isPolling: () => Boolean(control),
		// Corta el long-poll en curso y espera a que termine la vuelta.
		async stopPolling() {
			if (!control) return;
			control.abort();
			await ciclo;
			control = null;
			ciclo = null;
		},
	};
};

// Solo escucha (getUpdates) el proceso que registra /start (telegram.bot.js, cargado por server.js);
// los scripts que importan este archivo solo envían.
let bot = env.telegram.botToken ? createTelegramClient(env.telegram.botToken, { polling: env.telegram.polling }) : null;

let botUsername;

// Texto del aviso según tipo y estado del registro (sp_registrar_asistencia).
const ATTENDANCE_TEXT = {
	entrada: {
		puntual: { titulo: '✅ ENTRÓ a la escuela' },
		retardo: { titulo: '⚠️ ENTRÓ CON RETARDO a la escuela', programada: 'entrada' },
	},
	salida: {
		puntual: { titulo: '🏠 SALIÓ de la escuela' },
		anticipada: { titulo: '🏠 SALIÓ ANTES de su horario', programada: 'salida' },
	},
};

// '2026-10-02 08:15:00' -> { fecha: '02/10/2026', hora: '08:15' } (la BD guarda hora local de México).
const formatFechaHora = fechaHora => {
	const [fecha, hora] = String(fechaHora).split(' ');
	const [anio, mes, dia] = fecha.split('-');
	return { fecha: `${dia}/${mes}/${anio}`, hora: hora.slice(0, 5) };
};

// Errores de Telegram que no se arreglan reintentando: el usuario bloqueó el bot o borró el chat
// (403), o el chat no existe (400 "chat not found"). Red caída, 429 y 5xx son temporales (M5).
const PERMANENT_400 = /chat not found|user not found|PEER_ID_INVALID|chat_id is empty|bot can't initiate conversation|group chat was (deleted|upgraded)/i;
export const isPermanentTelegramError = error => {
	const status = Number(error?.response?.statusCode ?? error?.response?.body?.error_code);
	const description = String(error?.response?.body?.description ?? error?.message ?? '');
	if (status === 403) return true;
	return status === 400 && PERMANENT_400.test(description);
};

// ---------- Ritmo de envío ----------
// Límites de Telegram para un bot: ~30 mensajes por segundo en total y 1 por segundo a un mismo chat.
// Cada envío pide un turno: nunca más de 25 en cualquier ventana de 1 s (margen bajo los 30) y 1 s
// después del anterior a ese chat. Una ráfaga chica sale de inmediato; 150 avisos de "no llegó" con 2
// tutores salen en ~12 s sin errores 429. Un chat ocupado no frena a los demás.
export const RITMO = Object.freeze({ porSegundo: 25, porChatMs: 1000 });
const turnos = []; // horas (ms) de los envíos programados, en orden
const siguientePorChat = new Map();

// ¿Cabe un envío a la hora `hora` sin pasar de porSegundo en ninguna ventana de 1 s que la contenga?
const cabe = (hora, porSegundo) => {
	const cerca = turnos.filter(t => t > hora - 1000 && t < hora + 1000);
	const inicios = [hora - 999, ...cerca.filter(t => t <= hora)];
	return inicios.every(inicio => cerca.filter(t => t >= inicio && t < inicio + 1000).length < porSegundo);
};

export const reservarTurno = (chatId, { ritmo = RITMO, ahora = Date.now() } = {}) => {
	while (turnos.length && turnos[0] <= ahora - 1000) turnos.shift();
	for (const [chat, libre] of siguientePorChat) if (libre < ahora) siguientePorChat.delete(chat);
	let hora = Math.max(ahora, siguientePorChat.get(chatId) ?? 0);
	// Si no cabe, se prueba justo cuando sale de la ventana el envío más viejo que la llena.
	while (!cabe(hora, ritmo.porSegundo)) hora = turnos.find(t => t > hora - 1000) + 1000;
	const posicion = turnos.findIndex(t => t > hora);
	turnos.splice(posicion === -1 ? turnos.length : posicion, 0, hora);
	siguientePorChat.set(chatId, hora + ritmo.porChatMs);
	return hora;
};
export const reiniciarRitmo = () => { turnos.length = 0; siguientePorChat.clear(); };
const esperarTurno = async chatId => {
	const espera = reservarTurno(String(chatId)) - Date.now();
	if (espera > 0) await new Promise(resolve => { setTimeout(resolve, espera).unref?.(); });
};

export default class TelegramService {
	static get enabled() {
		return Boolean(bot);
	}

	static async username() {
		if (!bot) throw new AppError('Telegram no está configurado (falta TELEGRAM_BOT_TOKEN)', 503);
		botUsername ??= (await bot.getMe()).username;
		return botUsername;
	}

	// Apagado ordenado: deja de pedir mensajes a Telegram.
	static async stopPolling() {
		if (bot?.isPolling?.()) await bot.stopPolling();
	}

	// Para pruebas y la demo de la guía: reemplaza el bot por uno simulado (o null).
	static useBot(fakeBot) {
		bot = fakeBot;
		botUsername = undefined;
		reiniciarRitmo();
	}

	// Recibe /start [codigo]; el código llega cuando el padre abre t.me/<bot>?start=<codigo> (Telegram
	// lo limita a 64 caracteres; un texto distinto o más largo se ignora). Solo en chats privados: en
	// grupos y canales se ignora (sin responder), así nadie puede usar un grupo para hacer que el bot
	// conteste en bucle. Cualquier error del handler se atrapa aquí: nunca tumba el proceso (A1).
	static onStart(handler) {
		bot?.onText(/^\/start(?:\s+(\S{1,64}))?$/, (message, match) => {
			if (message?.chat?.type !== 'private') return;
			Promise.resolve()
				.then(() => handler(String(message.chat.id), match[1]))
				.catch(error => logger.error('Telegram /start', error?.code ?? error?.message ?? String(error)));
		});
	}

	// Avisa a un tutor; sp_registrar_asistencia ya filtra a los que tienen Telegram vinculado y avisos activos.
	static async notifyAttendance(chatId, alumnoNombre, asistencia) {
		const { fecha, hora } = formatFechaHora(asistencia.fecha_hora);
		const { titulo, programada } = ATTENDANCE_TEXT[asistencia.tipo][asistencia.estado ?? 'puntual'];
		const { nombre: escuela } = await EscuelaService.datos();
		const detalle = programada && asistencia.hora_programada ? ` (${programada}: ${asistencia.hora_programada})` : '';
		// { ok, permanent } (ver deliver): asistencias.service.js reintenta los errores temporales.
		return this.deliver(chatId, `${alumnoNombre}\n${titulo}\n\n📅 ${fecha}\n🕐 ${hora} hrs${detalle}\n🏫 ${escuela}`);
	}

	// Aviso de que el alumno no ha registrado su entrada cuando ya pasó la tolerancia.
	// Devuelve { ok, permanent } (ver deliver) para que el scheduler decida si reintenta.
	static async notifyAbsence(chatId, alumnoNombre, { fecha, hora_entrada }) {
		const [anio, mes, dia] = String(fecha).split('-');
		const { nombre: escuela } = await EscuelaService.datos();
		return this.deliver(chatId, `${alumnoNombre}\n⚠️ NO ha registrado su entrada hoy\n\n📅 ${dia}/${mes}/${anio}\n🕐 Entrada: ${hora_entrada} hrs\n🏫 ${escuela}\n\nSi llega más tarde, te avisaremos aquí.`);
	}

	// Envía y nunca lanza: { ok: true } o { ok: false, permanent } (permanent: no tiene caso reintentar).
	static async deliver(chatId, text) {
		if (!bot || !chatId) return { ok: false, permanent: false };
		try {
			await esperarTurno(chatId);
			await bot.sendMessage(chatId, text);
			return { ok: true, permanent: false };
		} catch (error) {
			const permanent = isPermanentTelegramError(error);
			logger.error(`No se pudo enviar Telegram (${permanent ? 'permanente' : 'temporal'})`, describeTelegramError(error));
			return { ok: false, permanent };
		}
	}

	static async notify(chatId, text) {
		return (await this.deliver(chatId, text)).ok;
	}
}
