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

// Promedio de las calificaciones capturadas (o visibles, en el portal), en décimas y sin redondear
// (igual que la regla de aprobación).
const promedioDe = valores => {
	const notas = valores.filter(value => value !== null);
	if (!notas.length) return null;
	return Math.floor(notas.reduce((total, value) => total + decimas(value), 0) / notas.length) / 10;
};
export const promedio = materias => promedioDe(materias.flatMap(materia => materia.parciales));

export const resumenDe = materias => ({
	promedio: promedio(materias),
	aprobadas: materias.filter(m => m.estado === 'Aprobada').length,
	reprobadas: materias.filter(m => m.estado === 'Reprobada').length,
	pendientes: materias.filter(m => m.estado === 'Pendiente').length,
});

// Parciales de un semestre con su estado (el portal solo muestra los cerrados).
export const parcialesDe = semestre => [1, 2, 3].map(numero => {
	const periodo = semestre.periodos.find(item => item.numero === numero);
	return { numero, nombre: periodo?.nombre ?? `Parcial ${numero}`, cerrado: Boolean(periodo) && !Number(periodo.abierto) };
});

// Resultado de sp_listar_ciclos / sp_semestres_alumno: semestres (result[0]) con sus parciales (result[1]).
export const semestresConPeriodos = result => result[0].map(semestre => ({
	...semestre, periodos: result[1].filter(periodo => periodo.id_ciclo === semestre.id),
}));

// Semestre por defecto: el actual; si no hay, el más reciente (la lista viene del más reciente al más antiguo).
export const semestrePorDefecto = semestres => semestres.find(item => item.estado === 'actual') ?? semestres[0] ?? null;

// Filtros de Boletas: estado del alumno y búsqueda por nombre sin distinguir mayúsculas ni acentos.
const normalizar = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
export const cumpleEstado = (alumno, estado) => {
	if (estado === 'reprobadas') return alumno.reprobadas > 0;
	if (estado === 'pendientes') return alumno.pendientes > 0;
	if (estado === 'aprobado') return alumno.materias.length > 0 && alumno.aprobadas === alumno.materias.length;
	return true;
};
export const filtrarAlumnos = (alumnos, { estado = 'todos', q = '', bajas = true } = {}) => {
	const buscado = normalizar(q);
	return alumnos.filter(alumno => (bajas || !alumno.baja) && cumpleEstado(alumno, estado) && (!buscado || normalizar(alumno.nombre).includes(buscado)));
};

// Resumen del grupo con los alumnos que se muestran (antes de filtrar por estado o nombre).
export const resumenGrupo = alumnos => ({
	alumnos: alumnos.length,
	promedio: promedioDe(alumnos.map(alumno => alumno.promedio)),
	todo_aprobado: alumnos.filter(alumno => cumpleEstado(alumno, 'aprobado')).length,
	con_reprobadas: alumnos.filter(alumno => alumno.reprobadas > 0).length,
	con_pendientes: alumnos.filter(alumno => alumno.pendientes > 0).length,
});

const SEMESTRE_REPETIDO = 'Ya existe un semestre con ese nombre';
const conNombreUnico = async (promesa, mensaje) => {
	try {
		return await promesa;
	} catch (error) {
		if (error.code === 'ER_DUP_ENTRY') throw new AppError(mensaje, 409);
		throw error;
	}
};

export default class CalificacionesService {
	// ---------- Semestres y parciales ----------
	static async listSemestres() {
		const [result] = await db.query('CALL sp_listar_ciclos()');
		return semestresConPeriodos(result);
	}

	static async findSemestre(id) {
		const semestre = (await this.listSemestres()).find(item => item.id === Number(id));
		if (!semestre) throw new AppError('Semestre no encontrado', 404);
		return semestre;
	}

	static async createSemestre({ nombre, fecha_inicio, fecha_fin, copiar_de = null, actual = false }) {
		const [result] = await conNombreUnico(db.query('CALL sp_crear_semestre(?, ?, ?, ?, ?)',
			[nombre.trim(), fecha_inicio, fecha_fin, copiar_de, Boolean(actual)]), SEMESTRE_REPETIDO);
		return this.findSemestre(result[0][0].id_ciclo);
	}

