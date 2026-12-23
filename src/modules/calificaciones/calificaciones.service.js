import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';

// Regla de la escuela: 3 parciales de 0 a 10; la materia se aprueba si la suma es de 24 o más.
// Se cuenta en décimas enteras (8.1 + 7.9 + 8.0 = 240 décimas exactas), sin redondear: 23.9 reprueba.
export const PARCIALES = 3;
export const SUMA_APROBATORIA = 24;

// MySQL devuelve los DECIMAL como texto ("8.5").
const toNumber = value => (value === null || value === undefined ? null : Number(value));
const decimas = value => (value === null ? null : Math.round(value * 10));

export const estadoMateria = parciales => {
	const capturadas = parciales.filter(value => value !== null);
	const suma = capturadas.reduce((total, value) => total + decimas(value), 0);
	let estado = 'Pendiente';
	if (capturadas.length === PARCIALES) estado = suma >= SUMA_APROBATORIA * 10 ? 'Aprobada' : 'Reprobada';
	return { parciales, suma: capturadas.length ? suma / 10 : null, estado };
};

const contarEstados = materias => ({
	aprobadas: materias.filter(m => m.estado === 'Aprobada').length,
	reprobadas: materias.filter(m => m.estado === 'Reprobada').length,
	pendientes: materias.filter(m => m.estado === 'Pendiente').length,
});

const limpiarGrupos = grupos => [...new Set(grupos.map(Number))];

export default class CalificacionesService {
	// ---------- Materias ----------
	static async listMaterias() {
		const [result] = await db.query('CALL sp_listar_materias()');
		return result[0].map(materia => ({
			...materia,
			// [{ id, nombre }] de sus grupos (nombre "1°A" para mostrar).
			grupos: result[1].filter(grupo => grupo.id_materia === materia.id).map(grupo => ({ id: grupo.id_grupo, nombre: grupo.grado })),
		}));
	}

	static async findMateria(id) {
		const materia = (await this.listMaterias()).find(item => item.id === Number(id));
		if (!materia) throw new AppError('Materia no encontrada', 404);
		return materia;
	}

	static async createMateria({ nombre, grupos = [] }) {
		const [result] = await db.query('CALL sp_guardar_materia(?, ?, ?, ?)', [null, nombre.trim(), null, JSON.stringify(limpiarGrupos(grupos))]);
		return this.findMateria(result[0][0].id_materia);
	}

	// Un nombre vacío conserva el actual.
	static async updateMateria(id, { nombre, activo, grupos }) {
		const [result] = await db.query('CALL sp_guardar_materia(?, ?, ?, ?)', [
			id, nombre?.trim() || null, activo ?? null, grupos ? JSON.stringify(limpiarGrupos(grupos)) : null,
		]);
		if (!result[0][0].id_materia) throw new AppError('Materia no encontrada', 404);
		return this.findMateria(id);
	}

	// ---------- Ciclos y parciales ----------
	static async listCiclos() {
		const [result] = await db.query('CALL sp_listar_ciclos()');
		return result[0].map(ciclo => ({ ...ciclo, periodos: result[1].filter(periodo => periodo.id_ciclo === ciclo.id) }));
	}

	static async createCiclo({ nombre }) {
		const [result] = await db.query('CALL sp_crear_ciclo(?)', [nombre.trim()]);
		const id = result[0][0].id_ciclo;
		return (await this.listCiclos()).find(ciclo => ciclo.id === id);
	}

	static async setPeriodoAbierto(id, abierto) {
		const [result] = await db.query('CALL sp_cambiar_estado_periodo(?, ?)', [id, abierto]);
		if (!result[0][0]) throw new AppError('Periodo no encontrado', 404);
		return result[0][0];
	}

