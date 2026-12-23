import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import TelegramService from '../notificaciones/telegram.service.js';
import { resolveRange } from './reporte.service.js';
import { hoy } from '../horarios/horarios.service.js';
import { logger } from '../../utils/logger.js';
import { programarReintentos } from './avisos.cola.js';
import { createQrDinamico, isDinamico, liberarUsado, marcarUsado, verifyQrDinamico, VIGENCIA_CONFIRMACION_S, yaUsado } from '../portal/qr-dinamico.js';

// Debe coincidir con v_minutos_minimos de sp_registrar_asistencia.
const MINUTOS_MINIMOS_SALIDA = 10;

// Contexto del QR rechazado para que el escáner muestre a quién pertenece y cuándo puede salir.
// Mismo criterio de "hoy" que el SP (CURDATE() de MySQL). null si el token no es de ningún alumno.
const scanErrorContext = async token => {
	const [rows] = await db.query(
		`SELECT a.id, a.nombre, a.grado, a.foto_url,
		        DATE_FORMAT(MAX(IF(s.tipo = 'entrada', s.fecha_hora, NULL)), '%H:%i') AS entrada,
		        DATE_FORMAT(MAX(IF(s.tipo = 'salida', s.fecha_hora, NULL)), '%H:%i') AS salida,
		        DATE_FORMAT(MAX(IF(s.tipo = 'entrada', s.fecha_hora, NULL)) + INTERVAL ? MINUTE, '%H:%i') AS salida_permitida_desde,
		        TIME_FORMAT(fn_hora_salida(CURDATE()), '%H:%i') AS hora_salida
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
		hora_salida: row.hora_salida ?? null,
	};
};

// Mensaje del SP cuando la salida es antes de la hora y el escáner no la confirmó.
const SALIDA_SIN_CONFIRMAR = 'SALIDA_ANTICIPADA_SIN_CONFIRMAR';
export const QR_VENCIDO = 'QR del celular vencido: pide al alumno que lo actualice';
export const QR_USADO = 'Este QR del celular ya se usó: espera a que cambie';
export const PORTAL_DESACTIVADO = 'El acceso del alumno al portal está desactivado: usa su credencial impresa';

// QR del celular -> { id, qr_token, vence } del alumno, o error con el motivo (la firma se revisa antes que la fecha).
const resolverQrDinamico = async token => {
	const verificado = verifyQrDinamico(token);
	if (!verificado.ok) throw new AppError(verificado.motivo === 'vencido' ? QR_VENCIDO : 'QR no reconocido', 400);
	if (yaUsado(token)) throw new AppError(QR_USADO, 400);
	// Se aparta ANTES de cualquier await: dos lecturas del mismo QR al mismo tiempo no pasan las dos.
	// Si no se llega a registrar, scan() (o el catch de aquí) lo libera.
	marcarUsado(token, verificado.vence);
	try {
		const [rows] = await db.query(
			'SELECT a.id, a.qr_token, a.activo, c.activo AS acceso FROM alumnos a LEFT JOIN alumno_cuentas c ON c.id_alumno = a.id WHERE a.id = ?',
			[verificado.idAlumno],
		);
		const alumno = rows[0];
		if (!alumno) throw new AppError('QR no reconocido', 400);
		const contexto = () => scanErrorContext(alumno.qr_token).catch(() => undefined);
		if (!Number(alumno.activo)) throw new AppError('Alumno inactivo', 400, undefined, await contexto());
		if (!Number(alumno.acceso)) throw new AppError(PORTAL_DESACTIVADO, 400, undefined, await contexto());
		return { id: alumno.id, qr_token: alumno.qr_token, vence: verificado.vence };
	} catch (error) {
		liberarUsado(token);
		throw error;
	}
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

// notifyAttendance devuelve { ok, permanent } (o true/false); un error lanzado cuenta como temporal.
const normalizar = resultado => (resultado && typeof resultado === 'object'
	? { ok: Boolean(resultado.ok), permanent: Boolean(resultado.permanent) }
	: { ok: resultado === true, permanent: false });

// Si un envío falla por algo temporal,
// aunque ya no se esté esperando, se reintenta en segundo plano; si sale tarde, igual se marca.
export const notifyTutors = async (asistencia, alumnoNombre, tutores, { timeoutMs = SEND_TIMEOUT_MS } = {}) => {
	let marca = null;
	// Si la marca falla, se olvida para que un reintento que sí entregue el aviso la vuelva a intentar.
	const marcar = () => (marca ??= db.query('CALL sp_marcar_notificacion_enviada(?)', [asistencia.id]).catch(error => { marca = null; throw error; }));
	const tarde = promesa => promesa.catch(error => logger.error('Avisos del escaneo', error.code ?? error.message));
	const envios = await Promise.all(tutores.map(async tutor => {
		const chat = tutor.telegram_chat_id;
		// notifyAttendance puede lanzar (falla temporal) o tardar su turno de envío (25/s, 1/s por chat).
		const enviar = () => Promise.resolve().then(() => TelegramService.notifyAttendance(chat, alumnoNombre, asistencia)).then(normalizar, () => normalizar(false));
		const reintentar = () => programarReintentos(enviar, { alSalir: () => tarde(marcar()) });
		const intento = enviar();
		const resultado = await withTimeout(intento, timeoutMs);
		if (resultado === false) { // no terminó a tiempo: se sigue su resultado sin esperarlo
			intento.then(final => { if (final.ok) tarde(marcar()); else if (!final.permanent) reintentar(); });
			return false;
		}
		if (!resultado.ok && !resultado.permanent) reintentar();
		return resultado.ok;
	}));
	const enviados = envios.filter(Boolean).length;
	if (enviados) await marcar();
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
	// token: el QR fijo de la credencial impresa o el QR del celular ("A1...."). Con los dos se aplican
	// las mismas reglas (las de sp_registrar_asistencia). confirmarSalida: el escáner ya preguntó si se
	// registra la salida anticipada.
	static async scan(token, adminId, { confirmarSalida = false } = {}) {
		const dinamico = isDinamico(token) ? await resolverQrDinamico(token) : null;
		const qrToken = dinamico?.qr_token ?? token;
		// Un QR del celular sirve una sola vez: resolverQrDinamico ya lo apartó; se libera si no se registró.
		// sp_registrar_asistencia devuelve: [0] alumno + asistencia, [1] tutores a los que hay que avisar.
		let result;
		try {
			[result] = await db.query('CALL sp_registrar_asistencia(?, ?, ?)', [qrToken, adminId, Boolean(confirmarSalida)]);
		} catch (error) {
			if (dinamico) liberarUsado(token);
			if (error.sqlState !== '45000') throw error;
			const contexto = await scanErrorContext(qrToken).catch(() => undefined);
			if (error.sqlMessage === SALIDA_SIN_CONFIRMAR) {
				// El QR del celular pudo vencer mientras se confirma: se manda uno de confirmación (2 min).
				const confirmacion = dinamico ? createQrDinamico(dinamico.id, { vigenciaS: VIGENCIA_CONFIRMACION_S }).token : undefined;
				throw new AppError(`¿Registrar SALIDA anticipada de ${contexto?.alumno?.nombre ?? 'este alumno'}?`, 409, undefined,
					{ ...contexto, confirmar_salida: true, ...(confirmacion ? { token_confirmacion: confirmacion } : {}) });
			}
			throw new AppError(error.sqlMessage, 400, undefined, contexto);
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

	// Resumen de un día (por defecto hoy) para el inicio de Asistencias. "Inscritos": alumnos dados de alta
	// ese día o antes y que no estaban de baja ese día (un alumno dado de baja después sí cuenta para los
	// días anteriores, como en sp_reporte_asistencia). Los registros se cuentan solo de esos inscritos, así
	// "sin entrada" (inscritos - presentes) no baja por la asistencia de alguien que ya no está.
	static async daySummary({ fecha } = {}) {
		const dia = fecha || hoy();
		const [[{ motivo }]] = await db.query('SELECT fn_motivo_sin_clases(?) AS motivo', [dia]);
		const [[conteo]] = await db.query(
			`WITH inscritos AS (
			   SELECT id FROM alumnos WHERE DATE(creado_en) <= ? AND (activo = TRUE OR DATE(baja_en) >= ?)
			 )
			 SELECT (SELECT COUNT(*) FROM inscritos) AS inscritos,
			        COALESCE(SUM(asi.tipo = 'entrada'), 0) AS presentes,
			        COALESCE(SUM(asi.tipo = 'entrada' AND asi.estado = 'retardo'), 0) AS retardos,
			        COALESCE(SUM(asi.tipo = 'salida'), 0) AS salidas,
			        COALESCE(SUM(asi.tipo = 'salida' AND asi.estado = 'anticipada'), 0) AS anticipadas
			 FROM asistencias asi JOIN inscritos i ON i.id = asi.id_alumno
			 WHERE asi.fecha_hora >= ? AND asi.fecha_hora < ? + INTERVAL 1 DAY`,
			[dia, dia, dia, dia],
		);
		const n = value => Number(value) || 0;
		const inscritos = n(conteo.inscritos);
		const presentes = n(conteo.presentes);
		return {
			fecha: dia,
			sin_clases: motivo ?? null,
			inscritos,
			presentes,
			retardos: n(conteo.retardos),
			salidas: n(conteo.salidas),
			anticipadas: n(conteo.anticipadas),
			sin_entrada: motivo ? 0 : Math.max(inscritos - presentes, 0),
		};
	}

	// Resumen por alumno; por defecto del día 1 del mes actual a hoy.
	static async report({ desde, hasta, alumnoId }) {
		const { desde: inicio, hasta: fin } = resolveRange({ desde, hasta });
		const [result] = await db.query('CALL sp_reporte_asistencia(?, ?, ?)', [inicio, fin, alumnoId || null]);
		return { desde: inicio, hasta: fin, alumnos: result[0] };
	}
}
