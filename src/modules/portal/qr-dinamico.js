import crypto from 'node:crypto';
import { env } from '../../config/env.js';

// QR del celular del alumno: "A1.<id base36>.<vence base36>.<nonce>.<firma>". La firma es HMAC-SHA256
// con ALUMNO_QR_SECRET, truncada a 128 bits (22 caracteres base64url). Cambia cada 30 s: una captura de
// pantalla deja de servir enseguida. El nonce (48 bits al azar) hace único cada QR emitido, aunque se
// pidan dos en el mismo segundo. Mide ~50 caracteres (el escáner acepta hasta 100).
export const PREFIJO = 'A1.';
export const VIGENCIA_S = 30;
// Margen para el tiempo entre que el escáner lo lee y la petición llega al servidor.
export const GRACIA_S = 10;
// QR que el escáner usa para confirmar una salida anticipada (el original pudo vencer mientras se confirma).
export const VIGENCIA_CONFIRMACION_S = 120;

export const enabled = () => Boolean(env.alumnoQrSecret);
export const isDinamico = token => typeof token === 'string' && token.startsWith(PREFIJO);

const firmar = (cuerpo, secreto) => crypto.createHmac('sha256', secreto).update(cuerpo).digest().subarray(0, 16).toString('base64url');

// vence: segundos Unix.
export const createQrDinamico = (idAlumno, { ahora = Date.now(), vigenciaS = VIGENCIA_S, secreto = env.alumnoQrSecret } = {}) => {
	const vence = Math.floor(ahora / 1000) + vigenciaS;
	const cuerpo = `${PREFIJO}${Number(idAlumno).toString(36)}.${vence.toString(36)}.${crypto.randomBytes(6).toString('base64url')}`;
	return { token: `${cuerpo}.${firmar(cuerpo, secreto)}`, vence };
};

// { ok: true, idAlumno, vence } o { ok: false, motivo: 'formato' | 'firma' | 'vencido' }.
// La firma se revisa ANTES que la fecha: un QR inventado nunca dice "vencido".
export const verifyQrDinamico = (token, { ahora = Date.now(), secreto = env.alumnoQrSecret } = {}) => {
	const partes = typeof token === 'string' ? token.split('.') : [];
	if (!secreto || partes.length !== 5 || `${partes[0]}.` !== PREFIJO || !/^[0-9a-z]{1,7}$/.test(partes[1]) || !/^[0-9a-z]{1,8}$/.test(partes[2])
		|| !/^[A-Za-z0-9_-]{8}$/.test(partes[3])) {
		return { ok: false, motivo: 'formato' };
	}
	const cuerpo = partes.slice(0, 4).join('.');
	const esperada = Buffer.from(firmar(cuerpo, secreto));
	const recibida = Buffer.from(partes[4]);
	if (esperada.length !== recibida.length || !crypto.timingSafeEqual(esperada, recibida)) return { ok: false, motivo: 'firma' };
	const vence = parseInt(partes[2], 36);
	if (Math.floor(ahora / 1000) > vence + GRACIA_S) return { ok: false, motivo: 'vencido' };
	return { ok: true, idAlumno: parseInt(partes[1], 36), vence };
};

// QR del celular ya usados en un registro: no se aceptan otra vez mientras siguen vigentes. En memoria:
// basta, porque viven menos de un minuto (con varias instancias, cada una lleva el suyo).
const usados = new Map();
const limpiar = ahoraS => { for (const [token, vence] of usados) if (vence + GRACIA_S < ahoraS) usados.delete(token); };
export const yaUsado = token => usados.has(token);
export const marcarUsado = (token, vence, ahora = Date.now()) => {
	const ahoraS = Math.floor(ahora / 1000);
	limpiar(ahoraS);
	usados.set(token, vence);
};
export const liberarUsado = token => usados.delete(token);
export const olvidarUsados = () => usados.clear();
