import { Router } from 'express';
import { accountLimiter, authLimiter, loginEmailLimiter, passwordLimiter, recoveryConfirmLimiters, recoveryRequestLimiters, registerLimiter } from '../../middlewares/rateLimiter.middlewares.js';
import { authenticate, requireRole } from '../../middlewares/auth.middlewares.js';
import { validate, validId } from '../../middlewares/validate.middlewares.js';
import { changePasswordSchema, loginSchema, nombreCuentaSchema, perfilSchema, recoveryConfirmSchema, recoveryRequestSchema, registerSchema, resetPasswordSchema, statusSchema, telegramLinkSchema } from './auth.schemas.js';
import * as controller from './auth.controller.js';

const router = Router();
// Con sesión, los límites cuentan por cuenta y van después de authenticate (M4).
router.post('/login', authLimiter, loginEmailLimiter, validate(loginSchema), controller.login);
router.get('/me', authenticate, accountLimiter, controller.me);
// Cerrar sesión cierra la cuenta en todos sus dispositivos (sube token_version).
router.post('/logout', authenticate, accountLimiter, controller.logout);
router.patch('/password', authenticate, passwordLimiter, validate(changePasswordSchema), controller.changePassword);
// Mi perfil (directora y escáner): solo el nombre; la contraseña va por /password.
router.patch('/perfil', authenticate, accountLimiter, validate(perfilSchema), controller.updatePerfil);

// Recuperar la contraseña con un código (sin sesión): por correo (cualquier cuenta, si hay SMTP) o por el bot
// (solo directoras con Telegram vinculado).
router.get('/recuperar/opciones', controller.recoveryOptions);
router.post('/recuperar/solicitar', ...recoveryRequestLimiters, validate(recoveryRequestSchema), controller.requestRecovery);
router.post('/recuperar/confirmar', ...recoveryConfirmLimiters, validate(recoveryConfirmSchema), controller.confirmRecovery);
// Telegram de la propia cuenta (donde llegan esos códigos).
router.get('/telegram', authenticate, accountLimiter, requireRole('directora'), controller.telegramStatus);
router.post('/telegram/enlace', authenticate, passwordLimiter, requireRole('directora'), validate(telegramLinkSchema), controller.telegramLink);
router.delete('/telegram', authenticate, accountLimiter, requireRole('directora'), controller.telegramUnlink);

// Administración de cuentas: solo la directora. Las cuentas que crea son de personal de entrada.
// La cuenta de directora se crea con `npm run crear-admin`.
router.post('/registro', authenticate, registerLimiter, requireRole('directora'), validate(registerSchema), controller.register);
router.get('/usuarios', authenticate, accountLimiter, requireRole('directora'), controller.listUsers);
router.patch('/usuarios/:id', authenticate, accountLimiter, requireRole('directora'), validId('id'), validate(nombreCuentaSchema), controller.renameUser);
router.patch('/usuarios/:id/estado', authenticate, accountLimiter, requireRole('directora'), validId('id'), validate(statusSchema), controller.setUserStatus);
router.post('/usuarios/:id/sesiones/cerrar', authenticate, accountLimiter, requireRole('directora'), validId('id'), controller.revokeUserSessions);
router.patch('/usuarios/:id/password', authenticate, passwordLimiter, requireRole('directora'), validId('id'), validate(resetPasswordSchema), controller.resetUserPassword);
export default router;
