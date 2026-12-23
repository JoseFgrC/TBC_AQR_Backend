import { Router } from 'express';
import { validate, validId } from '../../middlewares/validate.middlewares.js';
import {
	boletaSchema, capturaSchema, cicloSchema, createMateriaSchema, historialSchema, loteSchema,
	periodoSchema, reporteSchema, updateMateriaSchema,
} from './calificaciones.schema.js';
import * as controller from './calificaciones.controller.js';

// Todo el módulo es solo de la directora: app.js monta este router detrás de requireRole('directora').
const router = Router();
router.get('/materias', controller.listMaterias);
router.post('/materias', validate(createMateriaSchema), controller.createMateria);
router.put('/materias/:id', validId('id'), validate(updateMateriaSchema), controller.updateMateria);
router.get('/ciclos', controller.listCiclos);
router.post('/ciclos', validate(cicloSchema), controller.createCiclo);
router.patch('/periodos/:id', validId('id'), validate(periodoSchema), controller.setPeriodo);
router.get('/', validate(capturaSchema, 'query'), controller.captura);
router.put('/', validate(loteSchema), controller.guardar);
router.get('/alumno/:id', validId('id'), validate(boletaSchema, 'query'), controller.boleta);
router.get('/historial', validate(historialSchema, 'query'), controller.historial);
router.get('/reporte', validate(reporteSchema, 'query'), controller.report);
router.get('/reporte/pdf', validate(reporteSchema, 'query'), controller.reportPdf);
router.get('/reporte/csv', validate(reporteSchema, 'query'), controller.reportCsv);
export default router;
