import { Router } from 'express';
import { authenticate, requireRole } from '../../middlewares/auth.middlewares.js';
import { accountLimiter } from '../../middlewares/rateLimiter.middlewares.js';
import { photoUpload } from '../../middlewares/upload.middlewares.js';
import { validate } from '../../middlewares/validate.middlewares.js';
import { escuelaSchema } from './escuela.schema.js';
import * as controller from './escuela.controller.js';

// /api/escuela. Sin sesión: lo que muestra el login y el manifest. El resto, solo la directora.
const router = Router();
router.get('/publica', controller.publicos);
router.get('/manifest.webmanifest', controller.manifest);
const directora = [authenticate, accountLimiter, requireRole('directora')];
router.get('/', ...directora, controller.leer);
router.put('/', ...directora, validate(escuelaSchema), controller.guardar);
router.post('/logo', ...directora, photoUpload, controller.subirLogo);
router.delete('/logo', ...directora, controller.quitarLogo);
export default router;