	// Un nombre vacío conserva el actual. Marcarlo "actual" pasa el anterior a terminado.
	static async updateSemestre(id, { nombre, fecha_inicio, fecha_fin, estado }) {
		const [result] = await conNombreUnico(db.query('CALL sp_guardar_semestre(?, ?, ?, ?, ?)',
			[id, nombre?.trim() || null, fecha_inicio || null, fecha_fin || null, estado || null]), SEMESTRE_REPETIDO);
		if (!result[0][0].id_ciclo) throw new AppError('Semestre no encontrado', 404);
		return this.findSemestre(id);
	}

	static async setPeriodoAbierto(id, abierto) {
		const [result] = await db.query('CALL sp_cambiar_estado_periodo(?, ?)', [id, abierto]);
		if (!result[0][0]) throw new AppError('Periodo no encontrado', 404);
		return result[0][0];
	}

	// ---------- Materias (catálogo) y su asignación a grupos por semestre ----------
	// grupos: los del semestre pedido (por defecto, el actual); usos: en qué semestres y grupos se usó.
	static async listMaterias({ id_semestre } = {}) {
		const idSemestre = id_semestre ?? semestrePorDefecto(await this.listSemestres())?.id ?? null;
		const [result] = await db.query('CALL sp_listar_materias(?)', [idSemestre]);
		return result[0].map(materia => ({
			id: materia.id,
			nombre: materia.nombre,
			activo: materia.activo,
			con_calificaciones: Boolean(Number(materia.con_calificaciones)),
			grupos: result[1].filter(grupo => grupo.id_materia === materia.id).map(grupo => ({ id: grupo.id_grupo, nombre: grupo.grado })),
			usos: result[2].filter(uso => uso.id_materia === materia.id).map(({ id_ciclo, semestre, grupos }) => ({ id_semestre: id_ciclo, semestre, grupos })),
		}));
	}

	static async findMateria(id) {
		const materia = (await this.listMaterias()).find(item => item.id === Number(id));
		if (!materia) throw new AppError('Materia no encontrada', 404);
		return materia;
	}

	// Varias a la vez: crea solo las que no existen (sin distinguir mayúsculas ni acentos).
	static async createMaterias(nombres) {
		const limpios = nombres.map(nombre => nombre.trim().replace(/\s+/g, ' ')).filter(Boolean);
		if (!limpios.length) throw new AppError('Escribe al menos una materia', 400);
		const [result] = await db.query('CALL sp_crear_materias(?)', [JSON.stringify(limpios)]);
		const filas = result[0].map(row => ({ id: row.id, nombre: row.nombre, creada: Boolean(Number(row.creada)) }));
		return { creadas: filas.filter(row => row.creada), existentes: filas.filter(row => !row.creada) };
	}

	// Un nombre vacío conserva el actual.
	static async updateMateria(id, { nombre, activo }) {
		const [result] = await conNombreUnico(db.query('CALL sp_guardar_materia(?, ?, ?)', [id, nombre?.trim() || null, activo ?? null]),
			'Ya existe una materia con ese nombre');
		if (!result[0][0].id_materia) throw new AppError('Materia no encontrada', 404);
		return this.findMateria(id);
	}

	static async deleteMateria(id) {
		const [result] = await db.query('CALL sp_borrar_materia(?)', [id]);
		const { resultado } = result[0][0];
		if (resultado === 'no_existe') throw new AppError('Materia no encontrada', 404);
		if (resultado === 'con_calificaciones') throw new AppError('La materia tiene calificaciones: desactívala en lugar de borrarla', 409);
		// Cualquier otro resultado (p. ej. si el SP cambia) es un error, nunca un éxito silencioso.
		if (resultado !== 'borrada') throw new Error(`sp_borrar_materia devolvió un resultado desconocido: ${resultado}`);
		return { id: Number(id) };
	}

