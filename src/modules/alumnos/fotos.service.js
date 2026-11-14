import fs from 'node:fs/promises';
import path from 'node:path';
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

// UPLOADS_DIR en el entorno solo lo usan las pruebas (carpeta temporal); en producción es ./uploads.
export const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || 'uploads');
const LOCAL_PREFIX = `${env.publicUrl}/uploads/`;
const useCloudinary = Boolean(env.cloudinary.cloudName && env.cloudinary.apiKey && env.cloudinary.apiSecret);
if (useCloudinary) {
	cloudinary.config({ cloud_name: env.cloudinary.cloudName, api_key: env.cloudinary.apiKey, api_secret: env.cloudinary.apiSecret });
}

const uploadToCloudinary = (alumnoId, buffer) => new Promise((resolve, reject) => {
	cloudinary.uploader.upload_stream({
		folder: 'tbc_aqr/alumnos',
		public_id: `alumno-${alumnoId}`,
		overwrite: true,
		format: 'jpg',
		transformation: [{ width: 600, height: 750, crop: 'fill', gravity: 'face' }],
	}, (error, result) => (error ? reject(error) : resolve(result.secure_url))).end(buffer);
});

// Guarda la foto y devuelve la URL pública. Sin Cloudinary configurado, la guarda en ./uploads.
export const savePhoto = async (alumnoId, file) => {
	if (useCloudinary) return uploadToCloudinary(alumnoId, file.buffer);
	const name = `alumno-${alumnoId}-${Date.now()}.${file.mimetype === 'image/png' ? 'png' : 'jpg'}`;
	await fs.mkdir(path.join(UPLOADS_DIR, 'alumnos'), { recursive: true });
	await fs.writeFile(path.join(UPLOADS_DIR, 'alumnos', name), file.buffer);
	return `${LOCAL_PREFIX}alumnos/${name}`;
};

// Único origen remoto permitido para las fotos (Cloudinary). Cualquier otra URL se ignora: evita que
// el servidor haga peticiones a la red interna o a la metadata de la VM (SSRF; AUDITORIA.md, M1).
const REMOTE_PHOTO_ORIGIN = 'https://res.cloudinary.com';
const REMOTE_TIMEOUT_MS = 5000;
const MAX_REMOTE_BYTES = 10 * 1024 * 1024;

// Ruta en disco de una foto local, solo si queda DENTRO de UPLOADS_DIR (bloquea ../../etc/passwd).
// Acepta la URL absoluta que guarda savePhoto (PUBLIC_URL/uploads/...) y la relativa /uploads/...
export const localPhotoPath = url => {
	const relative = url.startsWith(LOCAL_PREFIX) ? url.slice(LOCAL_PREFIX.length)
		: url.startsWith('/uploads/') ? url.slice('/uploads/'.length)
		: null;
	if (relative === null) return null;
	const resolved = path.resolve(UPLOADS_DIR, relative);
	return resolved.startsWith(UPLOADS_DIR + path.sep) ? resolved : null;
};

export const isAllowedRemotePhoto = url => {
	try {
		const parsed = new URL(url);
		return parsed.origin === REMOTE_PHOTO_ORIGIN && !parsed.username && !parsed.password;
	} catch {
		return false;
	}
};

// Devuelve la imagen como Buffer (para el PDF) o null si no se puede obtener o no está permitida.
// En el log no va la URL completa (puede venir de la BD con cualquier contenido).
export const loadPhoto = async url => {
	if (!url || typeof url !== 'string') return null;
	try {
		const local = localPhotoPath(url);
		if (local) return await fs.readFile(local);
		if (url.startsWith(LOCAL_PREFIX) || url.startsWith('/uploads/')) {
			logger.warn('Foto ignorada: la ruta sale de la carpeta de fotos');
			return null;
		}
		if (!isAllowedRemotePhoto(url)) {
			logger.warn('Foto ignorada: solo se descargan fotos de res.cloudinary.com');
			return null;
		}
		// redirect: 'error': una redirección podría llevar a otro host.
		const response = await fetch(url, { signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS), redirect: 'error' });
		if (!response.ok) return null;
		if (Number(response.headers.get('content-length')) > MAX_REMOTE_BYTES) return null;
		const buffer = Buffer.from(await response.arrayBuffer());
		return buffer.length > MAX_REMOTE_BYTES ? null : buffer;
	} catch (error) {
		logger.warn('No se pudo cargar la foto', error.code ?? error.name);
		return null;
	}
};
