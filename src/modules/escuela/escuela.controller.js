import EscuelaService from './escuela.service.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { success } from '../../utils/responses.js';

export const publicos = async (_req, res) => success(res, await EscuelaService.publicos(), 'Escuela');
export const leer = async (_req, res) => success(res, await EscuelaService.leer(), 'Datos de la escuela');
export const guardar = async (req, res) => success(res, await EscuelaService.guardar(req.validated), 'Datos de la escuela guardados');
export const subirLogo = async (req, res) => {
	if (!req.file) throw new AppError('Envía una imagen JPG o PNG en el campo "foto" (form-data)', 400);
	return success(res, await EscuelaService.guardarLogo(req.file), 'Logo actualizado');
};
export const quitarLogo = async (_req, res) => success(res, await EscuelaService.quitarLogo(), 'Logo quitado');

// Manifest de la PWA con el nombre de la BD (el que genera Vite es fijo al compilar). Los íconos son
// archivos fijos de public/ del frontend (el logo de "Datos de la escuela" solo se usa dentro de la app).
// Se puede guardar en caché 10 min: no tiene datos privados.
export const manifest = async (_req, res) => {
	const { nombre, nombre_corto } = await EscuelaService.publicos();
	res.type('application/manifest+json').set('Cache-Control', 'public, max-age=600').send(JSON.stringify({
		name: nombre,
		short_name: nombre_corto.length > 12 ? nombre_corto.slice(0, 12).trim() : nombre_corto,
		description: 'Asistencia por QR, avisos a las familias por Telegram y calificaciones.',
		lang: 'es',
		start_url: '/',
		scope: '/',
		display: 'standalone',
		orientation: 'portrait',
		background_color: '#f3f7ef',
		theme_color: '#008544',
		icons: [
			{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
			{ src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
			{ src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
		],
	}));
};