	// ---------- Captura ----------
	static async captura({ id_grupo, id_periodo }) {
		const [result] = await db.query('CALL sp_captura_calificaciones(?, ?)', [id_grupo, id_periodo]);
		if (!result[0][0]) throw new AppError('Grupo no encontrado', 404);
		if (!result[1][0]) throw new AppError('Periodo no encontrado', 404);
		return {
			id_grupo: Number(id_grupo),
			grado: result[0][0].nombre,
			periodo: result[1][0],
			alumnos: result[2],
			materias: result[3],
			calificaciones: result[4].map(row => ({ id_alumno: row.id_alumno, id_materia: row.id_materia, calificacion: toNumber(row.calificacion) })),
		};
	}

	// Todo el lote va en una sola llamada: el SP lo guarda en una transacción (todo o nada), revisa que
	// el parcial esté abierto y registra el historial.
	static async guardar({ id_periodo, calificaciones }, registradoPor) {
		const datos = calificaciones.map(({ id_alumno, id_materia, calificacion }) => ({
			id_alumno: Number(id_alumno), id_materia: Number(id_materia), calificacion,
		}));
		const [result] = await db.query('CALL sp_guardar_calificaciones(?, ?, ?)', [id_periodo, registradoPor, JSON.stringify(datos)]);
		return { cambios: Number(result[0][0].cambios) };
	}

	// ---------- Boleta e historial ----------
	static async boleta(idAlumno, idCiclo) {
		const [result] = await db.query('CALL sp_boleta_calificaciones(?, ?)', [idAlumno, idCiclo]);
		if (!result[0][0]) throw new AppError('Alumno no encontrado', 404);
		if (!result[1][0]) throw new AppError('Ciclo no encontrado', 404);
		const materias = result[2].map(row => ({
			id: row.id,
			nombre: row.nombre,
			...estadoMateria([toNumber(row.p1), toNumber(row.p2), toNumber(row.p3)]),
		}));
		return { alumno: result[0][0], ciclo: result[1][0], materias, resumen: contarEstados(materias) };
	}

	static async historial(idAlumno) {
		const [result] = await db.query('CALL sp_historial_calificaciones(?)', [idAlumno]);
		if (!result[0][0]) throw new AppError('Alumno no encontrado', 404);
		return {
			alumno: result[0][0],
			cambios: result[1].map(row => ({ ...row, valor_anterior: toNumber(row.valor_anterior), valor_nuevo: toNumber(row.valor_nuevo) })),
		};
	}

	// ---------- Reporte (PDF y CSV) ----------
	static async buildReport({ id_grupo, id_ciclo }, { now = new Date() } = {}) {
		const [result] = await db.query('CALL sp_reporte_calificaciones(?, ?)', [id_grupo, id_ciclo]);
		if (!result[0][0]) throw new AppError('Ciclo no encontrado', 404);
		if (!result[1][0]) throw new AppError('Grupo no encontrado', 404);
		const grupo = result[1][0].nombre;
		const materias = result[3];
		const notas = new Map(result[4].map(row => [`${row.id_alumno}:${row.id_materia}:${row.numero}`, toNumber(row.calificacion)]));
		const alumnos = result[2].map(alumno => {
			const porMateria = materias.map(materia => ({
				id: materia.id,
				nombre: materia.nombre,
				...estadoMateria([1, 2, 3].map(numero => notas.get(`${alumno.id}:${materia.id}:${numero}`) ?? null)),
			}));
			// baja: dado de baja con calificaciones en el ciclo (se conservan en el reporte).
			return { id: alumno.id, nombre: alumno.nombre, baja: Number(alumno.activo) === 0, materias: porMateria, ...contarEstados(porMateria) };
		});
		return { grado: grupo, ciclo: result[0][0], materias, alumnos, generado: now };
	}
}

// "1°A" y "Semestre 2026-B" -> "calificaciones-1A-Semestre-2026-B.pdf".
export const reportFilename = (report, extension) => {
	const limpio = text => String(text).normalize('NFC').replace(/[°º]/g, '').trim().replace(/\s+/g, '-');
	return `calificaciones-${limpio(report.grado) || 'grupo'}-${limpio(report.ciclo.nombre) || 'ciclo'}.${extension}`;
};
