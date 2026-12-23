import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { env } from '../../config/env.js';
import EscuelaService from '../escuela/escuela.service.js';
import { loadPhoto } from '../alumnos/fotos.service.js';

// Nombre de la escuela (tabla escuela). Cada generador llama antes a EscuelaService.datos().
const escuela = () => EscuelaService.actual().nombre;

// Tarjeta CR80 (tamaño credencial bancaria): 85.6 x 54 mm, impresa a tamaño real en hoja carta.
const MM = 72 / 25.4;
export const CARD_W = 85.6 * MM;
export const CARD_H = 54 * MM;
const PAGE_W = 612;
const PAGE_H = 792;
export const COLS = 2;
export const ROWS = 4;
const GAP = 14;
export const ORIGIN_X = (PAGE_W - (COLS * CARD_W + (COLS - 1) * GAP)) / 2;
export const ORIGIN_Y = (PAGE_H - (ROWS * CARD_H + (ROWS - 1) * GAP)) / 2;
const PRIMARY = '#1e3a8a';
const MUTED = '#6b7280';
const HEADER_H = 26;
const PAD = 8;

// QR vectorial (nítido a cualquier resolución de impresora) con corrección Q (~25 %): aguanta
// rayones y dobleces de una credencial de uso diario. Con el token de 32 caracteres sigue siendo
// de 29x29 módulos (~1 mm por módulo a 80 pt). La zona blanca (quiet zone) de 4 módulos que pide
// la norma se deja dentro de la tarjeta, también contra la franja azul del encabezado.
export const QR_SIZE = 80;
export const QR_QUIET = 11.5; // >= 4 módulos para cualquier QR de 29 módulos o más
const QR_ECC = 'Q';

const drawQr = (doc, matrix, x, y, size) => {
	const n = matrix.size;
	const cell = size / n;
	doc.save().fillColor('#000000');
	for (let row = 0; row < n; row++) {
		// Une los módulos negros contiguos de cada fila en un solo rectángulo.
		for (let col = 0; col < n; col++) {
			if (!matrix.get(row, col)) continue;
			let end = col;
			while (end + 1 < n && matrix.get(row, end + 1)) end++;
			// Un pelo más ancho/alto para que el visor no deje líneas blancas entre módulos.
			doc.rect(x + col * cell, y + row * cell, (end - col + 1) * cell + 0.05, cell + 0.05);
			col = end;
		}
	}
	doc.fill().restore();
};

const drawPhoto = (doc, photo, x, y, w, h) => {
	if (photo) {
		try {
			doc.save().rect(x, y, w, h).clip();
			// cover: recorta (no estira) fotos horizontales o cuadradas.
			doc.image(photo, x, y, { cover: [w, h], align: 'center', valign: 'center' });
			doc.restore();
			doc.rect(x, y, w, h).lineWidth(0.5).stroke('#d1d5db');
			return;
		} catch {
			doc.restore();
		}
	}
	doc.rect(x, y, w, h).fill('#e5e7eb');
	doc.fillColor(MUTED).font('Helvetica').fontSize(6).text('SIN FOTO', x, y + h / 2 - 3, { width: w, align: 'center' });
};

// Texto que se achica hasta caber en el alto disponible; si ni así cabe, se corta con "…".
const fitText = (doc, text, x, y, { width, height, sizes, font = 'Helvetica-Bold', align = 'left' }) => {
	doc.font(font);
	const size = sizes.find(s => doc.fontSize(s).heightOfString(text, { width }) <= height) ?? sizes.at(-1);
	doc.fontSize(size).text(text, x, y, { width, height, align, ellipsis: true });
	return size;
};

// El nombre de la escuela va en una sola línea mientras quepa con letra legible (>= 6.5 pt);
// si no, en dos líneas. Antes se cortaba con "…" a partir de ~35 caracteres.
const drawSchoolName = (doc, name, x, y, width) => {
	doc.font('Helvetica-Bold');
	const single = [9, 8.5, 8, 7.5, 7, 6.5].find(s => doc.fontSize(s).widthOfString(name) <= width);
	if (single) {
		doc.fontSize(single).text(name, x, y + 5 + (9 - single) / 2, { width, align: 'center', lineBreak: false });
		return;
	}
	fitText(doc, name, x, y + 2, { width, height: 15, sizes: [6.5, 6, 5.5], align: 'center' });
};

