import PDFDocument from 'pdfkit';
import { env } from '../../config/env.js';
import EscuelaService from '../escuela/escuela.service.js';
import { nombreConBaja, UMBRAL_ASISTENCIA } from './reporte.service.js';

// Nombre de la escuela (tabla escuela). Cada generador llama antes a EscuelaService.datos().
const escuela = () => EscuelaService.actual().nombre;

// Reporte de asistencia en hoja carta, para la directora y para entregar a supervisión.
const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 50;
const TOP = 46;
const CONTENT_W = PAGE_W - 2 * MARGIN_X;
const FOOTER_TOP = PAGE_H - 86; // el contenido termina aquí; abajo van la firma y el número de página
const ROW_H = 14; // ~30 alumnos caben en la primera hoja
const HEAD_H = 24;

const C = {
	primary: '#1e3a8a',
	text: '#111827',
	muted: '#4b5563',
	line: '#d1d5db',
	zebra: '#f3f4f6',
	head: '#e0e7ff',
	low: '#fde2e2',
	lowText: '#b91c1c',
	warn: '#92400e',
};

// ---------- Formatos ----------
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const parts = iso => iso.split('-').map(Number);
export const longDate = iso => { const [y, m, d] = parts(iso); return `${d} de ${MESES[m - 1]} de ${y}`; };
export const periodText = (desde, hasta) => {
	const [y1, m1, d1] = parts(desde);
	const [y2, m2, d2] = parts(hasta);
	if (desde === hasta) return longDate(desde);
	if (y1 === y2 && m1 === m2) return `${d1} al ${d2} de ${MESES[m2 - 1]} de ${y2}`;
	if (y1 === y2) return `${d1} de ${MESES[m1 - 1]} al ${d2} de ${MESES[m2 - 1]} de ${y2}`;
	return `${longDate(desde)} al ${longDate(hasta)}`;
};
const shortDate = iso => {
	const [y, m, d] = parts(iso);
	const weekday = DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
	return `${weekday} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
};
export const generatedText = date => {
	const pad = value => String(value).padStart(2, '0');
	return `${date.getDate()} de ${MESES[date.getMonth()]} de ${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())} h`;
};
export const pctText = value => (value === null ? '—' : `${value.toFixed(1)} %`);

// Recorta con "…" a un ancho dado (una sola línea).
export const fit = (doc, text, width) => {
	const value = String(text ?? '');
	if (doc.widthOfString(value) <= width) return value;
	let low = 0;
	let high = value.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (doc.widthOfString(`${value.slice(0, mid)}…`) <= width) low = mid; else high = mid - 1;
	}
	return `${value.slice(0, low).trimEnd()}…`;
};

// ---------- Tabla que continúa en la hoja siguiente repitiendo el encabezado ----------
// columns: [{ label, width, align, value(row, index), style?(row) -> { color, bold } }]
const drawTable = (doc, { columns, rows, title, rowFill, empty }) => {
	const fixed = columns.reduce((sum, col) => sum + (col.width || 0), 0);
	const cols = columns.map(col => ({ ...col, width: col.width || CONTENT_W - fixed }));

	const header = continued => {
		doc.font('Helvetica-Bold').fontSize(11).fillColor(C.primary)
			.text(continued ? `${title} (continuación)` : title, MARGIN_X, doc.y, { width: CONTENT_W, lineBreak: false });
		const y = doc.y + 4;
		doc.rect(MARGIN_X, y, CONTENT_W, HEAD_H).fill(C.head);
		let x = MARGIN_X;
		doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.text);
		for (const col of cols) {
			const h = doc.heightOfString(col.label, { width: col.width - 8, align: col.align });
			doc.text(col.label, x + 4, y + (HEAD_H - h) / 2, { width: col.width - 8, align: col.align || 'left' });
			x += col.width;
		}
		doc.y = y + HEAD_H;
	};

	const ensure = (height, continued = true) => {
		if (doc.y + height <= FOOTER_TOP) return false;
		doc.addPage();
		doc.y = TOP;
		if (continued) header(true);
		return true;
	};

	ensure(20 + HEAD_H + ROW_H * 2, false);
	header(false);
	if (!rows.length) {
		doc.font('Helvetica-Oblique').fontSize(9).fillColor(C.muted).text(empty, MARGIN_X + 4, doc.y + 5, { width: CONTENT_W - 8 });
		doc.y += 6;
		return;
	}
	rows.forEach((row, index) => {
		ensure(ROW_H);
		const y = doc.y;
		const fill = rowFill?.(row) || (index % 2 ? C.zebra : null);
		if (fill) doc.rect(MARGIN_X, y, CONTENT_W, ROW_H).fill(fill);
		let x = MARGIN_X;
		for (const col of cols) {
			const style = col.style?.(row) || {};
			doc.font(style.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(style.color || C.text);
			doc.text(fit(doc, col.value(row, index), col.width - 8), x + 4, y + 3.5, { width: col.width - 8, align: col.align || 'left', lineBreak: false });
			x += col.width;
		}
		doc.moveTo(MARGIN_X, y + ROW_H).lineTo(MARGIN_X + CONTENT_W, y + ROW_H).lineWidth(0.4).strokeColor(C.line).stroke();
		doc.y = y + ROW_H;
	});
};

// ---------- Secciones ----------
const drawHeader = (doc, report) => {
	doc.font('Helvetica-Bold').fontSize(13).fillColor(C.primary).text(escuela(), MARGIN_X, TOP, { width: CONTENT_W, align: 'center' });
	doc.font('Helvetica-Bold').fontSize(17).fillColor(C.text).text('Reporte de asistencia', { width: CONTENT_W, align: 'center' });
	doc.moveDown(0.3);

	const grupo = report.alumno
		? `${report.alumno.nombre}${report.alumno.grado ? ` (grupo ${report.alumno.grado})` : ''}`
		: report.grado || 'Todos los grupos';
	const datos = [
		['Periodo', periodText(report.desde, report.hasta)],
		[report.alumno ? 'Alumno' : 'Grupo', grupo],
		['Fecha de generación', generatedText(report.generado)],
	];
	const y0 = doc.y;
	doc.rect(MARGIN_X, y0, CONTENT_W, datos.length * 14 + 8).lineWidth(0.6).strokeColor(C.line).stroke();
	datos.forEach(([label, value], i) => {
		const y = y0 + 6 + i * 14;
		doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text(`${label}:`, MARGIN_X + 10, y, { width: 110, lineBreak: false });
		doc.font('Helvetica').fontSize(9.5).fillColor(C.text).text(fit(doc, value, CONTENT_W - 130), MARGIN_X + 120, y, { width: CONTENT_W - 130, lineBreak: false });
	});
	doc.y = y0 + datos.length * 14 + 14;
	if (report.hastaEfectivo < report.hasta) {
		doc.font('Helvetica-Oblique').fontSize(8).fillColor(C.warn)
			.text(`El periodo termina después de hoy: solo se cuentan los días hasta el ${longDate(report.hastaEfectivo)}.`, MARGIN_X, doc.y, { width: CONTENT_W });
		doc.moveDown(0.4);
	}
};

const drawSummary = (doc, { resumen, alumno }) => {
	doc.font('Helvetica-Bold').fontSize(11).fillColor(C.primary).text('Resumen general', MARGIN_X, doc.y, { width: CONTENT_W });
	const tiles = [
		['Días hábiles', resumen.dias_habiles],
		['Alumnos', resumen.alumnos],
		[alumno ? 'Asistencia' : 'Asistencia del grupo', pctText(resumen.porcentaje)],
		['Faltas', resumen.faltas],
		['Retardos', resumen.retardos],
		['Salidas anticipadas', resumen.salidas_anticipadas],
	];
	const gap = 6;
	const w = (CONTENT_W - gap * (tiles.length - 1)) / tiles.length;
	const y = doc.y + 4;
	tiles.forEach(([label, value], i) => {
		const x = MARGIN_X + i * (w + gap);
		const low = label.startsWith('Asistencia') && resumen.porcentaje !== null && resumen.porcentaje < UMBRAL_ASISTENCIA;
		doc.rect(x, y, w, 40).lineWidth(0.6).fillAndStroke(low ? C.low : '#f9fafb', C.line);
		doc.font('Helvetica-Bold').fontSize(15).fillColor(low ? C.lowText : C.text).text(String(value), x, y + 7, { width: w, align: 'center', lineBreak: false });
		doc.font('Helvetica').fontSize(7).fillColor(C.muted).text(label, x + 2, y + 27, { width: w - 4, align: 'center', lineBreak: false });
	});
	doc.y = y + 47;
	const notas = [
		'Días hábiles: días con clases del periodo; no cuentan fines de semana, días sin clases ni Consejo Técnico. '
			+ 'A un alumno dado de alta a mitad del periodo se le cuenta desde su alta.',
		`% de asistencia = días con entrada registrada ÷ días hábiles del alumno. Se resaltan los alumnos con menos del ${UMBRAL_ASISTENCIA} %`
			+ (resumen.bajo_umbral ? ` (${resumen.bajo_umbral} en este reporte).` : '.'),
	];
	doc.font('Helvetica').fontSize(7.5).fillColor(C.muted);
	for (const nota of notas) doc.text(nota, MARGIN_X, doc.y, { width: CONTENT_W });
	doc.moveDown(0.6);
};

const drawStudents = (doc, report) => {
	const low = row => row.bajo;
	const columns = [
		{ label: 'No.', width: 26, align: 'right', value: (_row, i) => i + 1, style: () => ({ color: C.muted }) },
		{ label: 'Nombre', value: nombreConBaja, style: row => (low(row) ? { bold: true } : {}) },
		...(report.grado || report.alumno ? [] : [{ label: 'Grupo', width: 44, align: 'center', value: row => row.grado || '—' }]),
		{ label: 'Asistencias', width: 58, align: 'center', value: row => row.asistencias },
		{ label: 'Faltas', width: 46, align: 'center', value: row => row.faltas, style: row => (row.faltas ? { color: C.lowText } : {}) },
		{ label: 'Retardos', width: 50, align: 'center', value: row => row.retardos },
		{ label: 'Salidas anticipadas', width: 60, align: 'center', value: row => row.salidas_anticipadas },
		{ label: '% de asistencia', width: 62, align: 'right', value: row => pctText(row.porcentaje), style: row => (low(row) ? { bold: true, color: C.lowText } : { bold: true }) },
	];
	drawTable(doc, {
		title: 'Asistencia por alumno',
		columns,
		rows: report.alumnos,
		rowFill: row => (low(row) ? C.low : null),
		empty: 'No hay alumnos activos con estos filtros.',
	});
	doc.moveDown(0.8);
};

const ESTADO_COLOR = { Falta: C.lowText, Retardo: C.warn };
const drawDetail = (doc, report) => {
	drawTable(doc, {
		title: 'Detalle día por día',
		columns: [
			{ label: 'Fecha', width: 120, value: row => shortDate(row.fecha) },
			{ label: 'Hora de entrada', width: 90, align: 'center', value: row => row.entrada || '—' },
			{ label: 'Hora de salida', width: 90, align: 'center', value: row => row.salida || '—' },
			{ label: 'Estado', value: row => row.estado, style: row => ({ color: ESTADO_COLOR[row.estado.split(' ·')[0]], bold: row.estado.startsWith('Falta') }) },
		],
		rows: report.detalle,
		empty: 'No hubo días con clases en el periodo.',
	});
};

// Pie de cada hoja: firma de la directora y "Página X de Y".
const drawFooters = (doc, firmante) => {
	const { start, count } = doc.bufferedPageRange();
	for (let i = start; i < start + count; i++) {
		doc.switchToPage(i);
		// Sin margen inferior para que escribir en el pie no agregue hojas.
		doc.page.margins.bottom = 0;
		const lineY = PAGE_H - 48;
		doc.moveTo(MARGIN_X, lineY).lineTo(MARGIN_X + 210, lineY).lineWidth(0.7).strokeColor(C.text).stroke();
		doc.font('Helvetica-Bold').fontSize(8).fillColor(C.text)
			.text(firmante || 'Nombre y firma', MARGIN_X, lineY + 4, { width: 260, lineBreak: false });
		doc.font('Helvetica').fontSize(7.5).fillColor(C.muted).text('Directora', MARGIN_X, lineY + 14, { width: 260, lineBreak: false });
		doc.font('Helvetica').fontSize(8).fillColor(C.muted)
			.text(`Página ${i - start + 1} de ${count}`, PAGE_W - MARGIN_X - 150, lineY + 4, { width: 150, align: 'right', lineBreak: false });
	}
};

// report: resultado de buildReport. firmante: nombre de quien descarga (la directora).
const construir = (report, { firmante } = {}) => new Promise((resolve, reject) => {
	const doc = new PDFDocument({
		size: 'LETTER',
		margins: { top: TOP, left: MARGIN_X, right: MARGIN_X, bottom: PAGE_H - FOOTER_TOP },
		bufferPages: true,
		info: { Title: `Reporte de asistencia ${report.desde} al ${report.hasta}`, Author: escuela() },
	});
	const chunks = [];
	doc.on('data', chunk => chunks.push(chunk));
	doc.on('end', () => resolve(Buffer.concat(chunks)));
	doc.on('error', reject);
	drawHeader(doc, report);
	drawSummary(doc, report);
	drawStudents(doc, report);
	if (report.detalle) drawDetail(doc, report);
	drawFooters(doc, firmante);
	doc.end();
});

// Lee antes los datos de la escuela (su nombre va en el encabezado).
export const generateAttendancePdf = async (report, opciones) => {
	await EscuelaService.datos();
	return construir(report, opciones);
};
