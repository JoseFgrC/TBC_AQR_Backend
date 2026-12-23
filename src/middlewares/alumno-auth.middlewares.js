import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from './error.middlewares.js';

// Sesión del portal del alumno, separada de la del personal (deny by default):
// - Se firma con una clave DERIVADA de JWT_SECRET: un token de alumno no verifica con la clave del
//   personal (authenticate lo rechaza) y uno del personal no verifica aquí.
// - Además lleva audience 'portal-alumno' y tipo 'alumno', y el id va en `sub`, no en `id`.
// - El id del alumno sale SOLO del token: ninguna ruta del portal recibe ids del cliente.
export const ALUMNO_AUDIENCE = 'portal-alumno';
export const TIPO_ALUMNO = 'alumno';
const ISSUER = 'asistencia-escolar';
const SESION_TERMINADA = 'Tu sesión terminó; vuelve a entrar';
const ALUMNO_KEY = crypto.createHmac('sha256', env.jwtSecret).update('aqr:alumno-jwt:v1').digest();

// Mismo largo de sesión que el escáner (JWT_EXPIRES_IN).
export const signAlumnoToken = cuenta => jwt.sign(
	{ tipo: TIPO_ALUMNO, tv: Number(cuenta.token_version ?? 0) },
	ALUMNO_KEY,
	{ algorithm: 'HS256', expiresIn: env.jwtExpiresIn, issuer: ISSUER, audience: ALUMNO_AUDIENCE, subject: String(cuenta.id_alumno) },
);

// Cuenta y alumno; null si no existe.
export const cuentaDeAlumno = async idAlumno => {
	const [rows] = await db.query(
		`SELECT c.id_alumno, c.numero, c.token_version, c.activo, c.password_hash IS NOT NULL AS activada,
		        a.nombre, a.activo AS alumno_activo, a.foto_url, g.nombre AS grupo, a.id_grupo
		 FROM alumno_cuentas c JOIN alumnos a ON a.id = c.id_alumno LEFT JOIN grupos g ON g.id = a.id_grupo
		 WHERE c.id_alumno = ?`,
		[idAlumno],
	);
	return rows[0] ?? null;
};

// Cada petición revisa la cuenta: desactivar el acceso, dar de baja al alumno o generar un código nuevo
// (token_version sube) corta la sesión al instante.
export const authenticateAlumno = async (req, _res, next) => {
	const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null;
	if (!token) return next(new AppError('Inicia sesión para continuar', 401));
	let payload;
	try {
		payload = jwt.verify(token, ALUMNO_KEY, { algorithms: ['HS256'], issuer: ISSUER, audience: ALUMNO_AUDIENCE });
	} catch { return next(new AppError(SESION_TERMINADA, 401)); }
	if (payload.tipo !== TIPO_ALUMNO || !/^[1-9]\d{0,9}$/.test(String(payload.sub))) return next(new AppError(SESION_TERMINADA, 401));

	const cuenta = await cuentaDeAlumno(Number(payload.sub));
	if (!cuenta || !Number(cuenta.activo) || !Number(cuenta.alumno_activo) || !Number(cuenta.activada)
		|| Number(payload.tv ?? -1) !== Number(cuenta.token_version)) {
		return next(new AppError(SESION_TERMINADA, 401));
	}
	req.alumno = { id: cuenta.id_alumno, nombre: cuenta.nombre, numero: cuenta.numero, grupo: cuenta.grupo, id_grupo: cuenta.id_grupo, foto_url: cuenta.foto_url };
	next();
};
