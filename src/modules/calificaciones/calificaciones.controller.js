import CalificacionesService, { reportFilename } from './calificaciones.service.js';
import { generateGradesPdf } from './reporte.pdf.js';
import { generateGradesCsv } from './reporte.csv.js';
import { success } from '../../utils/responses.js';
import { contentDisposition } from '../../utils/content-disposition.js';

export const listMaterias = async (_req, res) => success(res, await CalificacionesService.listMaterias(), 'Materias');
export const createMateria = async (req, res) => success(res, await CalificacionesService.createMateria(req.validated), 'Materia creada', 201);
export const updateMateria = async (req, res) => success(res, await CalificacionesService.updateMateria(req.params.id, req.validated), 'Materia actualizada');
export const listCiclos = async (_req, res) => success(res, await CalificacionesService.listCiclos(), 'Ciclos');
export const createCiclo = async (req, res) => success(res, await CalificacionesService.createCiclo(req.validated), 'Ciclo creado', 201);
export const setPeriodo = async (req, res) => success(res, await CalificacionesService.setPeriodoAbierto(req.params.id, req.validated.abierto), 'Periodo actualizado');
export const captura = async (req, res) => success(res, await CalificacionesService.captura(req.validated), 'Calificaciones del grupo');
export const guardar = async (req, res) => success(res, await CalificacionesService.guardar(req.validated, req.user.id), 'Calificaciones guardadas');
export const boleta = async (req, res) => success(res, await CalificacionesService.boleta(req.params.id, req.validated.id_ciclo), 'Boleta');
export const report = async (req, res) => success(res, await CalificacionesService.buildReport(req.validated), 'Reporte de calificaciones');
export const historial = async (req, res) => success(res, await CalificacionesService.historial(req.validated.id_alumno), 'Historial de calificaciones');

// Descargas: attachment y sin caché, porque traen calificaciones de menores.
const sendFile = (res, buffer, type, filename) => res
	.type(type)
	.set('Content-Disposition', contentDisposition(filename, 'attachment'))
	.set('Cache-Control', 'no-store')
	.send(buffer);

export const reportPdf = async (req, res) => {
	const data = await CalificacionesService.buildReport(req.validated);
	sendFile(res, await generateGradesPdf(data, { firmante: req.user.nombre }), 'application/pdf', reportFilename(data, 'pdf'));
};

export const reportCsv = async (req, res) => {
	const data = await CalificacionesService.buildReport(req.validated);
	sendFile(res, generateGradesCsv(data), 'text/csv; charset=utf-8', reportFilename(data, 'csv'));
};
