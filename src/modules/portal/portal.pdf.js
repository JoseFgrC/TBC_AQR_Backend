import PDFDocument from 'pdfkit';
import { env } from '../../config/env.js';
import EscuelaService from '../escuela/escuela.service.js';
import { fit, generatedText, longDate } from '../asistencias/reporte.pdf.js';
import { PARCIALES, SUMA_APROBATORIA } from '../calificaciones/calificaciones.service.js';

// Nombre de la escuela (tabla escuela). Cada generador llama antes a EscuelaService.datos().
const escuela = () => EscuelaService.actual().nombre;

// PDF del portal: la boleta del alumno y las hojas de acceso. Mismos colores que los reportes del panel.
const PAGE_W = 612;
const PAGE_H = 792;
const C = {
	primary: '#1e3a8a',
	text: '#111827',
	muted: '#4b5563',
	line: '#d1d5db',
	zebra: '#f3f4f6',
	head: '#e0e7ff',
	low: '#fde2e2',
	lowText: '#b91c1c',
};

const toBuffer = (doc, draw) => new Promise((resolve, reject) => {
	const chunks = [];
	doc.on('data', chunk => chunks.push(chunk));
	doc.on('end', () => resolve(Buffer.concat(chunks)));
	doc.on('error', reject);
	draw();
	doc.end();
});

const nota = value => (value === null ? '—' : value.toFixed(1));

// ---------- Boleta del alumno (carta vertical) ----------
const B = { x: 50, top: 46, w: PAGE_W - 100 };

// origen 'portal': solo los parciales cerrados ("En captura" los abiertos). 'panel' (la directora): todo lo
// capturado; los parciales abiertos llevan * porque todavía pueden cambiar.
const drawBoleta = (doc, alumno, data, now, origen) => {
	const panel = origen === 'panel';
	doc.font('Helvetica-Bold').fontSize(13).fillColor(C.primary).text(escuela(), B.x, B.top, { width: B.w, align: 'center' });
	doc.font('Helvetica-Bold').fontSize(17).fillColor(C.text).text('Boleta de calificaciones', { width: B.w, align: 'center' });
	doc.moveDown(0.4);
	const datos = [['Alumno', alumno.nombre], ...(alumno.numero ? [['Número de alumno', alumno.numero]] : []),
		['Grupo', alumno.grupo ?? 'Sin grupo'], ['Semestre', data.semestre?.nombre ?? '—'], ['Fecha de generación', generatedText(now)]];
	const y0 = doc.y;
	doc.rect(B.x, y0, B.w, datos.length * 15 + 8).lineWidth(0.6).strokeColor(C.line).stroke();
	datos.forEach(([label, value], i) => {
		const y = y0 + 6 + i * 15;
		doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text(`${label}:`, B.x + 10, y, { width: 120, lineBreak: false });
		doc.font('Helvetica').fontSize(10).fillColor(C.text).text(fit(doc, value, B.w - 140), B.x + 130, y, { width: B.w - 140, lineBreak: false });
	});
	doc.y = y0 + datos.length * 15 + 16;

	const valorParcial = (p, i) => m => (p.cerrado || panel ? nota(m.parciales[i]) : 'En captura');
	const cols = [
		{ label: 'Materia', width: B.w - 4 * 54 - 90, value: m => m.nombre },
		...data.parciales.map((p, i) => ({ label: `P${p.numero}${panel && !p.cerrado ? '*' : ''}`, width: 54, align: 'center', value: valorParcial(p, i) })),
		{ label: 'Suma', width: 54, align: 'center', value: m => nota(m.suma) },
		{ label: 'Estado', width: 90, align: 'center', value: m => m.estado },
	];
	let y = doc.y;
	doc.rect(B.x, y, B.w, 22).fill(C.head);
	let x = B.x;
	doc.font('Helvetica-Bold').fontSize(9).fillColor(C.text);
	for (const col of cols) { doc.text(col.label, x + 4, y + 7, { width: col.width - 8, align: col.align || 'left', lineBreak: false }); x += col.width; }
	y += 22;
	if (!data.materias.length) {
		doc.font('Helvetica-Oblique').fontSize(10).fillColor(C.muted).text('Aún no hay materias con calificaciones en este semestre.', B.x + 4, y + 8);
		y += 28;
	}
	data.materias.forEach((materia, index) => {
		if (y + 20 > PAGE_H - 90) { doc.addPage(); y = B.top; }
		if (index % 2) doc.rect(B.x, y, B.w, 20).fill(C.zebra);
		const reprobada = materia.estado === 'Reprobada';
		if (reprobada) doc.rect(B.x + B.w - 90, y, 90, 20).fill(C.low);
		x = B.x;
		for (const col of cols) {
			const bold = reprobada && col.label === 'Estado';
			doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(bold ? C.lowText : C.text);
			doc.text(fit(doc, col.value(materia), col.width - 8), x + 4, y + 6, { width: col.width - 8, align: col.align || 'left', lineBreak: false });
			x += col.width;
		}
		doc.moveTo(B.x, y + 20).lineTo(B.x + B.w, y + 20).lineWidth(0.4).strokeColor(C.line).stroke();
		y += 20;
	});
	const r = data.resumen;
	doc.font('Helvetica-Bold').fontSize(10).fillColor(C.text).text(
		`Promedio: ${nota(r.promedio)}   ·   Aprobadas: ${r.aprobadas}   ·   Reprobadas: ${r.reprobadas}   ·   Pendientes: ${r.pendientes}`,
		B.x, y + 12, { width: B.w },
	);
	doc.font('Helvetica').fontSize(8).fillColor(C.muted).text(
		`Cada materia tiene ${PARCIALES} parciales de 0 a 10 y se aprueba con una suma de ${SUMA_APROBATORIA} o más (sin redondear). `
		+ (panel
			? '* Parcial abierto: sus calificaciones todavía pueden cambiar. Documento informativo generado desde el panel de la dirección; no sustituye la boleta oficial.'
			: 'Solo se incluyen los parciales cerrados por la dirección; "En captura": la dirección aún no lo cierra. '
				+ 'Documento informativo generado desde el portal del alumno; no sustituye la boleta oficial.'),
		B.x, doc.y + 8, { width: B.w },
	);
};

