import rateLimit from 'express-rate-limit';

const MINUTE = 60 * 1000;
const tooMany = message => ({ success: false, message });
const base = { standardHeaders: true, legacyHeaders: false };

// Los celulares del escáner y la PC de la directora suelen salir a internet con la misma IP de la
// escuela (NAT). Por eso los límites de las rutas con sesión cuentan por CUENTA, no por IP, y el
// límite por IP es solo una red gruesa contra inundaciones (AUDITORIA.md, M4).

// Todas las peticiones, por IP. Holgado para toda una escuela detrás de una sola IP.
export const apiLimiter = rateLimit({ ...base, windowMs: MINUTE, limit: 600, message: tooMany('Demasiadas peticiones desde esta red. Espera un momento.') });

// Login, por IP: 10 intentos FALLIDOS cada 15 min; los correctos no cuentan, así el personal que
// entra bien no le gasta intentos a nadie.
export const authLimiter = rateLimit({
	...base, windowMs: 15 * MINUTE, limit: 10, skipSuccessfulRequests: true,
	message: tooMany('Demasiados intentos fallidos. Espera unos minutos y vuelve a probar.'),
});

// Clave por cuenta: van DESPUÉS de authenticate (req.user ya existe). Sin sesión no cuentan:
// authenticate ya respondió 401.
const byAccount = req => `cuenta:${req.user.id}`;
const accountOptions = { ...base, keyGenerator: byAccount, skip: req => !req.user };

// Rutas con sesión: 300 por minuto por cuenta (un escáner a ritmo de puerta hace ~30).
export const accountLimiter = rateLimit({ ...accountOptions, windowMs: MINUTE, limit: 300, message: tooMany('Vas muy rápido. Espera un momento.') });
// Cambiar contraseña, restablecer la de otra cuenta y vincular Telegram (piden la contraseña
// actual): 10 cada 15 min por cuenta.
export const passwordLimiter = rateLimit({ ...accountOptions, windowMs: 15 * MINUTE, limit: 10, message: tooMany('Hiciste varios intentos seguidos. Espera unos minutos y vuelve a probar.') });
// Alta de cuentas del personal (/auth/registro): su propio contador, 20 cada 15 min por cuenta.
export const registerLimiter = rateLimit({ ...accountOptions, windowMs: 15 * MINUTE, limit: 20, message: tooMany('Creaste varias cuentas seguidas. Espera unos minutos.') });

// Recuperación de contraseña: un contador por IP y otro por correo (el del correo frena a quien
// cambia de IP para atacar una sola cuenta). Cada llamada crea contadores nuevos.
const recoveryOptions = {
	windowMs: 15 * 60 * 1000,
	standardHeaders: true,
	legacyHeaders: false,
	message: { success: false, message: 'Hiciste varios intentos seguidos. Espera unos minutos y vuelve a probar.' },
};
export const normalizeEmail = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');
export const limitByIp = limit => rateLimit({ ...recoveryOptions, limit });
export const limitByEmail = (limit, windowMs = recoveryOptions.windowMs) =>
	rateLimit({ ...recoveryOptions, windowMs, limit, keyGenerator: req => `email:${normalizeEmail(req.body?.email)}` });
const DAY = 24 * 60 * 60 * 1000;

// Además, tope diario por correo: limita cuántos códigos se pueden adivinar al día contra una cuenta
// (10 códigos × 5 intentos, pero confirmar se corta en 30): ~0.003 % de acertar por día.
export const recoveryRequestLimiters = [limitByIp(5), limitByEmail(3), limitByEmail(10, DAY)];
export const recoveryConfirmLimiters = [limitByIp(20), limitByEmail(10), limitByEmail(30, DAY)];
