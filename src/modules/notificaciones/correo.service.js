import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import EscuelaService from '../escuela/escuela.service.js';

const UNA_DIRECCION = /^[^\s,;<>"'()]+@[^\s,;<>"'()]+\.[^\s,;<>"'()]+$/;

export const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Correo con nodemailer (SMTP_*). Sin SMTP_HOST o SMTP_FROM queda apagado: enabled = false y send no
// hace nada. En pruebas se pasa `transport` (p. ej. jsonTransport). Nunca registra el contenido.
// Cada correo lleva el nombre de la escuela al final, en texto y en HTML (de la tabla escuela, salvo
// que se pase `escuela`).
export const createCorreo = ({ smtp = env.smtp, transport = null, from = smtp?.from, escuela: escuelaFija = null } = {}) => {
	const enabled = Boolean(transport || (smtp?.host && from));
	let transporte = transport;
	return {
		enabled,
		async send({ to, subject, text, html }) {
			if (!enabled) return false;
			// Una sola dirección: el validador de correos acepta "a@b.c,otro@x.y" y nodemailer lo mandaría a los dos.
			if (!UNA_DIRECCION.test(String(to))) {
				logger.warn('Correo: dirección de destino inválida; no se envía');
				return false;
			}
			transporte ??= nodemailer.createTransport({
				host: smtp.host,
				port: smtp.port,
				secure: smtp.port === 465,
				auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
				// Un SMTP que no contesta no debe dejar colgada la petición.
				connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
			});
			const escuela = escuelaFija ?? (await EscuelaService.datos()).nombre;
			try {
				await transporte.sendMail({
					from, to, subject,
					text: `${text}\n\n— ${escuela}`,
					html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1b1f1c">${html}<p style="color:#5b625d">${escapeHtml(escuela)}</p></div>`,
				});
				return true;
			} catch (error) {
				logger.warn(`Correo: no se pudo enviar (${error.code ?? error.name})`);
				return false;
			}
		},
	};
};

export default createCorreo();
