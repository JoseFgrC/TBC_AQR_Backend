import CalificacionesService, { limpiarNombre, parcialesDe, reportFilename } from './calificaciones.service.js';
import { generateGradesPdf } from './reporte.pdf.js';
import { generateGradesCsv } from './reporte.csv.js';
import { generateBoletaPdf, generateBoletasPdf } from '../portal/portal.pdf.js';
import { success } from '../../utils/responses.js';
import { contentDisposition } from '../../utils/content-disposition.js';

export const listSemestres = async (_req, res) => success(res, await CalificacionesService.listSemestres(), 'Semestres');
export const createSemestre = async (req, res) => success(res, await CalificacionesService.createSemestre(req.validated), 'Semestre creado', 201);
export const updateSemestre = async (req, res) => success(res, await CalificacionesService.updateSemestre(req.params.id, req.validated), 'Semestre guardado');
export const guardarAsignaciones = async (req, res) => success(res,
	await CalificacionesService.guardarAsignaciones(req.params.id, req.validated.asignaciones), 'Materias asignadas');
export const setPeriodo = async (req, res) => success(res, await CalificacionesService.setPeriodoAbierto(req.params.id, req.validated.abierto), 'Periodo actualizado');
export const listMaterias = async (req, res) => success(res, await CalificacionesService.listMaterias(req.validated), 'Materias');
export const createMaterias = async (req, res) => success(res, await CalificacionesService.createMaterias(req.validated.nombres), 'Materias agregadas', 201);
export const updateMateria = async (req, res) => success(res, await CalificacionesService.updateMateria(req.params.id, req.validated), 'Materia actualizada');
export const deleteMateria = async (req, res) => success(res, await CalificacionesService.deleteMateria(req.params.id), 'Materia borrada');
export const captura = async (req, res) => success(res, await CalificacionesService.captura(req.validated), 'Calificaciones del grupo');
export const guardar = async (req, res) => success(res, await CalificacionesService.guardar(req.validated, req.user.id), 'Calificaciones guardadas');
export const boleta = async (req, res) => success(res, await CalificacionesService.boleta(req.params.id, req.validated.id_semestre), 'Boleta');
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

// Boleta de un alumno desde el panel: con todo lo capturado (los parciales abiertos se marcan).
export const boletaPdf = async (req, res) => {
	const data = await CalificacionesService.boleta(req.params.id, req.validated.id_semestre);
	const alumno = { nombre: data.alumno.nombre, grupo: data.alumno.grado };
	sendFile(res, await generateBoletaPdf(alumno, data, { origen: 'panel' }), 'application/pdf',
		`boleta-${limpiarNombre(data.alumno.nombre) || 'alumno'}-${limpiarNombre(data.semestre.nombre) || 'semestre'}.pdf`);
};

// Boletas del grupo con los mismos filtros que la pantalla: una boleta por alumno.
export const boletasPdf = async (req, res) => {
	const data = await CalificacionesService.buildReport(req.validated);
	const parciales = parcialesDe(await CalificacionesService.findSemestre(req.validated.id_semestre));
	const boletas = data.alumnos.map(alumno => ({
		alumno: { nombre: `${alumno.nombre}${alumno.baja ? ' (baja)' : ''}`, grupo: data.grado },
		data: { semestre: data.semestre, parciales, materias: alumno.materias, resumen: alumno },
	}));
	sendFile(res, await generateBoletasPdf(boletas, { origen: 'panel' }), 'application/pdf', reportFilename(data, 'pdf', 'boletas'));
};
