import { Router } from 'express';
import { validate, validId } from '../../middlewares/validate.middlewares.js';
import { estadoSchema, grupoSchema, moverSchema, promoverSchema } from './grupos.schema.js';
import * as controller from './grupos.controller.js';

// Solo la directora: app.js monta este router detrás de requireRole('directora').
// Sin DELETE: un grupo se desactiva (las FK impiden borrar uno con alumnos o materias).
const router = Router();
router.get('/', controller.list);
router.post('/', validate(grupoSchema), controller.create);
router.post('/mover', validate(moverSchema), controller.mover);
router.get('/:id', validId('id'), controller.get);
router.put('/:id', validId('id'), validate(grupoSchema), controller.update);
router.patch('/:id/estado', validId('id'), validate(estadoSchema), controller.setEstado);
router.post('/:id/promover', validId('id'), validate(promoverSchema), controller.promover);
export default router;
