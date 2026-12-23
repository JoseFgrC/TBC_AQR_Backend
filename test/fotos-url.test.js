import './setup.js';
import { after, afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// M1: foto_url ya no se acepta en el cuerpo y loadPhoto no sale de UPLOADS_DIR ni descarga de
// cualquier host (path traversal y SSRF).
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-uploads-'));
process.env.UPLOADS_DIR = path.join(TMP, 'uploads');
process.env.PUBLIC_URL = 'https://escuela.test';
fs.mkdirSync(path.join(process.env.UPLOADS_DIR, 'alumnos'), { recursive: true });
fs.writeFileSync(path.join(process.env.UPLOADS_DIR, 'alumnos', 'foto.jpg'), 'FOTO');
fs.writeFileSync(path.join(TMP, 'secreto.txt'), 'NO DEBE LEERSE');

const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { loadPhoto, localPhotoPath, UPLOADS_DIR } = await import('../src/modules/alumnos/fotos.service.js');
const { createAlumnoSchema, updateAlumnoSchema } = await import('../src/modules/alumnos/alumnos.schema.js');
const { logger } = await import('../src/utils/logger.js');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));
afterEach(() => mock.restoreAll());

const FILA_ALUMNO = { id: 7, nombre: 'Alumno de Prueba', id_grupo: 3, grado: '1°A', foto_url: null, activo: 1, qr_token: 't' };
const responderAlumnos = async sql => {
	if (sql.startsWith('CALL sp_crear_alumno')) return [[[{ id_alumno: 7 }], {}]];
	if (sql.startsWith('CALL sp_obtener_alumno')) return [[[FILA_ALUMNO], [], {}]];
	return [[[], {}]];
};

describe('foto_url fuera de los esquemas de alumno', () => {
	test('los esquemas ya no declaran foto_url', () => {
		const largo = 'x'.repeat(5000);
		// Antes rechazaba más de 500 caracteres; ahora ni siquiera lo revisa porque no es un campo.
		assert.equal(createAlumnoSchema({ nombre: 'A', id_grupo: 1, foto_url: largo }).ok, true);
		assert.equal(updateAlumnoSchema({ foto_url: largo }).ok, true);
	});

	test('POST /api/alumnos con foto_url: se crea con foto NULL', async () => {
		const bd = createBd(responderAlumnos);
		mock.method(db, 'query', bd.query);
		// sp_crear_alumno va en una transacción con su propia conexión.
		mock.method(db, 'getConnection', async () => ({
			query: bd.query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
		}));
		const res = await inject(app, {
			method: 'POST', url: '/api/alumnos', headers: auth('directora'), remoteAddress: nuevaIp(),
			body: { nombre: 'Alumno de Prueba', id_grupo: 3, foto_url: 'https://escuela.test/uploads/../../../../etc/passwd' },
		});
		assert.equal(res.status, 201, res.text);
		const crear = bd.consultas.find(c => c.sql.startsWith('CALL sp_crear_alumno'));
		assert.equal(crear.params[2], null);
	});

	test('PUT /api/alumnos/:id con foto_url: el SP recibe NULL (conserva la foto actual)', async () => {
		const bd = createBd(responderAlumnos);
		mock.method(db, 'query', bd.query);
		const res = await inject(app, {
			method: 'PUT', url: '/api/alumnos/7', headers: auth('directora'), remoteAddress: nuevaIp(),
			body: { nombre: 'Otro nombre', foto_url: 'http://169.254.169.254/opc/v1/instance/' },
		});
		assert.equal(res.status, 200, res.text);
		const actualizar = bd.consultas.find(c => c.sql.startsWith('CALL sp_actualizar_alumno'));
		assert.deepEqual(actualizar.params, ['7', 'Otro nombre', 3, null]);
		assert.ok(!bd.consultas.some(c => c.params.includes('http://169.254.169.254/opc/v1/instance/')));
	});
});

describe('loadPhoto', () => {
	const silenciar = () => mock.method(logger, 'warn', () => {});

	test('lee una foto dentro de UPLOADS_DIR (URL absoluta y relativa)', async () => {
		assert.equal(String(await loadPhoto('https://escuela.test/uploads/alumnos/foto.jpg')), 'FOTO');
		assert.equal(String(await loadPhoto('/uploads/alumnos/foto.jpg')), 'FOTO');
	});

	for (const url of [
		'https://escuela.test/uploads/../secreto.txt',
		'https://escuela.test/uploads/alumnos/../../secreto.txt',
		'https://escuela.test/uploads/../../../../etc/passwd',
		'/uploads/../secreto.txt',
		'/uploads/../../../../../etc/passwd',
		'https://escuela.test/uploads/',
		'https://escuela.test/uploads/.',
	]) {
		test(`path traversal bloqueado: ${url}`, async () => {
			silenciar();
			const fetchMock = mock.method(globalThis, 'fetch', async () => { throw new Error('no debe llamarse'); });
			assert.equal(await loadPhoto(url), null);
			assert.equal(fetchMock.mock.callCount(), 0);
		});
	}

	test('localPhotoPath solo devuelve rutas dentro de UPLOADS_DIR', () => {
		assert.equal(localPhotoPath('/uploads/alumnos/foto.jpg'), path.join(UPLOADS_DIR, 'alumnos', 'foto.jpg'));
		assert.equal(localPhotoPath('/uploads/../secreto.txt'), null);
		assert.equal(localPhotoPath('/etc/passwd'), null);
	});

	for (const url of [
		'http://169.254.169.254/opc/v1/instance/',
		'http://127.0.0.1:3306/',
		'http://localhost:3000/api/health',
		'http://res.cloudinary.com/demo/image/upload/a.jpg',
		'https://res.cloudinary.com.atacante.test/a.jpg',
		'https://atacante.test/res.cloudinary.com/a.jpg',
		'https://usuario:clave@res.cloudinary.com/a.jpg',
		'file:///etc/passwd',
		'/etc/passwd',
		'no es una url',
	]) {
		test(`SSRF bloqueado, sin fetch: ${url}`, async () => {
			silenciar();
			const fetchMock = mock.method(globalThis, 'fetch', async () => { throw new Error('no debe llamarse'); });
			assert.equal(await loadPhoto(url), null);
			assert.equal(fetchMock.mock.callCount(), 0);
		});
	}

	test('https://res.cloudinary.com sí se descarga, con timeout y sin seguir redirecciones', async () => {
		const fetchMock = mock.method(globalThis, 'fetch', async () => new Response(Buffer.from('JPG')));
		const foto = await loadPhoto('https://res.cloudinary.com/demo/image/upload/tbc_aqr/alumnos/a.jpg');
		assert.equal(String(foto), 'JPG');
		const [, opciones] = fetchMock.mock.calls[0].arguments;
		assert.equal(opciones.redirect, 'error');
		assert.ok(opciones.signal instanceof AbortSignal);
	});

	test('si Cloudinary falla o tarda, devuelve null', async () => {
		silenciar();
		mock.method(globalThis, 'fetch', async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); });
		assert.equal(await loadPhoto('https://res.cloudinary.com/demo/a.jpg'), null);
	});
});
