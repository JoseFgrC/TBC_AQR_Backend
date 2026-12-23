import { Router } from 'express';
import { intField, validate, validId, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';
import * as controller from './credenciales.controller.js';

const regenerateSchema = objectSchema({ motivo: stringField('motivo', { required: false, max: 255 }) });
const batchSchema = objectSchema({ id_grupo: intField('id_grupo', { required: false }) });

const router = Router();
// Todas las respuestas llevan el token del QR (o los anteriores): sin caché (PC compartida de la dirección).
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/lote/pdf', validate(batchSchema, 'query'), controller.batchPdf);
router.get('/:alumnoId', validId('alumnoId'), controller.get);
router.get('/:alumnoId/pdf', validId('alumnoId'), controller.pdf);
router.get('/:alumnoId/historial', validId('alumnoId'), controller.history);
router.post('/:alumnoId/regenerar', validId('alumnoId'), validate(regenerateSchema), controller.regenerate);
export default router;
