const split = (value, fallback) => (value || fallback).split(',').map(item => item.trim()).filter(Boolean);

// TRUST_PROXY -> valor de app.set('trust proxy'). Apagado por defecto: req.ip es quien se conecta.
// Acepta 'loopback', IPs/subredes separadas por coma o un número de saltos; nunca 'true', que haría
// confiar en cualquier X-Forwarded-For y dejaría falsificar la IP que ve el rate limit.
export const parseTrustProxy = value => {
	const text = String(value ?? '').trim().toLowerCase();
	if (!text || text === 'false' || text === '0') return false;
	if (text === 'true') throw new Error('TRUST_PROXY=true no está permitido: usa "loopback" o la IP del proxy');
	if (/^\d+$/.test(text)) return Number(text);
	return split(text);
};

// JWT_SECRET firma las sesiones: con uno público o débil cualquiera se haría pasar por la directora.
// Se exige siempre, sin importar NODE_ENV, y no hay valor por defecto (AUDITORIA.md, C1).
export const JWT_SECRET_MIN_LENGTH = 32;
export const validateJwtSecret = value => {
	const secret = typeof value === 'string' ? value.trim() : '';
	const problem = !secret ? 'no está definido'
		: secret.length < JWT_SECRET_MIN_LENGTH ? `tiene ${secret.length} caracteres (mínimo ${JWT_SECRET_MIN_LENGTH})`
		: secret.toLowerCase().startsWith('cambia-') ? 'es el valor de ejemplo ("cambia-...")'
		: null;
	if (problem) {
		throw new Error(`JWT_SECRET ${problem}. El servidor no arranca sin uno propio. `
			+ 'Genéralo con:  openssl rand -base64 48  y ponlo en el .env como JWT_SECRET=<valor>');
	}
	return secret;
};

// ALUMNO_QR_SECRET firma el QR del celular del alumno (cambia cada 30 s). Es opcional: sin él, el portal
// muestra "usa tu credencial impresa" y el escáner rechaza esos QR. Si se define, 32+ caracteres y
// distinto de JWT_SECRET (cada secreto protege una cosa; filtrar uno no compromete el otro).
export const validateQrSecret = (value, jwtSecret) => {
	const secret = typeof value === 'string' ? value.trim() : '';
	if (!secret) return null;
	const problem = secret.length < JWT_SECRET_MIN_LENGTH ? `tiene ${secret.length} caracteres (mínimo ${JWT_SECRET_MIN_LENGTH})`
		: secret === jwtSecret ? 'es igual a JWT_SECRET'
		: null;
	if (problem) {
		throw new Error(`ALUMNO_QR_SECRET ${problem}. Genéralo con:  openssl rand -base64 48  `
			+ 'y ponlo en el .env como ALUMNO_QR_SECRET=<valor> (o déjalo vacío para desactivar el QR del celular).');
	}
	return secret;
};

// En producción no se arranca "a medias": sin estas variables el backend entraría a MySQL como root sin
// contraseña, guardaría fotos con URLs de localhost, rechazaría el dominio por CORS o no avisaría a los padres.
// Solo se nombran las variables, nunca sus valores. ALUMNO_QR_SECRET y SMTP_* son opcionales (ver arriba y abajo).
export const validateProductionEnv = vars => {
	if (vars.NODE_ENV !== 'production') return;
	const valor = nombre => String(vars[nombre] ?? '').trim();
	const problemas = [
		!valor('DB_USER') || valor('DB_USER') === 'root' ? 'DB_USER (el usuario de la app, no root)' : null,
		!valor('DB_PASSWORD') ? 'DB_PASSWORD' : null,
		!/^https:\/\/\S+$/.test(valor('PUBLIC_URL')) ? 'PUBLIC_URL (https://tu-dominio)' : null,
		!valor('ALLOWED_ORIGINS') ? 'ALLOWED_ORIGINS (https://tu-dominio)' : null,
		!valor('TELEGRAM_BOT_TOKEN') ? 'TELEGRAM_BOT_TOKEN (bot de producción de @BotFather)' : null,
	].filter(Boolean);
	if (problemas.length) {
		throw new Error(`El servidor no arranca en producción: faltan o no sirven ${problemas.join(', ')}. `
			+ 'Complétalas en el .env (ver .env.example y deploy/README.md) y vuelve a arrancar.');
	}
};

const jwtSecret = validateJwtSecret(process.env.JWT_SECRET);
validateProductionEnv(process.env);

export const env = {
	nodeEnv: process.env.NODE_ENV || 'development',
	port: Number(process.env.PORT || 3000),
	// Interfaz donde escucha. Detrás de Nginx en el mismo servidor: HOST=127.0.0.1 (el puerto no queda
	// expuesto aunque se abra en el firewall). Vacío = todas las interfaces (comportamiento anterior).
	host: process.env.HOST || undefined,
	apiPrefix: process.env.API_PREFIX || '/api',
	// URL con la que el navegador llega a este servidor; se usa para las fotos guardadas en disco.
	publicUrl: (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ''),
	db: {
		host: process.env.DB_HOST || '127.0.0.1',
		port: Number(process.env.DB_PORT || 3306),
		user: process.env.DB_USER || 'root',
		password: process.env.DB_PASSWORD || '',
		database: process.env.DB_NAME || 'TBC_AQR',
	},
	jwtSecret,
	alumnoQrSecret: validateQrSecret(process.env.ALUMNO_QR_SECRET, jwtSecret),
	jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
	corsOrigins: split(process.env.ALLOWED_ORIGINS, 'http://localhost:5173'),
	trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
	// Opcional y desactivado: las fotos van a ./uploads del servidor (México, dentro del respaldo diario).
	// Solo se usa con FOTOS_CLOUDINARY=true y las tres credenciales (las fotos saldrían de México y del respaldo).
	cloudinary: {
		enabled: /^true$/i.test(process.env.FOTOS_CLOUDINARY ?? ''),
		cloudName: process.env.CLOUDINARY_CLOUD_NAME,
		apiKey: process.env.CLOUDINARY_API_KEY,
		apiSecret: process.env.CLOUDINARY_API_SECRET,
	},
	// Correo para recuperar la contraseña. Sin SMTP_HOST o SMTP_FROM la opción no aparece.
	smtp: {
		host: process.env.SMTP_HOST || '',
		port: Number(process.env.SMTP_PORT || 587),
		user: process.env.SMTP_USER || '',
		pass: process.env.SMTP_PASS || '',
		from: process.env.SMTP_FROM || '',
	},
	telegram: {
		botToken: process.env.TELEGRAM_BOT_TOKEN,
		// Solo un proceso puede escuchar al bot a la vez; pon TELEGRAM_POLLING=false en instancias extra.
		polling: process.env.TELEGRAM_POLLING !== 'false',
	},
};
