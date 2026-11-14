import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import app from '../src/app.js';
import { limitByEmail } from '../src/middlewares/rateLimiter.middlewares.js';
import RecuperacionService, { REQUEST_MESSAGE } from '../src/modules/auth/recuperacion.service.js';
import { AppError } from '../src/middlewares/error.middlewares.js';
import { inject } from './inject.js';

// Rutas reales (validación, rate limit, formato de respuesta) con el servicio simulado: sin BD ni Telegram.
// Cada prueba usa su propia IP de origen para no compartir contadores.
const post = (url, body, remoteAddress) => inject(app, { method: 'POST', url, body, remoteAddress });

describe('POST /api/auth/recuperar/solicitar', () => {
	test('responde exactamente lo mismo exista o no la cuenta', async t => {
		const pedidos = [];
		t.mock.method(RecuperacionService, 'request', async email => { pedidos.push(email); });
		const responses = [];
		for (const [i, email] of ['directora@escuela.test', 'nadie@escuela.test', 'entrada@escuela.test'].entries()) {
			const res = await post('/api/auth/recuperar/solicitar', { email }, `10.1.0.${i + 1}`);
			responses.push({ status: res.status, body: res.text });
		}
		assert.deepEqual(responses.map(r => r.status), [200, 200, 200]);
		assert.equal(new Set(responses.map(r => r.body)).size, 1);
		assert.deepEqual(JSON.parse(responses[0].body), { success: true, message: REQUEST_MESSAGE, data: null });
		assert.equal(pedidos.length, 3);
	});

	test('si el servicio falla, la respuesta es la misma', async t => {
		t.mock.method(RecuperacionService, 'request', async () => { throw new Error('BD caída'); });
		t.mock.method(console, 'error', () => {});
		const res = await post('/api/auth/recuperar/solicitar', { email: 'falla@escuela.test' }, '10.2.0.1');
		assert.equal(res.status, 200);
		assert.equal(res.json.message, REQUEST_MESSAGE);
	});

	test('correo mal escrito: 400 de validación', async t => {
		t.mock.method(RecuperacionService, 'request', async () => {});
		const res = await post('/api/auth/recuperar/solicitar', { email: 'no-es-correo' }, '10.3.0.1');
		assert.equal(res.status, 400);
	});

	test('límite por correo: 3 cada 15 min aunque cambie la IP (y sin importar mayúsculas)', async t => {
		t.mock.method(RecuperacionService, 'request', async () => {});
		const emails = ['limite@escuela.test', 'LIMITE@escuela.test', 'Limite@Escuela.test', 'limite@escuela.test'];
		const statuses = [];
		for (const [i, email] of emails.entries()) statuses.push((await post('/api/auth/recuperar/solicitar', { email }, `10.4.0.${i + 1}`)).status);
		assert.deepEqual(statuses, [200, 200, 200, 429]);
	});

	// El límite de 15 min (3) salta antes; el diario se prueba con el limitador solo.
	test('tope diario por correo: 10 aunque cambie la IP', async () => {
		const mini = express();
		mini.use(express.json(), limitByEmail(10, 24 * 60 * 60 * 1000), (_req, res) => res.json({ ok: true }));
		const statuses = [];
		for (let i = 0; i < 11; i++) statuses.push((await inject(mini, { method: 'POST', url: '/', body: { email: 'diario@escuela.test' }, remoteAddress: `10.11.0.${i + 1}` })).status);
		assert.deepEqual(statuses, [...Array(10).fill(200), 429]);
	});

	test('límite por IP: 5 cada 15 min aunque cambie el correo', async t => {
		t.mock.method(RecuperacionService, 'request', async () => {});
		const statuses = [];
		for (let i = 0; i < 6; i++) statuses.push((await post('/api/auth/recuperar/solicitar', { email: `ip${i}@escuela.test` }, '10.5.0.1')).status);
		assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
	});
});

describe('POST /api/auth/recuperar/confirmar', () => {
	const body = { email: 'directora@escuela.test', codigo: '123456', password: 'NuevaClave123' };

	test('código correcto: 200', async t => {
		const calls = [];
		t.mock.method(RecuperacionService, 'confirm', async input => { calls.push(input); });
		const res = await post('/api/auth/recuperar/confirmar', body, '10.6.0.1');
		assert.equal(res.status, 200);
		assert.deepEqual(calls, [body]);
	});

	test('código inválido: 400 con el mensaje genérico', async t => {
		t.mock.method(RecuperacionService, 'confirm', async () => { throw new AppError('El código no es válido o ya venció. Pide uno nuevo.', 400); });
		const res = await post('/api/auth/recuperar/confirmar', body, '10.7.0.1');
		assert.equal(res.status, 400);
		assert.equal(res.json.message, 'El código no es válido o ya venció. Pide uno nuevo.');
	});

	test('valida código de 6 dígitos y contraseña de 8 a 100 sin llamar al servicio', async t => {
		const confirm = t.mock.method(RecuperacionService, 'confirm', async () => {});
		const res = await post('/api/auth/recuperar/confirmar', { email: body.email, codigo: '12a', password: 'corta' }, '10.8.0.1');
		assert.equal(res.status, 400);
		assert.deepEqual(res.json.details.map(d => d.field).sort(), ['codigo', 'password']);
		assert.equal(confirm.mock.callCount(), 0);
	});

	test('límite por correo: 10 cada 15 min', async t => {
		t.mock.method(RecuperacionService, 'confirm', async () => { throw new AppError('El código no es válido o ya venció. Pide uno nuevo.', 400); });
		const statuses = [];
		for (let i = 0; i < 11; i++) statuses.push((await post('/api/auth/recuperar/confirmar', { ...body, email: 'muchos@escuela.test' }, `10.9.0.${i + 1}`)).status);
		assert.deepEqual(statuses, [...Array(10).fill(400), 429]);
	});
});

describe('Telegram de la cuenta', () => {
	for (const [method, url] of [['GET', '/api/auth/telegram'], ['POST', '/api/auth/telegram/enlace'], ['DELETE', '/api/auth/telegram']]) {
		test(`${method} ${url} pide sesión`, async () => {
			const res = await inject(app, { method, url, remoteAddress: '10.10.0.1' });
			assert.equal(res.status, 401);
		});
	}
});
