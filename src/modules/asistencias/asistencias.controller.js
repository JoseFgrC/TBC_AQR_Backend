import AsistenciasService from './asistencias.service.js';
import { buildReport, reportFilename } from './reporte.service.js';
import { generateAttendancePdf } from './reporte.pdf.js';
import { generateAttendanceCsv } from './reporte.csv.js';
import { success } from '../../utils/responses.js';
import { contentDisposition } from '../../utils/content-disposition.js';

export const scan = async (req, res) => success(res, await AsistenciasService.scan(req.validated.token, req.user.id, { confirmarSalida: req.validated.confirmar_salida === true }), 'Asistencia registrada', 201);
export const summary = async (req, res) => success(res, await AsistenciasService.daySummary(req.validated), 'Resumen del día');
export const history = async (req, res) => success(res, await AsistenciasService.history(req.validated), 'Historial de asistencias');
export const report = async (req, res) => success(res, await AsistenciasService.report(req.validated), 'Reporte de asistencia');

// Descargas: attachment (se guarda como archivo) y sin caché, porque traen datos de alumnos.
const sendFile = (res, buffer, type, filename) => res
	.type(type)
	.set('Content-Disposition', contentDisposition(filename, 'attachment'))
	.set('Cache-Control', 'no-store')
	.send(buffer);

export const reportPdf = async (req, res) => {
	const data = await buildReport(req.validated);
	sendFile(res, await generateAttendancePdf(data, { firmante: req.user.nombre }), 'application/pdf', reportFilename(data, 'pdf'));
};

export const reportCsv = async (req, res) => {
	const data = await buildReport(req.validated);
	sendFile(res, generateAttendanceCsv(data), 'text/csv; charset=utf-8', reportFilename(data, 'csv'));
};
