import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { db } from '../../config/db.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { signAlumnoToken } from '../../middlewares/alumno-auth.middlewares.js';
import { hashPassword } from '../../utils/password.js';
import { logger } from '../../utils/logger.js';
import { DUMMY_PASSWORD_HASH } from '../auth/auth.service.js';
import GruposService from '../grupos/grupos.service.js';
import {
	COLUMNAS_ESTADO, createCodigo, createNumero, DIAS_CODIGO, estadoCuenta, formatCodigo, hashCodigo, MAX_INTENTOS, MINUTOS_BLOQUEO, normalizeCodigo,
} from './cuentas.logic.js';

// Mensajes iguales exista o no el número (no revelan qué números hay).
export const MENSAJE_ACTIVACION = 'Revisa tu número y tu código. Si no funciona, pide uno nuevo en la dirección.';
export const MENSAJE_LOGIN = 'Número o contraseña incorrectos.';
export const ALUMNO_DE_BAJA = 'El alumno está dado de baja: no puede tener acceso al portal. Reactívalo en Alumnos si regresa.';
const SIN_CUENTA = 'El alumno aún no tiene cuenta del portal: genera su código de acceso.';

const mismoHash = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === 64 && b.length === 64
	&& crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

const publicAlumno = fila => ({ nombre: fila.nombre, numero: fila.numero, grupo: fila.grupo ?? null, foto_url: fila.foto_url ?? null });
const sesion = fila => ({ accessToken: signAlumnoToken(fila), alumno: publicAlumno(fila) });

const filaPorNumero = async numero => {
	const [rows] = await db.query(
		`SELECT c.id_alumno, c.numero, c.password_hash, c.token_version, c.codigo_hash, c.intentos, a.nombre, a.foto_url, g.nombre AS grupo,
		        ${COLUMNAS_ESTADO}
		 FROM alumno_cuentas c JOIN alumnos a ON a.id = c.id_alumno LEFT JOIN grupos g ON g.id = a.id_grupo
		 WHERE c.numero = ?`,
		[numero],
	);
	return rows[0] ?? null;
};

// Estado de la cuenta de cada alumno, tenga o no cuenta (LEFT JOIN); se completa con el WHERE.
const SELECT_ESTADO = `SELECT a.id, c.numero, DATE_FORMAT(c.ultimo_acceso, '%Y-%m-%d %H:%i') AS ultimo_acceso,
	        DATE_FORMAT(c.codigo_vence, '%Y-%m-%d %H:%i') AS codigo_vence, ${COLUMNAS_ESTADO}
	 FROM alumnos a LEFT JOIN alumno_cuentas c ON c.id_alumno = a.id`;

const mapEstado = fila => ({
	id_alumno: fila.id_alumno ?? fila.id,
	numero: fila.numero ?? null,
	estado: estadoCuenta(fila.numero ? fila : null),
	bloqueo_temporal: Boolean(Number(fila.bloqueo_temporal)),
	acceso_activo: fila.numero ? Boolean(Number(fila.activo)) : null,
	ultimo_acceso: fila.ultimo_acceso ?? null,
	codigo_vence: fila.codigo_vence ?? null,
});

export default class CuentasAlumnoService {
	// ---------- Directora ----------

	// Código nuevo para un alumno activo. Revoca su contraseña y sus sesiones y reactiva el acceso
	// ("olvidé mi contraseña" = pedir código nuevo). El código en claro solo existe en esta respuesta.
	// cx: el pool o la conexión de una transacción (hojas de acceso).
	static async emitir(alumno, cx = db) {
		const codigo = createCodigo();
		const hash = hashCodigo(codigo);
		// Cuenta existente: código nuevo, sin contraseña, sesiones cerradas y acceso activo. Un UPDATE lee la
		// fila más reciente aunque la transacción sea REPEATABLE READ.
		const reemitir = () => cx.query(
			`UPDATE alumno_cuentas SET password_hash = NULL, token_version = token_version + 1, codigo_hash = ?,
			        codigo_vence = NOW() + INTERVAL ? DAY, intentos = 0, bloqueada_hasta = NULL, activo = 1
			 WHERE id_alumno = ?`,
			[hash, DIAS_CODIGO, alumno.id],
		);
		const [existe] = await cx.query('SELECT numero FROM alumno_cuentas WHERE id_alumno = ?', [alumno.id]);
		if (existe[0]) {
			await reemitir();
		} else {
			// El número es al azar: si choca con el de otro alumno se intenta con otro.
			for (let intento = 1; ; intento++) {
				try {
					await cx.query('INSERT INTO alumno_cuentas (id_alumno, numero, codigo_hash, codigo_vence) VALUES (?, ?, ?, NOW() + INTERVAL ? DAY)',
						[alumno.id, createNumero(), hash, DIAS_CODIGO]);
					break;
				} catch (error) {
					// Otra petición creó la cuenta al mismo tiempo: se emite sobre esa (sin volver a leer con
					// SELECT, que dentro de la transacción vería la foto vieja y repetiría el INSERT sin fin).
					if (error.code === 'ER_DUP_ENTRY' && /PRIMARY/.test(error.sqlMessage ?? '')) { await reemitir(); break; }
					if (error.code !== 'ER_DUP_ENTRY' || intento >= 20) throw error;
				}
			}
		}
		const [[cuenta]] = await cx.query("SELECT numero, DATE_FORMAT(codigo_vence, '%Y-%m-%d %H:%i') AS vence FROM alumno_cuentas WHERE id_alumno = ?", [alumno.id]);
		return { id_alumno: alumno.id, nombre: alumno.nombre, grupo: alumno.grupo ?? null, numero: cuenta.numero, codigo: formatCodigo(codigo), vence: cuenta.vence };
	}

