import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { v2 as cloudinary } from 'cloudinary';
import sharp from 'sharp';
import { env } from '../../config/env.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { logger } from '../../utils/logger.js';

// UPLOADS_DIR en el entorno solo lo usan las pruebas (carpeta temporal); en producción es ./uploads.
export const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || 'uploads');
const LOCAL_PREFIX = `${env.publicUrl}/uploads/`;
const CLOUDINARY_FOLDER = 'tbc_aqr/alumnos';
// Cloudinary solo con FOTOS_CLOUDINARY=true y las tres credenciales; si no, ./uploads (lo que usa producción).
const tieneCredenciales = config => Boolean(config.cloudName && config.apiKey && config.apiSecret);
export const cloudinaryActivo = config => Boolean(config.enabled) && tieneCredenciales(config);
export const FOTOS_EN_CLOUDINARY = cloudinaryActivo(env.cloudinary);
// Con credenciales se pueden BORRAR fotos que ya estén en Cloudinary aunque la subida esté desactivada.
const conCredencialesCloudinary = tieneCredenciales(env.cloudinary);
if (conCredencialesCloudinary && !FOTOS_EN_CLOUDINARY) {
	logger.info('Cloudinary desactivado (FOTOS_CLOUDINARY no es true): las fotos nuevas se guardan en ./uploads');
}
// Carpeta donde savePhoto deja las fotos locales (la limpieza de datos revisa que exista antes de borrar).
export const CARPETA_FOTOS = path.join(UPLOADS_DIR, 'alumnos');
if (conCredencialesCloudinary) {
	cloudinary.config({ cloud_name: env.cloudinary.cloudName, api_key: env.cloudinary.apiKey, api_secret: env.cloudinary.apiSecret });
}

// Toda foto se recodifica a JPG de máximo 600x750 (AUDITORIA.md, M2 y M3):
// - valida que de verdad sea una imagen JPG o PNG (no basta el Content-Type que manda el cliente);
// - quita el EXIF (ubicación GPS del celular, modelo, fecha): sharp no copia metadatos al recodificar,
//   y .rotate() aplica antes la orientación del EXIF para que la foto no quede de lado;
// - reduce el peso (una foto de celular de 3-5 MB queda en decenas de KB).
export const PHOTO_MAX_WIDTH = 600;
export const PHOTO_MAX_HEIGHT = 750;
const ALLOWED_FORMATS = new Set(['jpeg', 'png']);
// Tope de píxeles al decodificar (≈ 50 MP): frena "bombas" de imagen pequeñas en bytes pero enormes.
const MAX_INPUT_PIXELS = 50_000_000;
const INVALID_IMAGE = 'El archivo no es una imagen JPG o PNG válida';

export const processPhoto = async buffer => {
	let format;
	try {
		({ format } = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata());
	} catch {
		throw new AppError(INVALID_IMAGE, 400);
	}
	if (!ALLOWED_FORMATS.has(format)) throw new AppError(INVALID_IMAGE, 400);
	try {
		return await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
			.rotate()
			.resize(PHOTO_MAX_WIDTH, PHOTO_MAX_HEIGHT, { fit: 'inside', withoutEnlargement: true })
			.flatten({ background: '#ffffff' })
			.jpeg({ quality: 82, mozjpeg: true })
			.toBuffer();
	} catch {
		throw new AppError(INVALID_IMAGE, 400);
	}
};

// public_id aleatorio: las URLs de Cloudinary ya no se pueden enumerar (alumno-1, alumno-2...).
const uploadToCloudinary = buffer => new Promise((resolve, reject) => {
	cloudinary.uploader.upload_stream({
		folder: CLOUDINARY_FOLDER,
		public_id: crypto.randomUUID(),
		overwrite: false,
		format: 'jpg',
	}, (error, result) => (error ? reject(error) : resolve(result.secure_url))).end(buffer);
});

// Guarda una foto YA recodificada (processPhoto) y devuelve su URL pública. Sin Cloudinary, en
// ./uploads/alumnos con un nombre aleatorio que no revela el alumno ni la fecha.
export const savePhoto = async jpeg => {
	if (FOTOS_EN_CLOUDINARY) return uploadToCloudinary(jpeg);
	const name = `${crypto.randomUUID()}.jpg`;
	await fs.mkdir(CARPETA_FOTOS, { recursive: true });
	await fs.writeFile(path.join(CARPETA_FOTOS, name), jpeg, { flag: 'wx' });
	return `${LOCAL_PREFIX}alumnos/${name}`;
};

// public_id de una URL de nuestra carpeta en Cloudinary, o null.
// https://res.cloudinary.com/<cloud>/image/upload/v123/tbc_aqr/alumnos/<id>.jpg -> tbc_aqr/alumnos/<id>
const cloudinaryPublicId = url => {
	const match = /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:v\d+\/)?(tbc_aqr\/alumnos\/[^/.]+)\.[a-z]+$/i.exec(url);
	return match?.[1] ?? null;
};

// Con qué encontrar una foto a mano si no se pudo borrar (su URL ya no está en la BD): el public_id de
// Cloudinary o la ruta en uploads/. Son nombres aleatorios, no datos personales (van al log de la limpieza).
export const referenciaFoto = url => {
	const publicId = cloudinaryPublicId(String(url));
	if (publicId) return `cloudinary:${publicId}`;
	const local = /\/uploads\/(alumnos\/[A-Za-z0-9._-]+)$/.exec(String(url));
	return local ? `uploads/${local[1]}` : 'desconocida';
};

// Borra la foto anterior de un alumno (AUDITORIA.md, B18). Nunca lanza: si no se puede, queda
// huérfana y se registra. Solo borra dentro de UPLOADS_DIR o de nuestra carpeta de Cloudinary.
// Devuelve true si la foto ya no existe (la borró o ya no estaba) y false si no se pudo o no es nuestra.
export const deletePhoto = async url => {
	if (!url || typeof url !== 'string') return false;
	try {
		const local = localPhotoPath(url);
		if (local) {
			await fs.unlink(local);
			return true;
		}
		const publicId = cloudinaryPublicId(url);
		if (publicId) {
			if (!conCredencialesCloudinary) {
				logger.warn('Foto en Cloudinary sin credenciales para borrarla', publicId);
				return false;
			}
			// destroy no lanza si no la encuentra: { result: 'not found' } también es "ya no existe".
			const { result } = await cloudinary.uploader.destroy(publicId);
			if (result === 'ok' || result === 'not found') return true;
			logger.warn('Cloudinary no borró la foto', `${publicId}: ${result}`);
			return false;
		}
		return false;
	} catch (error) {
		if (error.code === 'ENOENT') return true;
		logger.warn('No se pudo borrar la foto anterior', error.code ?? error.name);
		return false;
	}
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
