import PDFDocument from 'pdfkit';
import { env } from '../../config/env.js';
import EscuelaService from '../escuela/escuela.service.js';
import { fit, generatedText } from '../asistencias/reporte.pdf.js';
import { PARCIALES, SUMA_APROBATORIA } from './calificaciones.service.js';

// Nombre de la escuela (tabla escuela). Cada generador llama antes a EscuelaService.datos().
const escuela = () => EscuelaService.actual().nombre;

// Reporte de calificaciones de un grupo en un semestre: hoja carta horizontal, una fila por alumno y una
// columna por materia con la suma de sus parciales. Mismos colores y pie que el de asistencias.
const PAGE_W = 792;
const PAGE_H = 612;
const MARGIN_X = 40;
const TOP = 40;
const CONTENT_W = PAGE_W - 2 * MARGIN_X;
const FOOTER_TOP = PAGE_H - 70;
const ROW_H = 14;
const HEAD_H = 34;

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

// Suma de la materia: "24.0"; pendiente con algo capturado: "16.0 (2/3)"; sin nada: "—".
export const cellText = materia => {
	if (materia.suma === null) return '—';
	const capturadas = materia.parciales.filter(value => value !== null).length;
	return materia.estado === 'Pendiente' ? `${materia.suma.toFixed(1)} (${capturadas}/${PARCIALES})` : materia.suma.toFixed(1);
};

const drawHeader = (doc, report) => {
	doc.font('Helvetica-Bold').fontSize(13).fillColor(C.primary).text(escuela(), MARGIN_X, TOP, { width: CONTENT_W, align: 'center' });
	doc.font('Helvetica-Bold').fontSize(17).fillColor(C.text).text('Reporte de calificaciones', { width: CONTENT_W, align: 'center' });
	doc.moveDown(0.3);
	const datos = [['Grupo', report.grado], ['Semestre', report.semestre.nombre], ['Fecha de generación', generatedText(report.generado)]];
	const y0 = doc.y;
	doc.rect(MARGIN_X, y0, CONTENT_W, datos.length * 14 + 8).lineWidth(0.6).strokeColor(C.line).stroke();
	datos.forEach(([label, value], i) => {
		const y = y0 + 6 + i * 14;
		doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text(`${label}:`, MARGIN_X + 10, y, { width: 110, lineBreak: false });
		doc.font('Helvetica').fontSize(9.5).fillColor(C.text).text(fit(doc, value, CONTENT_W - 130), MARGIN_X + 120, y, { width: CONTENT_W - 130, lineBreak: false });
	});
	doc.y = y0 + datos.length * 14 + 12;
	doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text(
		`Cada materia tiene ${PARCIALES} parciales de 0 a 10 y se aprueba con una suma de ${SUMA_APROBATORIA} o más (sin redondear). `
		+ 'En rojo, las materias reprobadas. "(2/3)": parciales capturados de una materia pendiente; "—": sin calificaciones.',
		MARGIN_X, doc.y, { width: CONTENT_W },
	);
	doc.moveDown(0.6);
};

