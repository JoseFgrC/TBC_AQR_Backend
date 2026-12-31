import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';

// Catálogo de grupos (uno por grado, 1 a 6). No se borran: se desactivan (las FK de alumnos y
// materia_grupos impiden borrar uno en uso). Los inactivos no se ofrecen para elegir.
const DUPLICADO = /Ya existe un grupo/;
const conflicto = error => (error.sqlState === '45000' && DUPLICADO.test(error.sqlMessage) ? new AppError('Ya existe un grupo de ese grado', 409) : error);

export default class GruposService {
	static async list() {
		const [result] = await db.query('CALL sp_listar_grupos()');
		return result[0].map(grupo => ({ ...grupo, activo: Boolean(grupo.activo), total_alumnos: Number(grupo.total_alumnos) || 0 }));
	}

	static async findById(id) {
		const [result] = await db.query('CALL sp_obtener_grupo(?)', [id]);
		const [grupo] = result[0];
		if (!grupo) throw new AppError('Grupo no encontrado', 404);
		return { ...grupo, activo: Boolean(grupo.activo), alumnos: result[1], materias: result[2] };
	}

	// Nombre del grupo ("1°A"), o null si no se pidió grupo; 404 si no existe.
	static async nombre(id) {
		if (!id) return null;
		const [rows] = await db.query('SELECT nombre FROM grupos WHERE id = ?', [id]);
		if (!rows[0]) throw new AppError('Grupo no encontrado', 404);
		return rows[0].nombre;
	}

	static async create({ grado }) {
		try {
			const [result] = await db.query('CALL sp_crear_grupo(?)', [grado]);
			return this.findById(result[0][0].id_grupo);
		} catch (error) { throw conflicto(error); }
	}

	static async update(id, { grado }) {
		await this.findById(id);
		try {
			await db.query('CALL sp_actualizar_grupo(?, ?)', [id, grado]);
		} catch (error) { throw conflicto(error); }
		return this.findById(id);
	}

	static async setEstado(id, activo) {
		await this.findById(id);
		await db.query('CALL sp_cambiar_estado_grupo(?, ?)', [id, activo]);
		return this.findById(id);
	}

	// Mueve uno o varios alumnos a un grupo activo (todo o nada). promocion: ver sp_mover_alumnos (mover corrige
	// también su grupo del semestre actual; promover lo conserva si ya tienen calificaciones ahí).
	// conservan_grupo: cuántos siguen en otro grupo en el semestre actual (el panel lo avisa).
	static async mover({ alumnos, id_grupo }, { promocion = false } = {}) {
		const ids = [...new Set(alumnos.map(Number))];
		const [result] = await db.query('CALL sp_mover_alumnos(?, ?, ?)', [JSON.stringify(ids), id_grupo, promocion]);
		const [fila] = result[0];
		return { movidos: Number(fila.movidos) || 0, conservan_grupo: Number(fila.conservan_grupo) || 0 };
	}

	// "Promover grupo" (cambio de ciclo): todos los alumnos activos de un grupo pasan a otro.
	static async promover(id, { id_grupo }) {
		if (Number(id) === Number(id_grupo)) throw new AppError('Elige un grupo distinto', 400);
		const { alumnos } = await this.findById(id);
		const activos = alumnos.filter(alumno => Number(alumno.activo)).map(alumno => alumno.id);
		if (!activos.length) throw new AppError('El grupo no tiene alumnos activos', 400);
		return this.mover({ alumnos: activos, id_grupo }, { promocion: true });
	}
}
