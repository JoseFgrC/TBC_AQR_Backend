import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import TelegramService from '../notificaciones/telegram.service.js';
import { hoy } from '../horarios/horarios.service.js';
import { logger } from '../../utils/logger.js';

// Debe coincidir con v_minutos_minimos de sp_registrar_asistencia.
const MINUTOS_MINIMOS_SALIDA = 10;

// Contexto del QR rechazado para que el escáner muestre a quién pertenece y cuándo puede salir.
// Mismo criterio de "hoy" que el SP (CURDATE() de MySQL). null si el token no es de ningún alumno.
const scanErrorContext = async token => {
	const [rows] = await db.query(
		`SELECT a.id, a.nombre, a.grado, a.foto_url,
		        DATE_FORMAT(MAX(IF(s.tipo = 'entrada', s.fecha_hora, NULL)), '%H:%i') AS entrada,
		        DATE_FORMAT(MAX(IF(s.tipo = 'salida', s.fecha_hora, NULL)), '%H:%i') AS salida,
		        DATE_FORMAT(MAX(IF(s.tipo = 'entrada', s.fecha_hora, NULL)) + INTERVAL ? MINUTE, '%H:%i') AS salida_permitida_desde
		 FROM alumnos a
		 LEFT JOIN asistencias s ON s.id_alumno = a.id
		   AND s.fecha_hora >= CURDATE() AND s.fecha_hora < CURDATE() + INTERVAL 1 DAY
		 WHERE a.qr_token = ?
		 GROUP BY a.id`,
		[MINUTOS_MINIMOS_SALIDA, token],
	);
	const row = rows[0];
	if (!row) return undefined;
	return {
		alumno: { id: row.id, nombre: row.nombre, grado: row.grado, foto_url: row.foto_url },
		entrada: row.entrada,
		salida: row.salida,
		salida_permitida_desde: row.salida ? null : row.salida_permitida_desde,
	};
};

// Avisos de Telegram de un escaneo: van en segundo plano para que la fila de la puerta no espere
// a Telegram (AUDITORIA.md, M6). Cada envío tiene un tope de 3 s; al terminar todos, si al menos uno
// salió, se marca la asistencia con sp_marcar_notificacion_enviada.
export const SEND_TIMEOUT_MS = 3000;
const pending = new Set();

// Resuelve false si el envío no termina a tiempo (el mensaje podría llegar después, pero no se espera).
const withTimeout = (promise, ms) => {
	let timer;
	const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); });
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

export const notifyTutors = async (asistencia, alumnoNombre, tutores, { timeoutMs = SEND_TIMEOUT_MS } = {}) => {
	const envios = await Promise.all(tutores.map(tutor => withTimeout(
		TelegramService.notifyAttendance(tutor.telegram_chat_id, alumnoNombre, asistencia).catch(() => false),
		timeoutMs,
	)));
	const enviados = envios.filter(Boolean).length;
	if (enviados) await db.query('CALL sp_marcar_notificacion_enviada(?)', [asistencia.id]);
	return enviados;
};

// Lanza los avisos sin esperar; nunca rechaza. Devuelve la promesa (para pruebas y el apagado).
export const queueTutorNotices = (asistencia, alumnoNombre, tutores, options) => {
	const job = notifyTutors(asistencia, alumnoNombre, tutores, options)
		.catch(error => { logger.error('Avisos del escaneo', error.code ?? error.message); return 0; })
		.finally(() => pending.delete(job));
	pending.add(job);
	return job;
};

// Para el apagado ordenado: espera los avisos que aún están en curso.
export const pendingTutorNotices = () => Promise.allSettled([...pending]);

export default class AsistenciasService {
	static async scan(token, adminId) {
		// sp_registrar_asistencia devuelve: [0] alumno + asistencia, [1] tutores a los que hay que avisar.
		let result;
		try {
			[result] = await db.query('CALL sp_registrar_asistencia(?, ?)', [token, adminId]);
		} catch (error) {
			if (error.sqlState !== '45000') throw error;
			throw new AppError(error.sqlMessage, 400, undefined, await scanErrorContext(token).catch(() => undefined));
		}
		const registro = result[0][0];
		const tutores = result[1];
		const asistencia = { id: registro.id_asistencia, tipo: registro.tipo_registrado, estado: registro.estado, hora_programada: registro.hora_programada, fecha_hora: registro.fecha_hora };
		if (tutores.length) queueTutorNotices(asistencia, registro.nombre, tutores);
		return {
			alumno: { id: registro.id, nombre: registro.nombre, grado: registro.grado, foto_url: registro.foto_url },
			// Los avisos quedan EN COLA: todavía no se sabe si llegaron. notificacion_enviada en la BD
			// se marca cuando Telegram confirma al menos uno.
			asistencia: { ...asistencia, tutores_por_avisar: tutores.length },
		};
	}

	static async history({ desde, hasta, alumnoId }) {
		const [result] = await db.query('CALL sp_historial_asistencias(?, ?, ?)', [alumnoId || null, desde || '1000-01-01', hasta || '9999-12-31']);
		return result[0];
	}

	// Resumen por alumno; por defecto del día 1 del mes actual a hoy.
	static async report({ desde, hasta, alumnoId }) {
		const fin = hasta || hoy();
		const inicio = desde || `${fin.slice(0, 8)}01`;
		if (inicio > fin) throw new AppError('"desde" debe ser anterior o igual a "hasta"', 400);
		if ((new Date(fin) - new Date(inicio)) / 86_400_000 > 366) throw new AppError('El rango máximo es de un año', 400);
		const [result] = await db.query('CALL sp_reporte_asistencia(?, ?, ?)', [inicio, fin, alumnoId || null]);
		return { desde: inicio, hasta: fin, alumnos: result[0] };
	}
}
