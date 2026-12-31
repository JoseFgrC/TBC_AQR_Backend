import { Router } from 'express';
import { validate, validId } from '../../middlewares/validate.middlewares.js';
import {
	asignacionesSchema, boletaSchema, capturaSchema, historialSchema, loteSchema, materiasLoteSchema, materiasQuerySchema,
	periodoSchema, reporteSchema, semestreSchema, updateMateriaSchema, updateSemestreSchema,
} from './calificaciones.schema.js';
import * as controller from './calificaciones.controller.js';

// Todo el módulo es solo de la directora: app.js monta este router detrás de requireRole('directora').
const router = Router();
router.get('/semestres', controller.listSemestres);
router.post('/semestres', validate(semestreSchema), controller.createSemestre);
router.patch('/semestres/:id', validId('id'), validate(updateSemestreSchema), controller.updateSemestre);
router.put('/semestres/:id/asignaciones', validId('id'), validate(asignacionesSchema), controller.guardarAsignaciones);
router.patch('/periodos/:id', validId('id'), validate(periodoSchema), controller.setPeriodo);
router.get('/materias', validate(materiasQuerySchema, 'query'), controller.listMaterias);
router.post('/materias', validate(materiasLoteSchema), controller.createMaterias);
router.put('/materias/:id', validId('id'), validate(updateMateriaSchema), controller.updateMateria);
router.delete('/materias/:id', validId('id'), controller.deleteMateria);
router.get('/', validate(capturaSchema, 'query'), controller.captura);
router.put('/', validate(loteSchema), controller.guardar);
router.get('/alumno/:id', validId('id'), validate(boletaSchema, 'query'), controller.boleta);
router.get('/alumno/:id/pdf', validId('id'), validate(boletaSchema, 'query'), controller.boletaPdf);
router.get('/historial', validate(historialSchema, 'query'), controller.historial);
router.get('/reporte', validate(reporteSchema, 'query'), controller.report);
router.get('/reporte/pdf', validate(reporteSchema, 'query'), controller.reportPdf);
router.get('/reporte/csv', validate(reporteSchema, 'query'), controller.reportCsv);
router.get('/reporte/boletas', validate(reporteSchema, 'query'), controller.boletasPdf);
export default router;
