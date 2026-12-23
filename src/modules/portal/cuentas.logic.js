import crypto from 'node:crypto';
import { env } from '../../config/env.js';

// Cuentas del portal del alumno (tabla alumno_cuentas): número de alumno y código de activación.

// Sin 0/O, 1/I/L: se dictan y se escriben a mano sin confusiones.
export const ALFABETO_CODIGO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LARGO_CODIGO = 8;
export const DIAS_CODIGO = 30;
// Fallos seguidos (código o contraseña). Con el código: se anula. Con la contraseña: bloqueo temporal.
export const MAX_INTENTOS = 10;
export const MINUTOS_BLOQUEO = 15;

export const createCodigo = () => Array.from({ length: LARGO_CODIGO }, () => ALFABETO_CODIGO[crypto.randomInt(ALFABETO_CODIGO.length)]).join('');

// "abcd-efgh", "ABCD EFGH" -> "ABCDEFGH"; null si no puede ser un código.
export const normalizeCodigo = value => {
	if (typeof value !== 'string') return null;
	const limpio = value.toUpperCase().replace(/[\s-]/g, '');
	return limpio.length === LARGO_CODIGO && [...limpio].every(c => ALFABETO_CODIGO.includes(c)) ? limpio : null;
};

// "ABCDEFGH" -> "ABCD-EFGH" (como se imprime).
export const formatCodigo = codigo => `${codigo.slice(0, 4)}-${codigo.slice(4)}`;

// Número de alumno: 6 dígitos al azar, sin cero al inicio. La unicidad la garantiza la BD.
export const createNumero = () => String(crypto.randomInt(100_000, 1_000_000));
export const isNumero = value => typeof value === 'string' && /^[1-9]\d{5}$/.test(value);

// Clave propia derivada de JWT_SECRET: con solo una copia de la BD no se pueden probar los códigos.
const HMAC_KEY = crypto.createHmac('sha256', env.jwtSecret).update('aqr:alumno-codigos:v1').digest();
export const hashCodigo = codigo => crypto.createHmac('sha256', HMAC_KEY).update(codigo).digest('hex');

// Columnas que calcula MySQL (con su NOW(), no con el reloj de Node) para estadoCuenta.
export const COLUMNAS_ESTADO = `c.activo, a.activo AS alumno_activo, c.password_hash IS NOT NULL AS activada,
	c.codigo_hash IS NOT NULL AS codigo_pendiente, c.codigo_vence > NOW() AS codigo_vigente,
	c.bloqueada_hasta IS NOT NULL AND c.bloqueada_hasta > NOW() AS bloqueo_temporal,
	c.intentos >= ${MAX_INTENTOS} AS codigo_agotado`;

// Estado que ve la directora: sin_codigo, pendiente, vencido (o agotado), activa o bloqueada.
// fila: alumno_cuentas con COLUMNAS_ESTADO, o null si el alumno nunca tuvo código.
export const estadoCuenta = fila => {
	if (!fila) return 'sin_codigo';
	if (!Number(fila.activo) || !Number(fila.alumno_activo) || Number(fila.bloqueo_temporal)) return 'bloqueada';
	if (Number(fila.activada)) return 'activa';
	// Un código con MAX_INTENTOS fallos ya no sirve (activar lo rechaza): para la directora, como vencido.
	if (Number(fila.codigo_pendiente)) return Number(fila.codigo_vigente) && !Number(fila.codigo_agotado) ? 'pendiente' : 'vencido';
	return 'sin_codigo';
};
