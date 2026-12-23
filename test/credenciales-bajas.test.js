import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd } from './bd-simulada.js';

// Decisión del 2026-12-21: a un alumno dado de baja no se le muestra, imprime ni regenera la
// credencial (409). Su QR sigue rechazado al escanear (sp_registrar_asistencia).
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');
afterEach(() => mock.restoreAll());

const alumno = activo => ({ id: 5, nombre: 'Elena Paz', grado: '2°B', foto_url: null, qr_token: 'qrElena', activo });
const peticion = async (method, url, activo) => {
	const bd = createBd(async sql => (/FROM alumnos WHERE id = \?/.test(sql) ? [[alumno(activo)], {}] : [[], {}]));
	mock.method(db, 'query', bd.query);
	return { res: await inject(app, { method, url, headers: auth('directora'), body: method === 'POST' ? {} : undefined }), bd };
};

describe('credenciales de alumnos dados de baja', () => {
	for (const [method, url] of [['GET', '/api/credenciales/5'], ['GET', '/api/credenciales/5/pdf'], ['POST', '/api/credenciales/5/regenerar']]) {
		test(`${method} ${url} -> 409`, async () => {
			const { res, bd } = await peticion(method, url, 0);
			assert.equal(res.status, 409);
			assert.match(res.json.message, /baja/);
			assert.ok(!bd.consultas.some(c => /sp_regenerar_qr/.test(c.sql)));
		});
	}

	test('el historial de credenciales sí se puede consultar', async () => {
		const { res } = await peticion('GET', '/api/credenciales/5/historial', 0);
		assert.equal(res.status, 200);
	});

	test('un alumno activo sigue igual', async () => {
		const { res } = await peticion('GET', '/api/credenciales/5', 1);
		assert.equal(res.status, 200);
		assert.equal(res.json.data.token, 'qrElena');
	});
});
