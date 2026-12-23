import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { hashPassword } from '../../utils/password.js';
import { logger } from '../../utils/logger.js';
import RecuperacionService from './recuperacion.service.js';

export const ROLES = ['directora', 'escaner'];

// Hash bcrypt de un texto aleatorio que nadie conoce, con el mismo costo (12) que hashPassword.
// Si el correo no existe o la cuenta está desactivada, se compara contra este para que el login
// tarde lo mismo y no revele qué correos están registrados (AUDITORIA.md, B3).
export const DUMMY_PASSWORD_HASH = '$2b$12$HJB/bIXRUGes5W7iHsrL.eVKCN4ZjwvDwFDIaF2LZ8CViqA7DU1w.';

// debe_cambiar_password: entró con una contraseña temporal; el panel le pide cambiarla antes de seguir.
const publicUser = row => ({ id: row.id, nombre: row.nombre, email: row.email, rol: row.rol, debe_cambiar_password: Boolean(Number(row.debe_cambiar_password ?? 0)) });

// Contraseña temporal: 3 grupos de 4 sin letras confusas (sin 0/O, 1/I/L), p. ej. "K7PQ-M3XA-9RTW":
// fácil de dictar, ~70 bits, cumple la política (14 caracteres) y solo sirve para entrar y cambiarla.
const ALFABETO_TEMPORAL = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const createPasswordTemporal = () => Array.from({ length: 3 }, () =>
  Array.from({ length: 4 }, () => ALFABETO_TEMPORAL[crypto.randomInt(ALFABETO_TEMPORAL.length)]).join('')).join('-');
// tv: versión de token de la cuenta (admins.token_version); authenticate rechaza las de otra versión.
const signToken = user => jwt.sign({ ...publicUser(user), tv: Number(user.token_version ?? 0) }, env.jwtSecret, { expiresIn: env.jwtExpiresIn, issuer: 'asistencia-escolar' });

export default class AuthService {
  // Desde el panel solo se crea personal de entrada ('escaner'); una directora solo con `npm run crear-admin`.
  static async register({ nombre, email, password }, rol = 'escaner') {
    if (!ROLES.includes(rol)) throw new AppError('Rol inválido', 400);
    const [existing] = await db.query('CALL sp_obtener_admin_por_email(?)', [email]);
    if (existing[0][0]) throw new AppError('El email ya está registrado', 409);
    const [result] = await db.query('CALL sp_crear_admin(?, ?, ?, ?)', [nombre, email, await hashPassword(password), rol]);
    return { id: result[0][0].id_admin, rol };
  }

  static async login({ email, password }) {
    const [result] = await db.query('CALL sp_obtener_admin_por_email(?)', [email]);
    const user = result[0][0];
    // bcrypt se ejecuta SIEMPRE, exista o no la cuenta (mismo tiempo de respuesta).
    const matches = await bcrypt.compare(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!user || !user.activo || !matches) throw new AppError('Credenciales inválidas', 401);
    // Mejor esfuerzo: si no se puede guardar el último acceso, el login sigue y el error queda en el log.
    db.query('CALL sp_registrar_acceso_admin(?)', [user.id])
      .catch(error => logger.error('Último acceso del personal: no se pudo guardar', error.code ?? error.message));
    return { accessToken: signToken(user), user: publicUser(user) };
  }

  static async list() {
    const [result] = await db.query('CALL sp_listar_admins()');
    return result[0].map(row => ({ ...row, activo: Boolean(row.activo) }));
  }

  static async findById(id) {
    const [result] = await db.query('CALL sp_obtener_admin_por_id(?)', [id]);
    if (!result[0][0]) throw new AppError('Cuenta no encontrada', 404);
    return result[0][0];
  }

  // Nadie se desactiva a sí mismo, y nunca se desactiva a la última directora activa.
  static async setStatus(currentUser, id, activo) {
    if (Number(id) === currentUser.id) throw new AppError('No puedes desactivar tu propia cuenta', 400);
    const cuenta = await this.findById(id);
    if (activo || cuenta.rol !== 'directora') {
      await db.query('CALL sp_cambiar_estado_admin(?, ?)', [id, activo]);
      return publicUser(await this.findById(id));
    }
    // Desactivar a una directora: la revisión y el cambio van en una transacción que bloquea las filas de las
    // otras directoras activas (FOR UPDATE), así dos que se desactivan a la vez no dejan a la escuela sin ninguna.
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [otras] = await connection.query("SELECT id FROM admins WHERE rol = 'directora' AND activo = TRUE AND id <> ? FOR UPDATE", [id]);
      if (!otras.length) throw new AppError('La escuela no puede quedarse sin una cuenta de directora activa', 400);
      await connection.query('CALL sp_cambiar_estado_admin(?, ?)', [id, activo]);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return publicUser(await this.findById(id));
  }

