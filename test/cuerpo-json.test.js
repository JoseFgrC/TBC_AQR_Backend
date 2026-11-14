import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { inject } from './inject.js';
import { nuevaIp } from './bd-simulada.js';

// B6 (y A4): express.json con limit '100kb' e inflate: false.
const { default: app } = await import('../src/app.js');
const post = (rawBody, headers = {}) => inject(app, {
	method: 'POST', url: '/api/auth/login', remoteAddress: nuevaIp(),
	rawBody, headers: { 'content-type': 'application/json', 'content-length': String(rawBody.length), ...headers },
});

describe('express.json', () => {
	test('más de 100 KB -> 413', async () => {
		const res = await post(Buffer.from(JSON.stringify({ email: 'a@b.test', password: 'x'.repeat(110 * 1024) })));
		assert.equal(res.status, 413);
		assert.equal(res.json.success, false);
	});

	test('cuerpo comprimido con gzip -> 415 (no se descomprime)', async () => {
		const res = await post(zlib.gzipSync(JSON.stringify({ email: 'a@b.test', password: 'x' })), { 'content-encoding': 'gzip' });
		assert.equal(res.status, 415);
	});

	test('gzip con basura al final (GHSA-27r3-jxmh-p828) -> 415 sin procesarlo', async () => {
		const malicioso = Buffer.concat([zlib.gzipSync('{"email":"a@b.test"}'), Buffer.alloc(1024, 0xaa)]);
		assert.equal((await post(malicioso, { 'content-encoding': 'gzip' })).status, 415);
	});

	test('JSON inválido -> 400 con mensaje en español', async () => {
		const res = await post(Buffer.from('{"email":'));
		assert.equal(res.status, 400);
		assert.equal(res.json.message, 'El cuerpo no es JSON válido');
	});

	test('un cuerpo normal llega a la validación (400 de validación, no 413/415)', async () => {
		const res = await post(Buffer.from(JSON.stringify({ email: 'no-es-correo' })));
		assert.equal(res.status, 400);
		assert.equal(res.json.message, 'Errores de validación');
	});
});
