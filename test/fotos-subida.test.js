import './setup.js';
import { after, afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// M2, M3 y B18: la foto se recodifica con sharp a JPG de máximo 600x750 sin EXIF/GPS, con nombre
// aleatorio; lo que sharp no puede leer se rechaza con 400; la foto anterior se borra.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-subida-'));
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PUBLIC_URL = 'https://escuela.test';
const CARPETA = path.join(process.env.UPLOADS_DIR, 'alumnos');

const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { processPhoto, deletePhoto, PHOTO_MAX_WIDTH, PHOTO_MAX_HEIGHT } = await import('../src/modules/alumnos/fotos.service.js');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
afterEach(() => mock.restoreAll());

// Foto "de celular": JPG grande con EXIF de GPS y orientación.
const fotoConGps = () => sharp({ create: { width: 3000, height: 4000, channels: 3, background: '#3a7' } })
	.withExif({ IFD0: { Make: 'Telefono', Model: 'Modelo X' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '19/1 25/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '99/1 8/1 0/1' } })
	.jpeg().toBuffer();
const png = (w = 800, h = 400) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 0.5 } } }).png().toBuffer();

describe('processPhoto', () => {
	test('JPG de 3000x4000 con GPS -> JPG dentro de 600x750, sin EXIF y mucho más ligero', async () => {
		const original = await fotoConGps();
		assert.ok((await sharp(original).metadata()).exif, 'la foto de prueba debe traer EXIF');
		const salida = await processPhoto(original);
		const meta = await sharp(salida).metadata();
		assert.equal(meta.format, 'jpeg');
		assert.ok(meta.width <= PHOTO_MAX_WIDTH && meta.height <= PHOTO_MAX_HEIGHT, `${meta.width}x${meta.height}`);
		assert.equal(meta.exif, undefined, 'quedó EXIF');
		assert.equal(meta.icc, undefined);
		assert.ok(!salida.includes(Buffer.from('Modelo X')));
		assert.ok(salida.length < original.length);
	});

	test('PNG con transparencia -> JPG (fondo blanco); no se agranda una imagen pequeña', async () => {
		const salida = await processPhoto(await png(300, 200));
		const meta = await sharp(salida).metadata();
		assert.equal(meta.format, 'jpeg');
		assert.deepEqual([meta.width, meta.height], [300, 200]);
	});

	for (const [nombre, contenido] of Object.entries({
		'HTML disfrazado': Buffer.from('<html><script>alert(1)</script></html>'),
		texto: Buffer.from('esto no es una imagen'),
		vacío: Buffer.alloc(0),
		'JPG truncado': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
		SVG: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'),
	})) {
		test(`rechaza ${nombre} con 400`, async () => {
			await assert.rejects(processPhoto(contenido), error => error.statusCode === 400);
		});
	}

	test('rechaza otros formatos de imagen reales (GIF, WebP) con 400', async () => {
		for (const formato of ['gif', 'webp']) {
			const imagen = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).toFormat(formato).toBuffer();
			await assert.rejects(processPhoto(imagen), error => error.statusCode === 400, formato);
		}
	});
});

// multipart/form-data a mano (inject no usa un cliente HTTP).
const multipart = (contenido, tipo = 'image/jpeg', nombre = 'foto.jpg') => {
	const boundary = '----aqrprueba';
	const rawBody = Buffer.concat([
		Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="foto"; filename="${nombre}"\r\nContent-Type: ${tipo}\r\n\r\n`),
		contenido,
		Buffer.from(`\r\n--${boundary}--\r\n`),
	]);
	return { rawBody, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(rawBody.length) } };
};

describe('POST /api/alumnos/:id/foto', () => {
	let fotoActual = null;
	const bdAlumno = () => createBd(async (sql, params) => {
		if (sql.startsWith('CALL sp_obtener_alumno')) {
			return params[0] === '7' ? [[[{ id: 7, nombre: 'Alumno de Prueba', foto_url: fotoActual }], [], {}]] : [[[], [], {}]];
		}
		if (sql.startsWith('UPDATE alumnos SET foto_url')) { fotoActual = params[0]; return [{ affectedRows: 1 }]; }
		throw new Error(`inesperada: ${sql}`);
	});
	const subir = (id, contenido, tipo, nombre) => {
		const { rawBody, headers } = multipart(contenido, tipo, nombre);
		return inject(app, { method: 'POST', url: `/api/alumnos/${id}/foto`, rawBody, headers: { ...headers, ...auth('directora') }, remoteAddress: nuevaIp() });
	};
	const archivos = () => (fs.existsSync(CARPETA) ? fs.readdirSync(CARPETA) : []);

	test('guarda un JPG recodificado con nombre aleatorio (UUID) y sin GPS', async () => {
		const bd = bdAlumno();
		mock.method(db, 'query', bd.query);
		const res = await subir(7, await fotoConGps());
		assert.equal(res.status, 200, res.text);
		const [nombre] = archivos();
		assert.match(nombre, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/);
		assert.equal(fotoActual, `https://escuela.test/uploads/alumnos/${nombre}`);
		const meta = await sharp(path.join(CARPETA, nombre)).metadata();
		assert.equal(meta.format, 'jpeg');
		assert.equal(meta.exif, undefined);
	});

	test('al subir otra, la anterior se borra del disco (B18)', async () => {
		const bd = bdAlumno();
		mock.method(db, 'query', bd.query);
		const [anterior] = archivos();
		assert.ok(anterior);
		const res = await subir(7, await png(), 'image/png', 'foto.png');
		assert.equal(res.status, 200, res.text);
		const ahora = archivos();
		assert.equal(ahora.length, 1);
		assert.notEqual(ahora[0], anterior);
		assert.match(ahora[0], /\.jpg$/, 'un PNG también se guarda como JPG');
	});

	test('HTML con Content-Type image/png -> 400, sin guardar nada ni tocar la BD', async () => {
		const bd = bdAlumno();
		mock.method(db, 'query', bd.query);
		const antes = archivos();
		const res = await subir(7, Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', 'x.png');
		assert.equal(res.status, 400);
		assert.match(res.json.message, /no es una imagen/);
		assert.deepEqual(archivos(), antes);
		assert.equal(bd.consultas.length, 0);
	});

	test('el contenido se revisa antes que el alumno: archivo falso a un alumno inexistente -> 400', async () => {
		mock.method(db, 'query', bdAlumno().query);
		assert.equal((await subir(999, Buffer.from('no imagen'), 'image/jpeg')).status, 400);
		assert.equal((await subir(999, await png(), 'image/png', 'a.png')).status, 404);
	});

	test('si la BD falla al guardar, se borra la foto nueva y se conserva la anterior', async () => {
		const antes = archivos();
		const bd = createBd(async sql => {
			if (sql.startsWith('CALL sp_obtener_alumno')) return [[[{ id: 7, foto_url: fotoActual }], [], {}]];
			throw new Error('BD caída');
		});
		mock.method(db, 'query', bd.query);
		mock.method(console, 'error', () => {});
		const res = await subir(7, await png(), 'image/png', 'a.png');
		assert.equal(res.status, 500);
		assert.deepEqual(archivos(), antes);
	});
});

