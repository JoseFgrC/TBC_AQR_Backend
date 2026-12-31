import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { createQrToken } from '../../utils/qr-token.js';
import QrService from '../credenciales/qr.service.js';
import PadresService from '../padres/padres.service.js';
import CuentasAlumnoService from '../portal/cuentas.service.js';
import { deletePhoto, processPhoto, savePhoto } from './fotos.service.js';

export default class AlumnosService {
	// `tutores` es opcional: un alumno mayor de edad o independiente se crea sin tutores.
	// La foto nunca viene en el cuerpo (aunque lo traiga se ignora): solo por POST /:id/foto (M1).
	static async create({ nombre, id_grupo, tutores = [] }) {
		for (const tutor of tutores) await PadresService.findById(tutor.id_padre);
		const token = createQrToken();
		const connection = await db.getConnection();
		try {
			await connection.beginTransaction();
			const [result] = await connection.query('CALL sp_crear_alumno(?, ?, ?, ?)', [nombre, id_grupo, null, token]);
			const id = result[0][0].id_alumno;
			for (const tutor of tutores) await connection.query('CALL sp_asignar_tutor(?, ?, ?)', [id, tutor.id_padre, tutor.parentesco || null]);
			await connection.commit();
			return { id, credencial: await QrService.build(id, token) };
		} catch (error) {
			await connection.rollback();
			throw error;
		} finally {
			connection.release();
		}
	}

	static async list({ search = '', page = 1, limit = 20 }) {
		const [result] = await db.query('CALL sp_listar_alumnos()');
		const term = String(search).trim().toLowerCase();
		const rows = term
			? result[0].filter(alumno => `${alumno.nombre} ${alumno.grado ?? ''} ${alumno.tutores ?? ''}`.toLowerCase().includes(term))
			: result[0];
		const size = Math.min(Math.max(Number(limit) || 20, 1), 100);
		const current = Math.max(Number(page) || 1, 1);
		return { total: rows.length, page: current, limit: size, items: rows.slice((current - 1) * size, current * size) };
	}

	static async findById(id) {
		const [result] = await db.query('CALL sp_obtener_alumno(?)', [id]);
		if (!result[0][0]) throw new AppError('Alumno no encontrado', 404);
		return { ...result[0][0], tutores: result[1] };
	}

	// Primero se valida y recodifica la imagen (400 si no lo es), luego se busca al alumno (404).
	// La foto anterior se borra solo cuando la nueva ya quedó guardada en la BD (B18).
	static async updatePhoto(id, file) {
		if (!file) throw new AppError('Envía una imagen JPG o PNG en el campo "foto" (form-data)', 400);
		const jpeg = await processPhoto(file.buffer);
		const { foto_url: anterior } = await this.findById(id);
		const nueva = await savePhoto(jpeg);
		try {
			await db.query('UPDATE alumnos SET foto_url = ? WHERE id = ?', [nueva, id]);
		} catch (error) {
			await deletePhoto(nueva);
			throw error;
		}
		if (anterior && anterior !== nueva) await deletePhoto(anterior);
		return this.findById(id);
	}

	static async update(id, data) {
		const current = await this.findById(id);
		// sp_actualizar_alumno sobrescribe nombre y grupo, así que se completan con los valores actuales.
		// La foto va en NULL: el SP conserva la actual (COALESCE); solo cambia con POST /:id/foto (M1).
		await db.query('CALL sp_actualizar_alumno(?, ?, ?, ?)', [id, data.nombre ?? current.nombre, data.id_grupo ?? current.id_grupo, null]);
		// baja_en: fecha de la baja (los reportes conservan sus registros hasta ese día; de ahí cuentan los plazos de
		// conservación). motivo_baja: 'baja' o 'egreso'. Los dos se borran al reactivar.
		if (data.activo != null) {
			await db.query('UPDATE alumnos SET activo = ?, baja_en = IF(?, NULL, COALESCE(baja_en, NOW())), motivo_baja = ? WHERE id = ?',
				[data.activo, data.activo, data.activo ? null : (data.motivo_baja ?? 'baja'), id]);
			// Al reactivarlo se inscribe en el semestre actual y los próximos con su grupo (inscripciones).
			if (data.activo) await db.query('CALL sp_inscribir_alumnos(JSON_ARRAY(?), FALSE)', [id]);
		}
		// La baja también quita el acceso al portal y cierra sus sesiones (reactivarlo no lo devuelve solo).
		if (data.activo === false) await CuentasAlumnoService.desactivarPorBaja(id);
		return this.findById(id);
	}

	static async addTutor(id, { id_padre, parentesco }) {
		await this.findById(id);
		await PadresService.findById(id_padre);
		await db.query('CALL sp_asignar_tutor(?, ?, ?)', [id, id_padre, parentesco || null]);
		return this.findById(id);
	}

	static async removeTutor(id, padreId) {
		await this.findById(id);
		const [result] = await db.query('CALL sp_quitar_tutor(?, ?)', [id, padreId]);
		if (!result[0][0].eliminados) throw new AppError('Ese tutor no está asignado a este alumno', 404);
		return this.findById(id);
	}
}
