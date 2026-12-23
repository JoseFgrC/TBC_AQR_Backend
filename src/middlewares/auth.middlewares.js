import jwt from 'jsonwebtoken';
import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from './error.middlewares.js';

export const PERMITIDAS_CON_TEMPORAL = new Set(['GET /auth/me', 'PATCH /auth/password', 'POST /auth/logout'].map(ruta => ruta.replace(' ', ` ${env.apiPrefix}`)));

// Además de validar el token, consulta la cuenta: si se desactivó, cambió su contraseña o se cerraron
// sus sesiones (token_version subió) después de emitirse el token, la sesión deja de servir al
// instante. El rol se toma de la BD, no del token.
export const authenticate = async (req, _res, next) => {
	const token = req.headers.authorization?.startsWith('Bearer ')
		? req.headers.authorization.slice(7) : null;
	if (!token) return next(new AppError('Token de autenticación requerido', 401));
	let payload;
	try {
		payload = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'], issuer: 'asistencia-escolar' });
	} catch { return next(new AppError('Token inválido o expirado', 401)); }
	// Deny by default: los tokens del personal no llevan `tipo` ni `aud`. Uno con cualquiera de los dos
	// (p. ej. un token del portal del alumno) nunca es del personal, aunque su id coincida con una cuenta.
	if (payload.tipo !== undefined || payload.aud !== undefined) return next(new AppError('Token inválido o expirado', 401));

	const [result] = await db.query('CALL sp_obtener_admin_por_id(?)', [payload.id]);
	const user = result[0][0];
	if (!user || !user.activo) return next(new AppError('Cuenta desactivada o inexistente', 401));
	if (user.password_cambiado_ts && payload.iat < Number(user.password_cambiado_ts)) {
		return next(new AppError('La contraseña cambió; inicia sesión de nuevo', 401));
	}
	if (Number(payload.tv ?? 0) !== Number(user.token_version ?? 0)) return next(new AppError('La sesión se cerró; inicia sesión de nuevo', 401));
	req.user = { id: user.id, nombre: user.nombre, email: user.email, rol: user.rol };
	// Con una contraseña temporal (la directora la restableció) solo puede ver su sesión, cambiarla o salir.
	if (Number(user.debe_cambiar_password) && !PERMITIDAS_CON_TEMPORAL.has(`${req.method} ${req.originalUrl.split('?')[0]}`)) {
		return next(new AppError('Cambia tu contraseña temporal para continuar', 403, undefined, { debe_cambiar_password: true }));
	}
	next();
};

export const requireRole = (...roles) => (req, _res, next) => {
	if (!roles.includes(req.user?.rol)) return next(new AppError('No tienes permisos para esta operación', 403));
	next();
};
