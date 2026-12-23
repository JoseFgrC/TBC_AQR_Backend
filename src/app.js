import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { authenticate, requireRole } from './middlewares/auth.middlewares.js';
import { accountLimiter, apiLimiter } from './middlewares/rateLimiter.middlewares.js';
import { errorHandler, notFound } from './middlewares/error.middlewares.js';
import authRoutes from './modules/auth/auth.routes.js';
import alumnosRoutes from './modules/alumnos/alumnos.routes.js';
import asistenciasRoutes from './modules/asistencias/asistencias.routes.js';
import padresRoutes from './modules/padres/padres.routes.js';
import credencialesRoutes from './modules/credenciales/credenciales.routes.js';
import horariosRoutes from './modules/horarios/horarios.routes.js';
import calificacionesRoutes from './modules/calificaciones/calificaciones.routes.js';
import gruposRoutes from './modules/grupos/grupos.routes.js';
import portalRoutes from './modules/portal/portal.routes.js';
import escuelaRoutes from './modules/escuela/escuela.routes.js';
import { UPLOADS_DIR } from './modules/alumnos/fotos.service.js';
import { hoy } from './modules/horarios/horarios.service.js';
import { db } from './config/db.js';
import { failure, success } from './utils/responses.js';

// Health check: responde 200 solo si MySQL contesta y su fecha (CURDATE) coincide con la de Node.
// Si no coinciden, MySQL y Node están en zonas horarias distintas y las asistencias se guardarían
// en el día equivocado (AUDITORIA.md, A2).
const health = async (_req, res) => {
	let fechaBd;
	try {
		const [[row]] = await db.query('SELECT CURDATE() AS fecha');
		fechaBd = row.fecha;
	} catch {
		return failure(res, 'Base de datos no disponible', 503);
	}
	if (fechaBd !== hoy()) return failure(res, 'La fecha de MySQL y la del servidor no coinciden (zona horaria)', 503);
	return success(res, { status: 'ok', bd: 'ok', fecha: fechaBd }, 'API disponible');
};

// Producción: 'combined' (IP, fecha, método, ruta, estado, tamaño y navegador; sin colores en los
// logs de PM2). Desarrollo: 'dev', corto y con colores (AUDITORIA.md, B5).
export const requestLogFormat = nodeEnv => (nodeEnv === 'production' ? 'combined' : 'dev');

const app = express();
// Solo se lee X-Forwarded-For si la conexión viene de un proxy de confianza (TRUST_PROXY).
app.set('trust proxy', env.trustProxy);
app.use(helmet());
app.use(cors({ origin: env.corsOrigins, credentials: true }));
// Ningún endpoint necesita más de unos KB, y el frontend nunca manda cuerpos comprimidos: sin inflate
// no se descomprime nada (cierra el DoS de body-parser con gzip; AUDITORIA.md, A4 y B6).
app.use(express.json({ limit: '100kb', inflate: false }));
app.use(morgan(requestLogFormat(env.nodeEnv)));
// Fotos guardadas en disco (cuando no hay Cloudinary); se permiten desde el frontend en otro origen.
app.use('/uploads', express.static(UPLOADS_DIR, { setHeaders: res => res.set('Cross-Origin-Resource-Policy', 'cross-origin') }));
app.use(apiLimiter);
app.get('/health', health);
// La misma comprobación bajo /api, que es lo único que Nginx reenvía al backend.
app.get(`${env.apiPrefix}/health`, health);
app.use(`${env.apiPrefix}/auth`, authRoutes);
// Datos de la escuela: /publica y el manifest sin sesión; el resto, solo la directora (dentro del router).
app.use(`${env.apiPrefix}/escuela`, escuelaRoutes);
// Alumnos, tutores, credenciales y la mayoría de horarios: solo la directora.
// El personal de entrada ('escaner') solo escanea y consulta el horario del día.
// accountLimiter cuenta por cuenta (no por IP): los escáneres de la escuela comparten IP (M4).
// Catálogo de grupos: solo la directora.
app.use(`${env.apiPrefix}/grupos`, authenticate, accountLimiter, requireRole('directora'), gruposRoutes);
app.use(`${env.apiPrefix}/alumnos`, authenticate, accountLimiter, requireRole('directora'), alumnosRoutes);
app.use(`${env.apiPrefix}/asistencias`, authenticate, accountLimiter, asistenciasRoutes);
app.use(`${env.apiPrefix}/padres`, authenticate, accountLimiter, requireRole('directora'), padresRoutes);
app.use(`${env.apiPrefix}/credenciales`, authenticate, accountLimiter, requireRole('directora'), credencialesRoutes);
app.use(`${env.apiPrefix}/horarios`, authenticate, accountLimiter, horariosRoutes);
// Calificaciones de menores: solo la directora, en todas las rutas.
app.use(`${env.apiPrefix}/calificaciones`, authenticate, accountLimiter, requireRole('directora'), calificacionesRoutes);
// Portal del alumno: su propia sesión (authenticateAlumno dentro del router), separada del personal.
app.use(`${env.apiPrefix}/alumno`, portalRoutes);
app.use(notFound);
app.use(errorHandler);
export default app;