  // Cierra todas las sesiones de una cuenta (la propia al cerrar sesión, u otra desde Cuentas).
  static async revokeSessions(id) {
    await db.query('CALL sp_revocar_sesiones_admin(?)', [id]);
    return null;
  }

  // Desde Cuentas solo para el personal de entrada: la propia sesión se cierra con "Cerrar sesión".
  static async revokeUserSessions(currentUser, id) {
    if (Number(id) === currentUser.id) throw new AppError('Para tu propia cuenta usa "Cerrar sesión"', 400);
    const cuenta = await this.findById(id);
    if (cuenta.rol === 'directora') throw new AppError('Las sesiones de una directora no se cierran desde Cuentas', 400);
    return this.revokeSessions(id);
  }

  // La directora restablece la contraseña de otra cuenta: una temporal que genera el servidor (se
  // muestra una sola vez) o la que ella elija. Sus sesiones se cierran y debe cambiarla al entrar.
  static async resetPassword(currentUser, id, password = null) {
    if (Number(id) === currentUser.id) throw new AppError('Para tu propia cuenta usa "cambiar contraseña"', 400);
    // Solo personal de entrada: restablecer a otra directora le daría a quien lo hace la entrada a esa cuenta.
    const cuenta = await this.findById(id);
    if (cuenta.rol === 'directora') throw new AppError('La contraseña de una directora no se restablece desde Cuentas', 400);
    const temporal = password ?? createPasswordTemporal();
    // Una sola sentencia (todo o nada): lo mismo que sp_cambiar_password_admin (contraseña, fecha y
    // token_version, que cierra sus sesiones) y además la marca de temporal.
    await db.query(
      `UPDATE admins SET password_hash = ?, password_cambiado_en = NOW(), token_version = token_version + 1,
              debe_cambiar_password = TRUE WHERE id = ?`,
      [await hashPassword(temporal), id],
    );
    // Anula sus códigos de recuperación pendientes y le avisa (correo o Telegram).
    RecuperacionService.passwordChanged(Number(id));
    return password ? null : { password_temporal: temporal };
  }

  // Solo el nombre de una cuenta del personal de entrada (el correo y el rol no se cambian aquí).
  static async renameUser(id, { nombre }) {
    const cuenta = await this.findById(id);
    if (cuenta.rol !== 'escaner') throw new AppError('Desde Cuentas solo se cambia el nombre del personal de entrada', 400);
    await db.query('UPDATE admins SET nombre = ? WHERE id = ?', [nombre.trim(), id]);
    return publicUser(await this.findById(id));
  }

  // Cambia la propia contraseña; devuelve un token nuevo porque los anteriores dejan de servir.
  // Si tiene Telegram vinculado se le avisa (sin esperar: una falla de Telegram no afecta el cambio).
  static async changePassword(currentUser, { password_actual, password_nueva }) {
    const user = await this.findById(currentUser.id);
    if (!(await bcrypt.compare(password_actual, user.password_hash))) throw new AppError('La contraseña actual no es correcta', 400);
    await db.query('CALL sp_cambiar_password_admin(?, ?)', [user.id, await hashPassword(password_nueva)]);
    RecuperacionService.passwordChanged(user.id);
    // El SP subió token_version: el token nuevo lleva la versión nueva.
    const actualizada = await this.findById(user.id);
    return { accessToken: signToken(actualizada), user: publicUser(actualizada) };
  }

  // "Mi perfil": solo el nombre. Devuelve un token nuevo porque el nombre viaja en él (y en la sesión guardada).
  static async updateNombre(currentUser, { nombre }) {
    await db.query('UPDATE admins SET nombre = ? WHERE id = ?', [nombre.trim(), currentUser.id]);
    const actualizada = await this.findById(currentUser.id);
    return { accessToken: signToken(actualizada), user: publicUser(actualizada) };
  }

  // Para el script de emergencia `npm run restablecer-password` (sin sesión).
  static async resetPasswordByEmail(email, password) {
    const [result] = await db.query('CALL sp_obtener_admin_por_email(?)', [email]);
    const user = result[0][0];
    if (!user) throw new AppError('No existe una cuenta con ese email', 404);
    await db.query('CALL sp_cambiar_password_admin(?, ?)', [user.id, await hashPassword(password)]);
    if (!user.activo) await db.query('CALL sp_cambiar_estado_admin(?, TRUE)', [user.id]);
    await RecuperacionService.passwordChanged(user.id);
    return publicUser(user);
  }
}