describe('deletePhoto', () => {
	test('nunca borra fuera de UPLOADS_DIR', async () => {
		const fuera = path.join(TMP, 'no-borrar.txt');
		fs.writeFileSync(fuera, 'x');
		assert.equal(await deletePhoto('https://escuela.test/uploads/../no-borrar.txt'), false);
		assert.equal(await deletePhoto('/uploads/../no-borrar.txt'), false);
		assert.ok(fs.existsSync(fuera));
	});

	test('si el archivo ya no existe, no lanza y cuenta como borrada (la limpieza de datos no la reporta)', async () => {
		assert.equal(await deletePhoto('/uploads/alumnos/no-existe.jpg'), true);
	});
});

// 2026-12-31: las fotos se guardan en uploads/ del servidor (en México y dentro del respaldo diario). Cloudinary
// queda desactivado aunque el .env tenga sus credenciales; solo se usa con FOTOS_CLOUDINARY=true explícito.
describe('Cloudinary opcional y desactivado por defecto', () => {
	const credenciales = { cloudName: 'c', apiKey: 'k', apiSecret: 's' };
	test('con credenciales pero sin FOTOS_CLOUDINARY=true: fotos locales', async () => {
		const { cloudinaryActivo } = await import('../src/modules/alumnos/fotos.service.js');
		assert.equal(cloudinaryActivo({ ...credenciales, enabled: false }), false);
		assert.equal(cloudinaryActivo({ ...credenciales }), false);
	});
	test('solo con FOTOS_CLOUDINARY=true y las tres credenciales', async () => {
		const { cloudinaryActivo } = await import('../src/modules/alumnos/fotos.service.js');
		assert.equal(cloudinaryActivo({ ...credenciales, enabled: true }), true);
		assert.equal(cloudinaryActivo({ cloudName: 'c', apiKey: 'k', enabled: true }), false);
	});
});

// Revisión 2026-12-31: con la subida a Cloudinary desactivada, las fotos que ya estén ahí se siguen pudiendo borrar si
// hay credenciales; si no, deletePhoto devuelve false (y lo registra) y la limpieza guarda con qué encontrarlas.
describe('fotos que ya están en Cloudinary', () => {
	test('referenciaFoto: public_id de Cloudinary o nombre del archivo local (sin datos personales)', async () => {
		const { referenciaFoto } = await import('../src/modules/alumnos/fotos.service.js');
		assert.equal(referenciaFoto('https://res.cloudinary.com/c/image/upload/v12/tbc_aqr/alumnos/abc.jpg'), 'cloudinary:tbc_aqr/alumnos/abc');
		assert.equal(referenciaFoto('http://localhost:3000/uploads/alumnos/uuid-1.jpg'), 'uploads/alumnos/uuid-1.jpg');
		assert.equal(referenciaFoto('https://otro.sitio/x.jpg'), 'desconocida');
	});
	test('sin credenciales, una foto de Cloudinary no se borra y deletePhoto devuelve false', async () => {
		assert.equal(await deletePhoto('https://res.cloudinary.com/c/image/upload/v12/tbc_aqr/alumnos/abc.jpg'), false);
	});
});
