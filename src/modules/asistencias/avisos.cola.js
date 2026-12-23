import { logger } from '../../utils/logger.js';

// Reintentos de los avisos del escaneo (entrada/salida) a Telegram. El ritmo de envío (25/s en total y
// 1/s por chat) lo pone TelegramService.deliver para todos los mensajes.
// - Reintentos: un envío que falla por algo temporal (red, 429, 5xx) se reintenta hasta 3 veces,
//   a 1, 3 y 6 minutos del primero (todo dentro de 10 minutos). Los errores permanentes (bloqueó el
//   bot, chat inexistente) no se reintentan. Los timers no frenan el apagado del proceso (unref).
export const REINTENTOS_MS = Object.freeze([60_000, 120_000, 180_000]);

const programados = new Set();

const FALLA_TEMPORAL = { ok: false, permanent: false };
// enviar() puede lanzar o rechazar: eso cuenta como falla temporal.
const intentarEnvio = enviar => Promise.resolve().then(enviar).catch(() => FALLA_TEMPORAL);

// Reintenta enviar() en segundo plano mientras falle por algo temporal. alSalir() se llama si al fin sale.
export const programarReintentos = (enviar, { alSalir, etiqueta = 'Aviso del escaneo', esperas = REINTENTOS_MS } = {}) => {
	const intentar = indice => {
		if (indice >= esperas.length) {
			logger.warn(`${etiqueta}: no se pudo enviar después de ${esperas.length} reintentos`);
			return;
		}
		const timer = setTimeout(async () => {
			programados.delete(timer);
			const resultado = await intentarEnvio(enviar);
			if (resultado?.ok) {
				await Promise.resolve().then(alSalir).catch(error => logger.error(`${etiqueta}: no se pudo marcar como enviado`, error.code ?? error.message));
			} else if (!resultado?.permanent) {
				intentar(indice + 1);
			}
		}, esperas[indice]);
		timer.unref?.();
		programados.add(timer);
	};
	intentar(0);
};

// Para el apagado y las pruebas: cancela los reintentos pendientes.
export const reiniciarCola = () => {
	const cuantos = programados.size;
	for (const timer of programados) clearTimeout(timer);
	programados.clear();
	return cuantos;
};
export const reintentosPendientes = () => programados.size;
