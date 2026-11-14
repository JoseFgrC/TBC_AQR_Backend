// Primero: IPv4 antes que IPv6 y más tiempo por intento de conexión (ver red.js). Así aplica también a
// los scripts y pruebas que cargan Telegram sin pasar por server.js.
import '../../config/red.js';
import { createRequire } from 'node:module';
import { env } from '../../config/env.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { logger } from '../../utils/logger.js';

const require = createRequire(import.meta.url);
const TelegramBot = require('node-telegram-bot-api');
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

let bot = env.telegram.botToken ? new TelegramBot(env.telegram.botToken, { polling: env.telegram.polling }) : null;
bot?.on('polling_error', error => logger.error('Telegram polling', describeTelegramError(error)));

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
		if (bot?.isPolling?.()) await bot.stopPolling({ cancel: true });
	}

	// Solo para pruebas: reemplaza el bot por uno simulado (o null).
	static useBot(fakeBot) {
		bot = fakeBot;
	}

	// Recibe /start [codigo]; el código llega cuando el padre abre t.me/<bot>?start=<codigo>.
	// Solo en chats privados: en grupos y canales se ignora (sin responder), así nadie puede usar un
	// grupo para hacer que el bot conteste en bucle. node-telegram-bot-api no maneja la promesa que
	// devuelve el handler: cualquier error se atrapa aquí para que nunca tumbe el proceso (A1).
	static onStart(handler) {
		bot?.onText(/^\/start(?:\s+(\S+))?/, (message, match) => {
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
		const detalle = programada && asistencia.hora_programada ? ` (${programada}: ${asistencia.hora_programada})` : '';
		return this.notify(chatId, `${alumnoNombre}\n${titulo}\n\n📅 ${fecha}\n🕐 ${hora} hrs${detalle}\n🏫 ${env.schoolName}`);
	}

	// Aviso de que el alumno no ha registrado su entrada cuando ya pasó la tolerancia.
	// Devuelve { ok, permanent } (ver deliver) para que el scheduler decida si reintenta.
	static async notifyAbsence(chatId, alumnoNombre, { fecha, hora_entrada }) {
		const [anio, mes, dia] = String(fecha).split('-');
		return this.deliver(chatId, `${alumnoNombre}\n⚠️ NO ha registrado su entrada hoy\n\n📅 ${dia}/${mes}/${anio}\n🕐 Entrada: ${hora_entrada} hrs\n🏫 ${env.schoolName}\n\nSi llega más tarde, te avisaremos aquí.`);
	}

	// Envía y nunca lanza: { ok: true } o { ok: false, permanent } (permanent: no tiene caso reintentar).
	static async deliver(chatId, text) {
		if (!bot || !chatId) return { ok: false, permanent: false };
		try {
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