	static async guardarAsignaciones(idSemestre, asignaciones) {
		const datos = asignaciones.map(({ id_materia, id_grupo }) => ({ id_materia: Number(id_materia), id_grupo: Number(id_grupo) }));
		const [result] = await db.query('CALL sp_guardar_asignaciones(?, ?)', [idSemestre, JSON.stringify(datos)]);
		if (result[0][0].asignaciones === null) throw new AppError('Semestre no encontrado', 404);
		return { asignaciones: Number(result[0][0].asignaciones) };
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
	// La directora ve todo lo capturado; parciales dice cuáles siguen abiertos ("En captura" para el alumno).
	static async boleta(idAlumno, idSemestre) {
		const [result] = await db.query('CALL sp_boleta_calificaciones(?, ?)', [idAlumno, idSemestre]);
		if (!result[0][0]) throw new AppError('Alumno no encontrado', 404);
		if (!result[1][0]) throw new AppError('Semestre no encontrado', 404);
		const semestre = await this.findSemestre(idSemestre);
		// Las materias de su grupo de ESE semestre (inscripciones) y las que tengan calificaciones.
		const materias = result[2].map(row => ({
			id: row.id,
			nombre: row.nombre,
			...estadoMateria([toNumber(row.p1), toNumber(row.p2), toNumber(row.p3)]),
		}));
		return {
			alumno: result[0][0],
			semestre: { id: semestre.id, nombre: semestre.nombre, estado: semestre.estado },
			parciales: parcialesDe(semestre),
			materias,
			resumen: resumenDe(materias),
		};
	}

	static async historial(idAlumno) {
		const [result] = await db.query('CALL sp_historial_calificaciones(?)', [idAlumno]);
		if (!result[0][0]) throw new AppError('Alumno no encontrado', 404);
		return {
			alumno: result[0][0],
			cambios: result[1].map(row => ({ ...row, valor_anterior: toNumber(row.valor_anterior), valor_nuevo: toNumber(row.valor_nuevo) })),
		};
	}

	// ---------- Reporte del grupo (Boletas, PDF y Excel) ----------
	// Filtros: estado (todos | reprobadas | pendientes | aprobado), q (nombre) y bajas ("false" las quita;
	// por defecto se incluyen, como en los reportes de antes). resumen: del grupo antes de estado y nombre.
	static async buildReport({ id_grupo, id_semestre, estado = 'todos', q = '', bajas }, { now = new Date() } = {}) {
		const [result] = await db.query('CALL sp_reporte_calificaciones(?, ?)', [id_grupo, id_semestre]);
		if (!result[0][0]) throw new AppError('Semestre no encontrado', 404);
		if (!result[1][0]) throw new AppError('Grupo no encontrado', 404);
		const semestre = result[0][0];
		const conBajas = bajas !== 'false' && bajas !== false;
		const materias = result[3];
		const notas = new Map(result[4].map(row => [`${row.id_alumno}:${row.id_materia}:${row.numero}`, toNumber(row.calificacion)]));
		// Alumnos inscritos en este grupo en ESE semestre (inscripciones): también los que ya se promovieron.
		const todos = result[2].map(alumno => {
			const porMateria = materias.map(materia => ({
				id: materia.id,
				nombre: materia.nombre,
				...estadoMateria([1, 2, 3].map(numero => notas.get(`${alumno.id}:${materia.id}:${numero}`) ?? null)),
			}));
			// baja: dado de baja con calificaciones en el semestre (se conservan en el reporte).
			return {
				id: alumno.id, nombre: alumno.nombre, foto_url: alumno.foto_url ?? null, baja: Number(alumno.activo) === 0,
				materias: porMateria, ...resumenDe(porMateria),
			};
		});
		const visibles = filtrarAlumnos(todos, { bajas: conBajas });
		return {
			grado: result[1][0].nombre,
			semestre,
			materias,
			resumen: resumenGrupo(visibles),
			alumnos: filtrarAlumnos(visibles, { estado, q }),
			filtros: { estado, q, bajas: conBajas },
			generado: now,
		};
	}
}

// "1°" y "Ago 2026 – Ene 2027" -> "calificaciones-1-Ago-2026-Ene-2027.pdf".
export const limpiarNombre = text => String(text ?? '').normalize('NFC').replace(/[°º]/g, '').replace(/[–—]/g, '-')
	.trim().replace(/\s+/g, '-').replace(/-{2,}/g, '-');
export const reportFilename = (report, extension, prefijo = 'calificaciones') =>
	`${prefijo}-${limpiarNombre(report.grado) || 'grupo'}-${limpiarNombre(report.semestre.nombre) || 'semestre'}.${extension}`;
