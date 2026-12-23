import { Router } from 'express';
import { authenticateAlumno } from '../../middlewares/alumno-auth.middlewares.js';
import { alumnoActivarLimiters, alumnoLimiter, alumnoLoginLimiters, alumnoPasswordLimiter } from '../../middlewares/rateLimiter.middlewares.js';
import { validate } from '../../middlewares/validate.middlewares.js';
import { activarSchema, asistenciaSchema, calificacionesSchema, loginSchema, passwordSchema } from './portal.schema.js';
import * as controller from './portal.controller.js';

// /api/alumno: portal del alumno. Solo acepta la sesión del alumno (authenticateAlumno); el id del
// alumno sale del token, nunca del cliente. Todas las respuestas sin caché (QR y datos de menores).
const router = Router();
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.post('/activar', ...alumnoActivarLimiters, validate(activarSchema), controller.activar);
router.post('/login', ...alumnoLoginLimiters, validate(loginSchema), controller.login);
router.get('/me', authenticateAlumno, alumnoLimiter, controller.me);
router.post('/logout', authenticateAlumno, alumnoLimiter, controller.logout);
router.patch('/password', authenticateAlumno, alumnoPasswordLimiter, validate(passwordSchema), controller.cambiarPassword);
router.get('/credencial', authenticateAlumno, alumnoLimiter, controller.credencial);
router.get('/calificaciones', authenticateAlumno, alumnoLimiter, validate(calificacionesSchema, 'query'), controller.calificaciones);
router.get('/calificaciones/pdf', authenticateAlumno, alumnoLimiter, validate(calificacionesSchema, 'query'), controller.boletaPdf);
router.get('/asistencia', authenticateAlumno, alumnoLimiter, validate(asistenciaSchema, 'query'), controller.asistencia);
export default router;
