import { Router } from 'express';
import { validate, validId } from '../../middlewares/validate.middlewares.js';
import { requireRole } from '../../middlewares/auth.middlewares.js';
import { photoUpload } from '../../middlewares/upload.middlewares.js';
import { createAlumnoSchema, tutorSchema, updateAlumnoSchema } from './alumnos.schema.js';
import * as controller from './alumnos.controller.js';
import * as portal from '../portal/portal.controller.js';
import { accesoSchema, estadosSchema, hojasSchema } from '../portal/portal.schema.js';

const router = Router();
router.get('/', controller.list);
// Acceso al portal del alumno: estado de las cuentas, códigos y hojas de acceso (antes de /:id).
// Las respuestas llevan códigos en claro o datos de cuentas: sin caché.
const sinCache = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
router.get('/acceso', sinCache, validate(estadosSchema, 'query'), portal.estadosAcceso);
router.post('/acceso/hojas', sinCache, validate(hojasSchema), portal.hojasPdf);
router.get('/:id/acceso', sinCache, validId('id'), portal.estadoAcceso);
router.patch('/:id/acceso', sinCache, validId('id'), validate(accesoSchema), portal.setAcceso);
router.post('/:id/acceso/codigo', sinCache, validId('id'), portal.generarCodigo);
router.get('/:id', validId('id'), controller.get);
router.post('/', requireRole('directora'), validate(createAlumnoSchema), controller.create);
router.put('/:id', requireRole('directora'), validId('id'), validate(updateAlumnoSchema), controller.update);
router.post('/:id/foto', requireRole('directora'), validId('id'), photoUpload, controller.uploadPhoto);
router.post('/:id/tutores', requireRole('directora'), validId('id'), validate(tutorSchema), controller.addTutor);
router.delete('/:id/tutores/:padreId', requireRole('directora'), validId('id', 'padreId'), controller.removeTutor);
export default router;