const numerarPaginas = doc => {
	const { start, count } = doc.bufferedPageRange();
	for (let i = start; i < start + count; i++) {
		doc.switchToPage(i);
		doc.page.margins.bottom = 0;
		doc.font('Helvetica').fontSize(8).fillColor(C.muted).text(`Página ${i - start + 1} de ${count}`, B.x, PAGE_H - 40, { width: B.w, align: 'right', lineBreak: false });
	}
};

const nuevaBoleta = titulo => new PDFDocument({ size: 'LETTER', margins: { top: B.top, left: B.x, right: B.x, bottom: 60 }, bufferPages: true,
	info: { Title: titulo, Author: escuela() } });

export const generateBoletaPdf = async (alumno, data, { now = new Date(), origen = 'portal' } = {}) => {
	await EscuelaService.datos();
	const doc = nuevaBoleta(`Boleta ${data.semestre?.nombre ?? ''} - ${alumno.nombre}`);
	return toBuffer(doc, () => {
		drawBoleta(doc, alumno, data, now, origen);
		numerarPaginas(doc);
	});
};

// Varias boletas (una por alumno, cada una en hoja nueva). boletas: [{ alumno, data }].
export const generateBoletasPdf = async (boletas, { now = new Date(), origen = 'panel' } = {}) => {
	await EscuelaService.datos();
	const doc = nuevaBoleta(`Boletas ${boletas[0]?.data.semestre?.nombre ?? ''}`);
	return toBuffer(doc, () => {
		if (!boletas.length) {
			doc.font('Helvetica-Bold').fontSize(13).fillColor(C.primary).text(escuela(), B.x, B.top, { width: B.w, align: 'center' });
			doc.font('Helvetica').fontSize(11).fillColor(C.muted).text('Ningún alumno cumple con los filtros elegidos.', B.x, B.top + 40, { width: B.w, align: 'center' });
		}
		boletas.forEach(({ alumno, data }, i) => {
			if (i) doc.addPage();
			drawBoleta(doc, alumno, data, now, origen);
		});
		numerarPaginas(doc);
	});
};

