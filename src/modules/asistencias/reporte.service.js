import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { hoy } from '../horarios/horarios.service.js';
import GruposService from '../grupos/grupos.service.js';

// Datos del reporte descargable (PDF y CSV). Solo lee: sp_reporte_asistencia, sp_historial_asistencias
// y los días con clases del periodo con las mismas reglas que el SP (fn_motivo_sin_clases).

// Un ciclo escolar dura menos de un año: el rango no puede pasar de 366 días.
export const MAX_DIAS_RANGO = 366;
// Debajo de este porcentaje el alumno se resalta en el reporte.
export const UMBRAL_ASISTENCIA = 80;

const DAY_MS = 86_400_000;
const n = value => Number(value) || 0; // los SUM de MySQL pueden llegar como texto

// Por defecto, del día 1 del mes actual a hoy (igual que GET /reporte).
export const resolveRange = ({ desde, hasta } = {}, today = hoy()) => {
	const fin = hasta || today;
	const inicio = desde || `${fin.slice(0, 8)}01`;
	if (inicio > fin) throw new AppError('"desde" debe ser anterior o igual a "hasta"', 400);
	if ((Date.parse(fin) - Date.parse(inicio)) / DAY_MS > MAX_DIAS_RANGO) {
		throw new AppError(`El rango máximo es de un ciclo escolar (${MAX_DIAS_RANGO} días)`, 400);
	}
	return { desde: inicio, hasta: fin };
};

// Mismo criterio que el CTE "clases" de sp_reporte_asistencia: días con clases hasta hoy; el de hoy
// cuenta solo cuando ya pasó la hora de entrada más la tolerancia.
const CLASS_DAYS_SQL = `
	WITH RECURSIVE dias AS (
		SELECT CAST(? AS DATE) AS fecha
		UNION ALL
		SELECT fecha + INTERVAL 1 DAY FROM dias WHERE fecha < LEAST(CAST(? AS DATE), CURDATE())
	)
	SELECT DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha FROM dias
	WHERE fecha <= CURDATE()
	  AND fn_motivo_sin_clases(fecha) IS NULL
	  AND (fecha < CURDATE() OR NOW() >= TIMESTAMP(fecha, fn_hora_entrada(fecha))
	       + INTERVAL (SELECT tolerancia_minutos FROM configuracion WHERE id = 1) MINUTE)
	ORDER BY fecha`;

// "Elena Paz (baja)" en los PDF y CSV.
export const nombreConBaja = alumno => `${alumno.nombre}${alumno.baja ? ' (baja)' : ''}`;

export const porcentaje = (parte, total) => (n(total) ? Math.round((n(parte) / n(total)) * 1000) / 10 : null);

