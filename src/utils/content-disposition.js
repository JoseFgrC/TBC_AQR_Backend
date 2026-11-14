// Content-Disposition seguro con cualquier nombre ("1°A", "Grupo 1 – A", 3"B, otros alfabetos):
// filename* en UTF-8 (RFC 5987/6266) y filename en ASCII de respaldo. Antes un carácter fuera de
// Latin-1 daba 500 (ERR_INVALID_CHAR) y una comilla rompía la cabecera (AUDITORIA.md, B1).
// filename* va primero: el frontend toma el primer nombre que encuentra.
const encodeRfc5987 = text => encodeURIComponent(text).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const asciiFallback = text => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]|["\\%;]/g, '_');
export const contentDisposition = (filename, type = 'inline') => {
	const clean = String(filename).toWellFormed().replace(/[\u0000-\u001f\u007f/\\]/g, '_');
	return `${type}; filename*=UTF-8''${encodeRfc5987(clean)}; filename="${asciiFallback(clean)}"`;
};
