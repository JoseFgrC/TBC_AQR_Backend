import rateLimit from 'express-rate-limit';

const MINUTE = 60 * 1000;
const tooMany = message => ({ success: false, message });
const base = { standardHeaders: true, legacyHeaders: false };
export const normalizeEmail = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');

// Los celulares del escáner y la PC de la directora suelen salir a internet con la misma IP de la
// escuela (NAT). Por eso los límites de las rutas con sesión cuentan por CUENTA, no por IP, y el
// límite por IP es solo una red gruesa contra inundaciones (AUDITORIA.md, M4).

// Todas las peticiones, por IP: solo una red contra inundaciones. Toda la escuela (escáneres, celulares de
// los alumnos, PC de la dirección) sale con la misma IP pública: con 600/min, en la prueba de capacidad
// (2026-12-23) 900 peticiones de otros dispositivos hicieron que 27 de 60 escaneos recibieran 429. Ahora
// 3000/min, y dos rutas no cuentan aquí porque ya tienen su propio límite (y sin token válido se
// rechazan sin consultar la BD):
// - POST /asistencias/escanear (accountLimiter, por cuenta): ningún otro dispositivo puede frenar la puerta;
// - GET /alumno/credencial (alumnoLimiter, por alumno): cada celular abierto la pide cada 30 s.
// Los logins tienen sus propios límites por IP y por cuenta (no los afloja este valor).
export const esCredencialDelAlumno = req => req.method === 'GET' && /\/alumno\/credencial\/?$/.test(req.path);
export const esEscaneo = req => req.method === 'POST' && /\/asistencias\/escanear\/?$/.test(req.path);
export const apiLimiter = rateLimit({ ...base, windowMs: MINUTE, limit: 3000, skip: req => esCredencialDelAlumno(req) || esEscaneo(req), message: tooMany('Demasiadas peticiones desde esta red. Espera un momento.') });

// Login, por IP: 10 intentos FALLIDOS cada 15 min; los correctos no cuentan, así el personal que
// entra bien no le gasta intentos a nadie.
export const authLimiter = rateLimit({
	...base, windowMs: 15 * MINUTE, limit: 10, skipSuccessfulRequests: true,
	message: tooMany('Demasiados intentos fallidos. Espera unos minutos y vuelve a probar.'),
});
// Login, por correo: 30 fallidos cada 15 min, para quien rota IPs contra una sola cuenta. Holgado
// para que nadie bloquee a la directora con unos cuantos intentos a propósito.
export const loginEmailLimiter = rateLimit({
	...base, windowMs: 15 * MINUTE, limit: 30, skipSuccessfulRequests: true,
	keyGenerator: req => `login:${normalizeEmail(req.body?.email)}`,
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
export const limitByIp = limit => rateLimit({ ...recoveryOptions, limit });
export const limitByEmail = (limit, windowMs = recoveryOptions.windowMs) =>
	rateLimit({ ...recoveryOptions, windowMs, limit, keyGenerator: req => `email:${normalizeEmail(req.body?.email)}` });
const DAY = 24 * 60 * 60 * 1000;

// Además, tope diario por correo: limita cuántos códigos se pueden adivinar al día contra una cuenta
// (10 códigos × 5 intentos, pero confirmar se corta en 30): ~0.003 % de acertar por día.
export const recoveryRequestLimiters = [limitByIp(5), limitByEmail(3), limitByEmail(10, DAY)];
export const recoveryConfirmLimiters = [limitByIp(20), limitByEmail(10), limitByEmail(30, DAY)];

// ---------- Portal del alumno ----------
// Por IP, holgado: toda la escuela sale con la misma IP (300 alumnos que se equivocan una o dos veces al
// empezar el ciclo no deben bloquear a los demás; con 60 la prueba de capacidad bloqueó un login correcto).
// Por número de alumno, estricto (10): frena a quien prueba contraseñas o códigos contra una cuenta.
// Solo cuentan los fallidos.
const porNumero = req => `numero:${String(req.body?.numero ?? '').trim().slice(0, 12)}`;
const intentosAlumno = tooMany('Demasiados intentos. Espera unos minutos y vuelve a probar.');
const fallidos = { ...base, windowMs: 15 * MINUTE, skipSuccessfulRequests: true, message: intentosAlumno };
export const alumnoLoginLimiters = [
	rateLimit({ ...fallidos, limit: 300 }),
	rateLimit({ ...fallidos, limit: 10, keyGenerator: porNumero }),
];
export const alumnoActivarLimiters = [
	rateLimit({ ...fallidos, limit: 150 }),
	rateLimit({ ...fallidos, limit: 10, keyGenerator: porNumero }),
];
// Con sesión de alumno (después de authenticateAlumno): por alumno. La credencial pide un QR cada 30 s.
const porAlumno = { ...base, keyGenerator: req => `alumno:${req.alumno.id}`, skip: req => !req.alumno };
export const alumnoLimiter = rateLimit({ ...porAlumno, windowMs: MINUTE, limit: 120, message: tooMany('Vas muy rápido. Espera un momento.') });
export const alumnoPasswordLimiter = rateLimit({ ...porAlumno, windowMs: 15 * MINUTE, limit: 10, message: intentosAlumno });