const byNombre = (a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es', { sensitivity: 'base' }) || a.id - b.id;

export const toAlumnoRow = row => {
	const alumno = {
		id: row.id,
		nombre: row.nombre,
		grado: row.grado ?? '',
		dias_clase: n(row.dias_clase),
		asistencias: n(row.asistencias),
		faltas: n(row.faltas),
		retardos: n(row.retardos),
		salidas_anticipadas: n(row.salidas_anticipadas),
		fechas_falta: String(row.fechas_falta || '').split(/[,\s]+/).filter(Boolean),
		// Dado de baja: sus registros se conservan y sus días de clase terminan el día de la baja.
		baja: Number(row.activo) === 0,
	};
	alumno.porcentaje = porcentaje(alumno.asistencias, alumno.dias_clase);
	alumno.bajo = alumno.porcentaje !== null && alumno.porcentaje < UMBRAL_ASISTENCIA;
	return alumno;
};

export const summarize = (alumnos, diasHabiles) => {
	const total = { dias_habiles: diasHabiles, alumnos: alumnos.length, dias_clase: 0, asistencias: 0, faltas: 0, retardos: 0, salidas_anticipadas: 0, bajo_umbral: 0 };
	for (const alumno of alumnos) {
		for (const key of ['dias_clase', 'asistencias', 'faltas', 'retardos', 'salidas_anticipadas']) total[key] += alumno[key];
		if (alumno.bajo) total.bajo_umbral++;
	}
	return { ...total, porcentaje: porcentaje(total.asistencias, total.dias_clase) };
};

const hhmm = fechaHora => String(fechaHora || '').slice(11, 16) || null;

// Día por día de un alumno: días con clases del periodo + días en que haya registros aunque no
// fueran de clases. Antes de su alta no hay faltas (no aparecen en fechas_falta del SP).
export const buildDetail = (alumno, classDays, registros) => {
	const porDia = new Map();
	for (const registro of registros) {
		const fecha = String(registro.fecha_hora).slice(0, 10);
		const dia = porDia.get(fecha) ?? {};
		dia[registro.tipo] = registro;
		porDia.set(fecha, dia);
	}
	const faltas = new Set(alumno.fechas_falta);
	const fechas = [...new Set([...classDays, ...porDia.keys()])].sort();
	return fechas.map(fecha => {
		const { entrada, salida } = porDia.get(fecha) ?? {};
		let estado;
		if (entrada) estado = entrada.estado === 'retardo' ? 'Retardo' : 'Asistencia';
		else if (faltas.has(fecha)) estado = 'Falta';
		else if (salida) estado = 'Sin entrada';
		else estado = 'Sin registro';
		if (salida?.estado === 'anticipada') estado += ' · salida anticipada';
		return { fecha, entrada: hhmm(entrada?.fecha_hora), salida: hhmm(salida?.fecha_hora), estado };
	});
};

// { desde, hasta, alumnoId?, id_grupo? } -> todo lo que necesitan el PDF y el CSV.
// grado: nombre del grupo ("1°A") para el encabezado y el nombre del archivo.
export const buildReport = async (filters, { today = hoy(), now = new Date() } = {}) => {
	const { desde, hasta } = resolveRange(filters, today);
	const alumnoId = filters.alumnoId ? Number(filters.alumnoId) : null;
	const idGrupo = filters.id_grupo ? Number(filters.id_grupo) : null;
	const grado = await GruposService.nombre(idGrupo);

	const [result] = await db.query('CALL sp_reporte_asistencia(?, ?, ?)', [desde, hasta, alumnoId]);
	const [classRows] = await db.query(CLASS_DAYS_SQL, [desde, hasta]);
	const classDays = classRows.map(row => row.fecha);

	const alumnos = result[0].filter(row => !idGrupo || Number(row.id_grupo) === idGrupo).map(toAlumnoRow).sort(byNombre);
	if (alumnoId && !alumnos.length && !idGrupo) throw new AppError('Alumno no encontrado o dado de baja', 404);

	let detalle = null;
	if (alumnoId && alumnos.length === 1) {
		const [historial] = await db.query('CALL sp_historial_asistencias(?, ?, ?)', [alumnoId, desde, hasta]);
		detalle = buildDetail(alumnos[0], classDays, historial[0]);
	}

	return {
		desde,
		hasta,
		// Los días después de hoy todavía no cuentan.
		hastaEfectivo: hasta > today ? today : hasta,
		grado,
		alumno: alumnoId ? (alumnos[0] ?? null) : null,
		generado: now,
		dias_habiles: classDays,
		resumen: summarize(alumnos, classDays.length),
		alumnos,
		detalle,
	};
};

// "1°A" -> "1A"; sin grado: "todos" o "alumno-7". Para el nombre del archivo.
export const reportFilename = (report, extension) => {
	const etiqueta = report.grado
		? report.grado.normalize('NFC').replace(/[°º]/g, '').trim().replace(/\s+/g, '-')
		: report.alumno ? `alumno-${report.alumno.id}` : 'todos';
	return `reporte-asistencia-${etiqueta || 'grupo'}-${report.desde}-al-${report.hasta}.${extension}`;
};
