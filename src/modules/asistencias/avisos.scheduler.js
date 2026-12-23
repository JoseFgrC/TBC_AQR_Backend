import { db } from '../../config/db.js';
import TelegramService from '../notificaciones/telegram.service.js';
import PadresService from '../padres/padres.service.js';
import { logger } from '../../utils/logger.js';

const INTERVAL_MS = 60_000;
// Intentos (uno por minuto) cuando TODOS los envíos de un alumno fallan por un error temporal
// de Telegram (red, 429, 5xx). Después se deja de intentar ese día (AUDITORIA.md, M5).
export const MAX_TEMPORARY_ATTEMPTS = 5;
let enCurso = null; // la vuelta que se está ejecutando (no se solapan)
let timer = null;

// Intentos fallidos por alumno y día ('id:fecha' -> n). En memoria: un reinicio da otra tanda de
// intentos, lo que es aceptable. Se limpia al cambiar de día.
const failedAttempts = new Map();
let attemptsDay = null;
export const resetAbsenceRetries = () => { failedAttempts.clear(); attemptsDay = null; };

// Avisa a los tutores de los alumnos que aún no registran entrada. sp_alumnos_sin_entrada solo devuelve
// alumnos cuando hoy hay clases, ya pasó la tolerancia, no es hora de salida y el aviso está activo.
// - Error permanente con un tutor (bloqueó el bot, chat inexistente): se desvincula y no se reintenta.
// - Si ningún envío salió y alguno falló por algo temporal: se libera la reserva para reintentar el
//   minuto siguiente, hasta MAX_TEMPORARY_ATTEMPTS veces.
export const sendAbsenceNotices = async () => {
	const [result] = await db.query('CALL sp_alumnos_sin_entrada()');
	const [alumnos, tutores] = result;
	let avisos = 0;
	for (const alumno of alumnos) {
		if (attemptsDay !== alumno.fecha) { failedAttempts.clear(); attemptsDay = alumno.fecha; }
		// Se reserva antes de enviar para no repetir el aviso (reinicios o varias instancias).
		const [reserva] = await db.query('CALL sp_registrar_aviso_falta(?, ?)', [alumno.id, alumno.fecha]);
		if (!reserva[0][0].registrado) continue;
		const chats = tutores.filter(tutor => tutor.id_alumno === alumno.id);
		const envios = await Promise.all(chats.map(tutor => TelegramService.notifyAbsence(tutor.telegram_chat_id, alumno.nombre, alumno)));
		const enviados = envios.filter(envio => envio.ok).length;

		for (const [i, envio] of envios.entries()) {
			if (envio.ok || !envio.permanent) continue;
			const desvinculados = await PadresService.unlinkByChatId(chats[i].telegram_chat_id);
			logger.warn(`Aviso "no llegó": un tutor bloqueó el bot o su chat ya no existe; se desvinculó (${desvinculados})`);
		}

		const temporales = envios.filter(envio => !envio.ok && !envio.permanent).length;
		const key = `${alumno.id}:${alumno.fecha}`;
		if (!enviados && temporales) {
			const intentos = (failedAttempts.get(key) ?? 0) + 1;
			failedAttempts.set(key, intentos);
			if (intentos < MAX_TEMPORARY_ATTEMPTS) {
				// Telegram caído o saturado: se libera para reintentar el siguiente minuto.
				await db.query('DELETE FROM avisos_falta WHERE id_alumno = ? AND fecha = ?', [alumno.id, alumno.fecha]);
				continue;
			}
			logger.warn(`Aviso "no llegó": ${intentos} intentos fallidos para un alumno; no se reintenta hoy`);
		}
		failedAttempts.delete(key);
		await db.query('CALL sp_marcar_aviso_falta(?, ?, ?)', [alumno.id, alumno.fecha, enviados]);
		avisos += enviados;
	}
	if (alumnos.length) logger.info(`Aviso "no llegó": ${alumnos.length} alumno(s) sin entrada, ${avisos} aviso(s) enviados`);
	return { alumnos: alumnos.length, avisos };
};

const tick = () => {
	enCurso ??= sendAbsenceNotices()
		.catch(error => logger.error('Aviso "no llegó"', error.code ?? error.message))
		.finally(() => { enCurso = null; });
	return enCurso;
};

export const startAbsenceScheduler = () => {
	tick();
	timer = setInterval(tick, INTERVAL_MS);
	return timer;
};

// Para el apagado: no programa más vueltas y espera la que esté en curso (así no se cierra el pool
// de MySQL a la mitad de una reserva en avisos_falta).
export const stopAbsenceScheduler = async () => {
	if (timer) clearInterval(timer);
	timer = null;
	await enCurso;
};