// ---------- Hojas de acceso (tiras recortables, 4 por hoja carta) ----------
const H = { x: 36, top: 30, w: PAGE_W - 72, alto: (PAGE_H - 60) / 4 };

// '2027-01-21 16:05' -> '21 de enero de 2027'
const venceTexto = vence => longDate(String(vence).slice(0, 10));

const drawHoja = (doc, hoja, y, url) => {
	const pad = 16;
	const x = H.x + pad;
	const w = H.w - 2 * pad;
	doc.font('Helvetica-Bold').fontSize(10).fillColor(C.primary).text(fit(doc, escuela(), w), x, y + 14, { width: w, lineBreak: false });
	doc.font('Helvetica').fontSize(9).fillColor(C.muted).text('Acceso al portal del alumno: tu credencial, calificaciones y asistencia', x, y + 28, { width: w, lineBreak: false });

	// Izquierda: nombre y grupo. Derecha: número y código, grandes.
	const izq = w * 0.46;
	// El nombre puede ocupar dos renglones (nombres completos largos); si no cabe, termina en "…".
	doc.font('Helvetica-Bold').fontSize(13).fillColor(C.text).text(hoja.nombre, x, y + 46, { width: izq - 8, height: 32, ellipsis: true, lineGap: 0 });
	doc.font('Helvetica').fontSize(10).fillColor(C.muted).text(`Grupo: ${hoja.grupo ?? 'Sin grupo'}`, x, y + 82, { width: izq - 8, lineBreak: false });
	doc.text(`El código vence el ${venceTexto(hoja.vence)}.`, x, y + 96, { width: izq - 8, lineBreak: false });

	const bx = x + izq;
	const bw = w - izq;
	doc.roundedRect(bx, y + 46, bw, 62, 6).lineWidth(0.8).strokeColor(C.line).stroke();
	doc.font('Helvetica').fontSize(8.5).fillColor(C.muted).text('Número de alumno', bx + 12, y + 53, { width: bw / 2 - 12, lineBreak: false });
	doc.text('Código de activación', bx + bw / 2, y + 53, { width: bw / 2 - 12, lineBreak: false });
	doc.font('Helvetica-Bold').fontSize(22).fillColor(C.text).text(hoja.numero, bx + 12, y + 68, { width: bw / 2 - 12, lineBreak: false, characterSpacing: 1.5 });
	doc.font('Courier-Bold').fontSize(21).fillColor(C.text).text(hoja.codigo, bx + bw / 2, y + 70, { width: bw / 2 - 12, lineBreak: false });

	const pasos = [
		`1. Abre ${url}/#/activar en tu celular (o entra al sitio, elige "Alumno" y toca "Activar mi cuenta").`,
		'2. Escribe tu número de alumno y el código (no importan las mayúsculas). 3. Crea tu contraseña.',
		'La contraseña debe tener 12 caracteres o más; puede ser una frase, como "mi perro come tacos".',
		'El código sirve una sola vez. Después entras con tu número y tu contraseña. ¿La olvidaste? Pide un código nuevo en la dirección.',
	];
	doc.font('Helvetica').fontSize(8.5).fillColor(C.text);
	pasos.forEach((paso, i) => doc.text(fit(doc, paso, w), x, y + 118 + i * 11.5, { width: w, lineBreak: false }));
};

export const generateHojasPdf = async (hojas, { url = env.publicUrl } = {}) => {
	await EscuelaService.datos();
	const doc = new PDFDocument({ size: 'LETTER', margins: { top: 0, left: 0, right: 0, bottom: 0 },
		info: { Title: 'Hojas de acceso al portal del alumno', Author: escuela() } });
	return toBuffer(doc, () => {
		hojas.forEach((hoja, index) => {
			const enHoja = index % 4;
			if (index && !enHoja) doc.addPage();
			const y = H.top + enHoja * H.alto;
			drawHoja(doc, hoja, y, url);
			// Línea de corte punteada entre tiras (y arriba/abajo de la hoja).
			doc.save().dash(4, { space: 3 }).lineWidth(0.6).strokeColor('#9ca3af');
			doc.moveTo(H.x, y).lineTo(H.x + H.w, y).stroke();
			doc.moveTo(H.x, y + H.alto).lineTo(H.x + H.w, y + H.alto).stroke();
			doc.restore();
		});
	});
};