	static async findAlumno(idAlumno) {
		const [rows] = await db.query('SELECT a.id, a.nombre, a.activo, g.nombre AS grupo FROM alumnos a LEFT JOIN grupos g ON g.id = a.id_grupo WHERE a.id = ?', [idAlumno]);
		if (!rows[0]) throw new AppError('Alumno no encontrado', 404);
		return rows[0];
	}

	static async alumnoParaCodigo(idAlumno) {
		const alumno = await this.findAlumno(idAlumno);
		if (!Number(alumno.activo)) throw new AppError(ALUMNO_DE_BAJA, 409);
		return alumno;
	}

	static async generarCodigo(idAlumno) {
		return this.emitir(await this.alumnoParaCodigo(idAlumno));
	}

	// Hojas de acceso: un alumno (id_alumno) o los alumnos activos de un grupo. En un grupo, por defecto
	// solo los que aún no activan su cuenta (reimprimir no debe cerrar la sesión de los que ya entraron), y
	// nunca los que tienen el acceso desactivado (una hoja no debe devolverles el acceso).
	// Todo o nada: los códigos se guardan en una transacción que se confirma solo cuando el PDF ya existe;
	// si algo falla, nadie pierde su contraseña sin que la directora reciba la hoja con su código nuevo.
	// construirPdf(hojas) -> Buffer.
	static async generarHojas({ id_alumno, id_grupo, incluir_activas = false }, construirPdf) {
		let grupo = null;
		let alumnos;
		if (id_alumno) {
			alumnos = [await this.alumnoParaCodigo(id_alumno)];
		} else {
			grupo = await GruposService.nombre(Number(id_grupo));
			[alumnos] = await db.query(
				`SELECT a.id, a.nombre, g.nombre AS grupo FROM alumnos a JOIN grupos g ON g.id = a.id_grupo
				 LEFT JOIN alumno_cuentas c ON c.id_alumno = a.id
				 WHERE a.activo = TRUE AND a.id_grupo = ? AND (c.activo IS NULL OR c.activo = 1) AND (? OR c.password_hash IS NULL)
				 ORDER BY a.nombre, a.id`,
				[Number(id_grupo), Boolean(incluir_activas)],
			);
			if (!alumnos.length) {
				throw new AppError(incluir_activas ? 'No hay alumnos activos con acceso al portal en este grupo.'
					: 'Todos los alumnos activos de este grupo ya activaron su cuenta. Elige "Incluir cuentas activas" para darles códigos nuevos.', 404);
			}
		}
		const connection = await db.getConnection();
		try {
			await connection.beginTransaction();
			const hojas = [];
			for (const alumno of alumnos) hojas.push(await this.emitir(alumno, connection));
			const pdf = await construirPdf(hojas);
			await connection.commit();
			return { grupo, hojas, pdf };
		} catch (error) {
			await connection.rollback();
			throw error;
		} finally {
			connection.release();
		}
	}

	// Estado de la cuenta de cada alumno (todos, o los de un grupo) para la lista de Alumnos.
	static async estados({ id_grupo } = {}) {
		const [rows] = await db.query(`${SELECT_ESTADO} WHERE (? IS NULL OR a.id_grupo = ?) ORDER BY a.id`, [id_grupo ?? null, id_grupo ?? null]);
		return rows.map(mapEstado);
	}

	static async estado(idAlumno) {
		await this.findAlumno(idAlumno);
		const [rows] = await db.query(`${SELECT_ESTADO} WHERE a.id = ?`, [idAlumno]);
		return mapEstado(rows[0]);
	}

	// Desactivar cierra sus sesiones al instante; activar no le devuelve una contraseña olvidada.
	static async setActivo(idAlumno, activo) {
		const alumno = await this.findAlumno(idAlumno);
		if (activo && !Number(alumno.activo)) throw new AppError(ALUMNO_DE_BAJA, 409);
		const [result] = await db.query('UPDATE alumno_cuentas SET activo = ?, token_version = token_version + ? WHERE id_alumno = ?', [activo, activo ? 0 : 1, idAlumno]);
		if (!result.affectedRows) throw new AppError(SIN_CUENTA, 404);
		return this.estado(idAlumno);
	}

