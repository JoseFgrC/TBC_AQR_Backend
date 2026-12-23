import AuthService from './auth.service.js';
import RecuperacionService, { REQUEST_MESSAGE, REQUEST_MESSAGE_CORREO } from './recuperacion.service.js';
import CorreoService from '../notificaciones/correo.service.js';
import TelegramService from '../notificaciones/telegram.service.js';
import { logger } from '../../utils/logger.js';
import { success } from '../../utils/responses.js';

export const register = async (req, res) => success(res, await AuthService.register(req.validated), 'Personal registrado', 201);
export const login = async (req, res) => success(res, await AuthService.login(req.validated), 'Inicio de sesión correcto');
export const me = async (req, res) => success(res, req.user, 'Sesión activa');
export const logout = async (req, res) => success(res, await AuthService.revokeSessions(req.user.id), 'Sesión cerrada en todos tus dispositivos');
export const revokeUserSessions = async (req, res) => success(res, await AuthService.revokeUserSessions(req.user, req.params.id), 'Se cerraron todas las sesiones de la cuenta');
export const updatePerfil = async (req, res) => success(res, await AuthService.updateNombre(req.user, req.validated), 'Perfil actualizado');
export const changePassword = async (req, res) => success(res, await AuthService.changePassword(req.user, req.validated), 'Contraseña actualizada');
export const listUsers = async (_req, res) => success(res, await AuthService.list(), 'Cuentas');
export const setUserStatus = async (req, res) => success(res, await AuthService.setStatus(req.user, req.params.id, req.validated.activo), 'Estado actualizado');
export const resetUserPassword = async (req, res) => {
	// La temporal solo viaja en esta respuesta: sin caché.
	res.set('Cache-Control', 'no-store');
	return success(res, await AuthService.resetPassword(req.user, req.params.id, req.validated.password ?? null), 'Contraseña restablecida');
};
export const renameUser = async (req, res) => success(res, await AuthService.renameUser(req.params.id, req.validated), 'Nombre actualizado');

// Qué canales de recuperación ofrece la pantalla "¿Olvidaste tu contraseña?" (no depende de la cuenta).
export const recoveryOptions = async (_req, res) => success(res, { correo: CorreoService.enabled, telegram: Boolean(TelegramService.enabled) }, 'Opciones de recuperación');

// Recuperación por Telegram o por correo. Se responde antes de buscar la cuenta, así la respuesta y
// su tiempo son iguales exista o no el correo.
export const requestRecovery = async (req, res) => {
	const canal = req.validated.canal ?? 'telegram';
	success(res, null, canal === 'correo' ? REQUEST_MESSAGE_CORREO : REQUEST_MESSAGE);
	RecuperacionService.request(req.validated.email.trim(), canal)
		.catch(error => logger.error('Recuperación: no se pudo generar el código', error.code ?? error.name));
};
export const confirmRecovery = async (req, res) => {
	const { email, codigo, password } = req.validated;
	await RecuperacionService.confirm({ email: email.trim(), codigo, password });
	return success(res, null, 'Contraseña actualizada. Ya puedes iniciar sesión con la nueva.');
};
export const telegramStatus = async (req, res) => success(res, await RecuperacionService.telegramStatus(req.user.id), 'Telegram de la cuenta');
export const telegramLink = async (req, res) => success(res, await RecuperacionService.createLink(req.user.id, req.validated.password), 'Enlace de vinculación generado', 201);
export const telegramUnlink = async (req, res) => { await RecuperacionService.unlink(req.user.id); return success(res, null, 'Telegram desvinculado'); };