const drawCard = (doc, x, y, alumno, photo, qr) => {
	// Encabezado con el nombre de la escuela.
	doc.save().roundedRect(x, y, CARD_W, CARD_H, 8).clip();
	doc.rect(x, y, CARD_W, HEADER_H).fill(PRIMARY);
	doc.restore();
	doc.fillColor('#ffffff');
	drawSchoolName(doc, escuela().toUpperCase(), x + PAD, y, CARD_W - 2 * PAD);
	doc.font('Helvetica').fontSize(5.5).text('CREDENCIAL DE ALUMNO', x + PAD, y + 18, { width: CARD_W - 2 * PAD, align: 'center', lineBreak: false });

	const bodyY = y + HEADER_H + QR_QUIET + 0.5;
	const photoX = x + PAD;
	drawPhoto(doc, photo, photoX, bodyY, 60, 75);

	const qrX = x + CARD_W - QR_QUIET - QR_SIZE;
	drawQr(doc, qr, qrX, bodyY, QR_SIZE);

	const textX = photoX + 60 + 7;
	const textW = qrX - QR_QUIET - textX;
	doc.fillColor(MUTED).font('Helvetica').fontSize(5.5).text('NOMBRE', textX, bodyY + 1, { width: textW });
	doc.fillColor('#111827');
	fitText(doc, alumno.nombre, textX, bodyY + 8, { width: textW, height: 38, sizes: [8, 7.5, 7, 6.5] });
	doc.fillColor(MUTED).font('Helvetica').fontSize(5.5).text('GRADO', textX, bodyY + 52, { width: textW });
	doc.fillColor('#111827').font('Helvetica-Bold').fontSize(9).text(alumno.grado || '-', textX, bodyY + 59, { width: textW, height: 12, ellipsis: true });

	const footerY = y + CARD_H - 13;
	doc.fillColor(MUTED).font('Helvetica').fontSize(5.5)
		.text(`No. ${String(alumno.id).padStart(5, '0')}`, x + PAD, footerY, { width: 60 })
		.text('Personal e intransferible', x + PAD, footerY, { width: CARD_W - 2 * PAD, align: 'right' });

	// Contorno punteado como guía de corte con tijeras.
	doc.roundedRect(x, y, CARD_W, CARD_H, 8).lineWidth(0.5).dash(3, { space: 2 }).stroke('#9ca3af').undash();
};

// Marcas de corte en los márgenes, alineadas con los bordes de cada columna y fila, para recortar
// con guillotina. Más una nota para imprimir a tamaño real (con "Ajustar a la página" la credencial
// sale más chica que una CR80).
const drawPageGuides = doc => {
	const length = 16;
	const offset = 6;
	const xs = Array.from({ length: COLS }, (_, c) => ORIGIN_X + c * (CARD_W + GAP)).flatMap(x => [x, x + CARD_W]);
	const ys = Array.from({ length: ROWS }, (_, r) => ORIGIN_Y + r * (CARD_H + GAP)).flatMap(y => [y, y + CARD_H]);
	const gridRight = xs.at(-1);
	const gridBottom = ys.at(-1);
	doc.save().lineWidth(0.4).strokeColor('#6b7280');
	for (const x of xs) {
		doc.moveTo(x, ORIGIN_Y - offset - length).lineTo(x, ORIGIN_Y - offset).stroke();
		doc.moveTo(x, gridBottom + offset).lineTo(x, gridBottom + offset + length).stroke();
	}
	for (const y of ys) {
		doc.moveTo(ORIGIN_X - offset - length, y).lineTo(ORIGIN_X - offset, y).stroke();
		doc.moveTo(gridRight + offset, y).lineTo(gridRight + offset + length, y).stroke();
	}
	doc.restore();
	doc.fillColor(MUTED).font('Helvetica').fontSize(7)
		.text('Imprimir a tamaño real (100 %, sin "Ajustar a la página"). Cada credencial mide 85.6 × 54 mm.',
			0, gridBottom + offset + length + 6, { width: PAGE_W, align: 'center', lineBreak: false });
};

// alumnos: [{ id, nombre, grado, foto_url, qr_token }]. Acomoda 8 credenciales por hoja carta.
export const generateCredentialsPdf = async alumnos => {
	await EscuelaService.datos();
	const assets = await Promise.all(alumnos.map(async alumno => ({
		alumno,
		photo: await loadPhoto(alumno.foto_url),
		qr: QRCode.create(alumno.qr_token, { errorCorrectionLevel: QR_ECC }).modules,
	})));
	const doc = new PDFDocument({ size: 'LETTER', margin: 0, autoFirstPage: false, info: { Title: 'Credenciales', Author: escuela() } });
	const chunks = [];
	doc.on('data', chunk => chunks.push(chunk));
	const done = new Promise(resolve => doc.on('end', () => resolve(Buffer.concat(chunks))));
	assets.forEach(({ alumno, photo, qr }, index) => {
		const slot = index % (COLS * ROWS);
		if (slot === 0) {
			doc.addPage();
			drawPageGuides(doc);
		}
		const x = ORIGIN_X + (slot % COLS) * (CARD_W + GAP);
		const y = ORIGIN_Y + Math.floor(slot / COLS) * (CARD_H + GAP);
		drawCard(doc, x, y, alumno, photo, qr);
	});
	doc.end();
	return done;
};