const drawTable = (doc, report) => {
	const fijas = [
		{ label: 'No.', width: 24, align: 'right', value: (_a, i) => i + 1 },
		{ label: 'Alumno', width: 170, value: alumno => `${alumno.nombre}${alumno.baja ? ' (baja)' : ''}` },
	];
	const final = { label: 'Reprobadas', width: 56, align: 'center', value: alumno => alumno.reprobadas };
	const restante = CONTENT_W - fijas.reduce((s, c) => s + c.width, 0) - final.width;
	const ancho = report.materias.length ? Math.max(restante / report.materias.length, 30) : restante;
	const porMateria = report.materias.map((materia, index) => ({
		label: materia.nombre, width: ancho, align: 'center', materia: index,
		value: alumno => cellText(alumno.materias[index]),
	}));
	// Con muchas materias la tabla no cabe a lo ancho: se parte en bloques de columnas.
	const porBloque = Math.max(Math.floor(restante / ancho), 1);
	const bloques = [];
	for (let i = 0; i < Math.max(porMateria.length, 1); i += porBloque) bloques.push(porMateria.slice(i, i + porBloque));

	bloques.forEach((bloque, numero) => {
		const cols = [...fijas, ...bloque, final];
		const header = () => {
			const y = doc.y;
			doc.rect(MARGIN_X, y, CONTENT_W, HEAD_H).fill(C.head);
			let x = MARGIN_X;
			doc.font('Helvetica-Bold').fontSize(7).fillColor(C.text);
			for (const col of cols) {
				doc.text(col.label, x + 3, y + 4, { width: col.width - 6, height: HEAD_H - 6, align: col.align || 'left', ellipsis: true });
				x += col.width;
			}
			doc.y = y + HEAD_H;
		};
		if (numero > 0 || doc.y + HEAD_H + ROW_H * 2 > FOOTER_TOP) { doc.addPage(); doc.y = TOP; }
		if (bloques.length > 1) {
			doc.font('Helvetica-Bold').fontSize(10).fillColor(C.primary).text(`Materias (parte ${numero + 1} de ${bloques.length})`, MARGIN_X, doc.y);
			doc.moveDown(0.2);
		}
		header();
		if (!report.alumnos.length) {
			doc.font('Helvetica-Oblique').fontSize(9).fillColor(C.muted).text('No hay alumnos activos en este grupo.', MARGIN_X + 4, doc.y + 5);
			return;
		}
		report.alumnos.forEach((alumno, index) => {
			if (doc.y + ROW_H > FOOTER_TOP) { doc.addPage(); doc.y = TOP; header(); }
			const y = doc.y;
			if (index % 2) doc.rect(MARGIN_X, y, CONTENT_W, ROW_H).fill(C.zebra);
			let x = MARGIN_X;
			for (const col of cols) {
				const reprobada = col.materia !== undefined && alumno.materias[col.materia].estado === 'Reprobada';
				if (reprobada) doc.rect(x, y, col.width, ROW_H).fill(C.low);
				const bold = reprobada || (col === final && alumno.reprobadas > 0);
				doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(bold ? C.lowText : C.text);
				doc.text(fit(doc, col.value(alumno, index), col.width - 6), x + 3, y + 3.5, { width: col.width - 6, align: col.align || 'left', lineBreak: false });
				x += col.width;
			}
			doc.moveTo(MARGIN_X, y + ROW_H).lineTo(MARGIN_X + CONTENT_W, y + ROW_H).lineWidth(0.4).strokeColor(C.line).stroke();
			doc.y = y + ROW_H;
		});
	});
};

const drawFooters = (doc, firmante) => {
	const { start, count } = doc.bufferedPageRange();
	for (let i = start; i < start + count; i++) {
		doc.switchToPage(i);
		doc.page.margins.bottom = 0;
		const lineY = PAGE_H - 44;
		doc.moveTo(MARGIN_X, lineY).lineTo(MARGIN_X + 210, lineY).lineWidth(0.7).strokeColor(C.text).stroke();
		doc.font('Helvetica-Bold').fontSize(8).fillColor(C.text).text(firmante || 'Nombre y firma', MARGIN_X, lineY + 4, { width: 260, lineBreak: false });
		doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text('Directora', MARGIN_X, lineY + 14, { width: 260, lineBreak: false });
		doc.font('Helvetica').fontSize(8).fillColor(C.muted)
			.text(`Página ${i - start + 1} de ${count}`, PAGE_W - MARGIN_X - 150, lineY + 4, { width: 150, align: 'right', lineBreak: false });
	}
};

const construir = (report, { firmante } = {}) => new Promise((resolve, reject) => {
	const doc = new PDFDocument({
		size: 'LETTER',
		layout: 'landscape',
		margins: { top: TOP, left: MARGIN_X, right: MARGIN_X, bottom: PAGE_H - FOOTER_TOP },
		bufferPages: true,
		info: { Title: `Calificaciones ${report.grado} - ${report.semestre.nombre}`, Author: escuela() },
	});
	const chunks = [];
	doc.on('data', chunk => chunks.push(chunk));
	doc.on('end', () => resolve(Buffer.concat(chunks)));
	doc.on('error', reject);
	drawHeader(doc, report);
	drawTable(doc, report);
	drawFooters(doc, firmante);
	doc.end();
});

// Lee antes los datos de la escuela (su nombre va en el encabezado).
export const generateGradesPdf = async (report, opciones) => {
	await EscuelaService.datos();
	return construir(report, opciones);
};
