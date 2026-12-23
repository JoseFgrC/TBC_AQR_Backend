import QRCode from 'qrcode';
import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { createQrToken } from '../../utils/qr-token.js';
import GruposService from '../grupos/grupos.service.js';

export const ALUMNO_DE_BAJA = 'El alumno está dado de baja: su credencial no se muestra, imprime ni regenera. Reactívalo en Alumnos si regresa.';

export default class QrService {
	static async build(alumnoId, token) {
		return { alumnoId: Number(alumnoId), token, qrDataUrl: await QRCode.toDataURL(token) };
	}

	// A un alumno dado de baja no se le muestra, imprime ni regenera la credencial (su QR ya se rechaza al escanear).
	static async findAlumno(alumnoId, { soloActivo = true } = {}) {
		const [rows] = await db.query('SELECT id, nombre, grado, foto_url, qr_token, activo FROM alumnos WHERE id = ?', [alumnoId]);
		if (!rows[0]) throw new AppError('Alumno no encontrado', 404);
		if (soloActivo && Number(rows[0].activo) === 0) throw new AppError(ALUMNO_DE_BAJA, 409);
		return rows[0];
	}

	static async current(alumnoId) {
		const alumno = await this.findAlumno(alumnoId);
		return this.build(alumno.id, alumno.qr_token);
	}

	static async regenerate(alumnoId, motivo = 'Regeneración manual') {
		await this.findAlumno(alumnoId);
		const token = createQrToken();
		await db.query('CALL sp_regenerar_qr(?, ?, ?)', [alumnoId, token, motivo]);
		return this.build(alumnoId, token);
	}

	static async forPrint(alumnoId) {
		const { activo: _activo, ...alumno } = await this.findAlumno(alumnoId);
		return alumno;
	}

	// Todos los activos o los de un grupo (id_grupo). grupo: su nombre para el archivo ("1°A").
	static async forPrintBatch(idGrupo) {
		const grupo = await GruposService.nombre(idGrupo);
		const [rows] = await db.query(
			`SELECT a.id, a.nombre, a.grado, a.foto_url, a.qr_token FROM alumnos a LEFT JOIN grupos g ON g.id = a.id_grupo
			 WHERE a.activo = TRUE AND (? IS NULL OR a.id_grupo = ?) ORDER BY g.grado, a.nombre`,
			[idGrupo, idGrupo],
		);
		if (!rows.length) throw new AppError('No hay alumnos activos para imprimir', 404);
		return { alumnos: rows, grupo };
	}

	static async history(alumnoId) {
		await this.findAlumno(alumnoId, { soloActivo: false });
		const [rows] = await db.query('SELECT id, qr_token_anterior, motivo, fecha FROM credenciales_historial WHERE id_alumno = ? ORDER BY fecha DESC, id DESC', [alumnoId]);
		return rows;
	}
}
