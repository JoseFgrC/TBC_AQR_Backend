import QrService from './qr.service.js';
import { generateCredentialsPdf } from './pdf.service.js';
import { success } from '../../utils/responses.js';

// Content-Disposition seguro con cualquier grado ("1°A", "Grupo 1 – A", 3"B, otros alfabetos):
// filename* en UTF-8 (RFC 5987/6266) y filename en ASCII de respaldo. Antes un carácter fuera de
// Latin-1 daba 500 (ERR_INVALID_CHAR) y una comilla rompía la cabecera (AUDITORIA.md, B1).
// filename* va primero: el frontend toma el primer nombre que encuentra.
const encodeRfc5987 = text => encodeURIComponent(text).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const asciiFallback = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]|["\\%;]/g, '_');
export const contentDisposition = filename => {
	const clean = String(filename).toWellFormed().replace(/[\u0000-\u001f\u007f/\\]/g, '_');
	return `inline; filename*=UTF-8''${encodeRfc5987(clean)}; filename="${asciiFallback(clean)}"`;
};

const sendPdf = (res, buffer, filename) => res.type('application/pdf').set('Content-Disposition', contentDisposition(filename)).send(buffer);

export const get = async (req, res) => success(res, await QrService.current(req.params.alumnoId), 'Credencial');
export const regenerate = async (req, res) => success(res, await QrService.regenerate(req.params.alumnoId, req.validated.motivo || undefined), 'Credencial regenerada');
export const history = async (req, res) => success(res, await QrService.history(req.params.alumnoId), 'Historial de credenciales');
export const pdf = async (req, res) => sendPdf(res, await generateCredentialsPdf([await QrService.forPrint(req.params.alumnoId)]), `credencial-${req.params.alumnoId}.pdf`);
export const batchPdf = async (req, res) => {
	const grado = req.validated.grado || null;
	return sendPdf(res, await generateCredentialsPdf(await QrService.forPrintBatch(grado)), `credenciales${grado ? `-${grado}` : ''}.pdf`);
};