	// Dar de baja al alumno también le quita el acceso al portal (AlumnosService.update).
	static async desactivarPorBaja(idAlumno) {
		await db.query('UPDATE alumno_cuentas SET activo = 0, token_version = token_version + 1 WHERE id_alumno = ?', [idAlumno]);
	}

	// ---------- Alumno (sin sesión) ----------

	static async activar({ numero, codigo, password }) {
		const fila = await filaPorNumero(numero.trim());
		const normalizado = normalizeCodigo(codigo);
		const hash = normalizado ? hashCodigo(normalizado) : null;
		const usable = fila && Number(fila.codigo_pendiente) && Number(fila.codigo_vigente) && Number(fila.intentos) < MAX_INTENTOS
			&& Number(fila.activo) && Number(fila.alumno_activo);
		if (!usable || !mismoHash(hash, fila.codigo_hash)) {
			// Cada fallo cuenta contra el código; con MAX_INTENTOS se anula (la directora genera otro).
			if (fila && Number(fila.codigo_pendiente)) await db.query('UPDATE alumno_cuentas SET intentos = LEAST(intentos + 1, 100) WHERE id_alumno = ?', [fila.id_alumno]);
			throw new AppError(MENSAJE_ACTIVACION, 400);
		}
		const passwordHash = await hashPassword(password);
		// Un solo uso: solo actualiza si el código sigue siendo el mismo (dos activaciones a la vez no pasan).
		const [result] = await db.query(
			`UPDATE alumno_cuentas SET password_hash = ?, codigo_hash = NULL, codigo_vence = NULL, intentos = 0, bloqueada_hasta = NULL,
			        token_version = token_version + 1, activada_en = NOW(), ultimo_acceso = NOW()
			 WHERE id_alumno = ? AND codigo_hash = ? AND codigo_vence > NOW()`,
			[passwordHash, fila.id_alumno, fila.codigo_hash],
		);
		if (!result.affectedRows) throw new AppError(MENSAJE_ACTIVACION, 400);
		return sesion({ ...fila, token_version: Number(fila.token_version) + 1 });
	}

	static async login({ numero, password }) {
		const fila = await filaPorNumero(numero.trim());
		// bcrypt SIEMPRE, exista o no la cuenta (mismo tiempo de respuesta).
		const coincide = await bcrypt.compare(password, fila?.password_hash ?? DUMMY_PASSWORD_HASH);
		const puede = fila && fila.password_hash && Number(fila.activo) && Number(fila.alumno_activo) && !Number(fila.bloqueo_temporal);
		if (!puede || !coincide) {
			// MAX_INTENTOS fallos seguidos con la contraseña: bloqueo temporal (no permanente, para que un
			// compañero no pueda dejarlo fuera a propósito). Las dos asignaciones leen el valor anterior.
			if (puede) {
				await db.query(
					`UPDATE alumno_cuentas SET bloqueada_hasta = IF(intentos + 1 >= ?, NOW() + INTERVAL ? MINUTE, bloqueada_hasta),
					        intentos = IF(intentos + 1 >= ?, 0, intentos + 1)
					 WHERE id_alumno = ?`,
					[MAX_INTENTOS, MINUTOS_BLOQUEO, MAX_INTENTOS, fila.id_alumno],
				);
			}
			throw new AppError(MENSAJE_LOGIN, 401);
		}
		// Mejor esfuerzo (como el del personal): el login sigue aunque no se guarde el último acceso.
		db.query('UPDATE alumno_cuentas SET intentos = 0, bloqueada_hasta = NULL, ultimo_acceso = NOW() WHERE id_alumno = ?', [fila.id_alumno])
			.catch(error => logger.error('Último acceso del alumno: no se pudo guardar', error.code ?? error.message));
		return sesion(fila);
	}

	// ---------- Alumno (con sesión) ----------

	static async cambiarPassword(alumno, { password_actual, password_nueva }) {
		const [[fila]] = await db.query('SELECT password_hash FROM alumno_cuentas WHERE id_alumno = ?', [alumno.id]);
		if (!(await bcrypt.compare(password_actual, fila?.password_hash ?? DUMMY_PASSWORD_HASH))) throw new AppError('La contraseña actual no es correcta', 400);
		await db.query('UPDATE alumno_cuentas SET password_hash = ?, token_version = token_version + 1 WHERE id_alumno = ?', [await hashPassword(password_nueva), alumno.id]);
		const [[cuenta]] = await db.query('SELECT id_alumno, token_version FROM alumno_cuentas WHERE id_alumno = ?', [alumno.id]);
		return { accessToken: signAlumnoToken(cuenta), alumno: publicAlumno(alumno) };
	}

	// Cerrar sesión la cierra en todos sus dispositivos.
	static async logout(alumno) {
		await db.query('UPDATE alumno_cuentas SET token_version = token_version + 1 WHERE id_alumno = ?', [alumno.id]);
		return null;
	}
}
