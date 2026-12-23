import './setup.js';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { createRecuperacionService, INVALID_CODE_MESSAGE } from '../src/modules/auth/recuperacion.service.js';
import { hashCode } from '../src/modules/auth/recuperacion.logic.js';
import { createCorreo } from '../src/modules/notificaciones/correo.service.js';
import { createClock, createFakeCorreo, createFakeRepo, createFakeTelegram, lastMailCode } from './fakes.js';
import { inject } from './inject.js';
import { nuevaIp } from './bd-simulada.js';

// Recuperar la contraseña con un código de 6 dígitos al correo (2026-12-21). Pruebas con correo
// falso y con el jsonTransport de nodemailer: nunca se manda un correo real.
let clock, repo, telegram, correo, service;
const hash = async password => `hash(${password})`;

beforeEach(() => {
	clock = createClock();
	repo = createFakeRepo(clock);
	telegram = createFakeTelegram();
	correo = createFakeCorreo();
	service = createRecuperacionService({ repo, telegram, correo, hash });
});
afterEach(() => mock.restoreAll());

describe('pedir el código por correo', () => {
	test('llega un código de 6 dígitos al correo de la cuenta; se guarda solo el hash', async () => {
		await service.request('directora@escuela.test', 'correo');
		assert.equal(correo.sent.length, 1);
		assert.equal(telegram.sent.length, 0);
		const [mensaje] = correo.sent;
		assert.equal(mensaje.to, 'directora@escuela.test');
		const code = lastMailCode(correo);
		assert.match(code, /^\d{6}$/);
		assert.match(mensaje.html, new RegExp(code));
		assert.doesNotMatch(mensaje.text + mensaje.html, /https?:\/\//, 'sin enlaces que cambien la contraseña');
		assert.equal(repo.codigos.get('1:recuperar_password').codigo_hash, hashCode(code));
	});

	test('también para una cuenta de escáner', async () => {
		await service.request('entrada@escuela.test', 'correo');
		assert.equal(correo.sent[0].to, 'entrada@escuela.test');
	});

	for (const [caso, email] of [['correo inexistente', 'nadie@escuela.test'], ['cuenta desactivada', 'inactiva@escuela.test']]) {
		test(`${caso}: no se envía nada`, async () => {
			await service.request(email, 'correo');
			assert.equal(correo.sent.length, 0);
			assert.equal(repo.codigos.size, 0);
		});
	}

	test('sin SMTP configurado no se genera código', async () => {
		correo.enabled = false;
		await service.request('directora@escuela.test', 'correo');
		assert.equal(repo.codigos.size, 0);
	});

	test('con el código del correo se cambia la contraseña, se avisa por correo y por Telegram', async () => {
		await service.request('entrada@escuela.test', 'correo');
		const code = lastMailCode(correo);
		await service.confirm({ email: 'entrada@escuela.test', codigo: code, password: 'Nueva-clave-larga-2026' });
		assert.equal(repo.cuentas[2].password_hash, 'hash(Nueva-clave-larga-2026)');
		assert.match(correo.sent.at(-1).subject, /contraseña/i);
		assert.match(correo.sent.at(-1).text, /cambió/);
		assert.equal(telegram.sent.at(-1).chatId, '900333');
		await assert.rejects(service.confirm({ email: 'entrada@escuela.test', codigo: code, password: 'Otra-clave-larga-2026' }), { message: INVALID_CODE_MESSAGE });
	});

	test('vence a los 10 minutos', async () => {
		await service.request('directora@escuela.test', 'correo');
		const code = lastMailCode(correo);
		clock.advance(11);
		await assert.rejects(service.confirm({ email: 'directora@escuela.test', codigo: code, password: 'Nueva-clave-larga-2026' }), { message: INVALID_CODE_MESSAGE });
	});
});

describe('correo.service con nodemailer (jsonTransport)', () => {
	test('arma el mensaje con texto, HTML y el nombre de la escuela', async () => {
		const enviados = [];
		const transport = nodemailer.createTransport({ jsonTransport: true });
		const sendMail = transport.sendMail.bind(transport);
		transport.sendMail = async mensaje => { const info = await sendMail(mensaje); enviados.push(JSON.parse(info.message)); return info; };
		const servicio = createCorreo({ transport, from: 'Escuela <no-responder@escuela.test>', escuela: 'Telebachillerato Comunitario No. 1 Las Guásimas' });
		assert.equal(servicio.enabled, true);
		assert.equal(await servicio.send({ to: 'd@escuela.test', subject: 'Prueba', text: 'Hola 123456', html: '<p>Hola 123456</p>' }), true);
		assert.equal(enviados[0].to[0].address, 'd@escuela.test');
		assert.match(enviados[0].text, /Telebachillerato Comunitario No\. 1 Las Guásimas/);
		assert.match(enviados[0].html, /Telebachillerato Comunitario No\. 1 Las Guásimas/);
	});

	test('sin SMTP_HOST o SMTP_FROM queda apagado y no intenta enviar', async () => {
		const servicio = createCorreo({ smtp: { host: '', from: '' } });
		assert.equal(servicio.enabled, false);
		assert.equal(await servicio.send({ to: 'd@escuela.test', subject: 'x', text: 'x', html: 'x' }), false);
	});

	test('solo a una dirección: "a@b.c,otro@x.y" no se envía (security-audit 2026-12-21)', async () => {
		mock.method(console, 'warn', () => {});
		const enviados = [];
		const servicio = createCorreo({ transport: { sendMail: async m => { enviados.push(m); } }, from: 'x@escuela.test' });
		for (const to of ['a@escuela.test,otro@malo.test', 'a@escuela.test; otro@malo.test', 'Nombre <a@escuela.test>']) {
			assert.equal(await servicio.send({ to, subject: 'x', text: 'x', html: 'x' }), false);
		}
		assert.equal(await servicio.send({ to: 'a@escuela.test', subject: 'x', text: 'x', html: 'x' }), true);
		assert.equal(enviados.length, 1);
	});

	test('si el SMTP falla, devuelve false y no lanza', async () => {
		mock.method(console, 'warn', () => {});
		const servicio = createCorreo({ transport: { sendMail: async () => { throw new Error('ECONNREFUSED'); } }, from: 'x@escuela.test' });
		assert.equal(await servicio.send({ to: 'd@escuela.test', subject: 'x', text: 'x', html: 'x' }), false);
	});
});

describe('rutas', async () => {
	const { default: app } = await import('../src/app.js');
	const { default: RecuperacionService } = await import('../src/modules/auth/recuperacion.service.js');

	test('GET /auth/recuperar/opciones dice si el correo está disponible (sin SMTP: no)', async () => {
		const res = await inject(app, { url: '/api/auth/recuperar/opciones', remoteAddress: nuevaIp('10.90') });
		assert.equal(res.status, 200);
		assert.deepEqual(Object.keys(res.json.data).sort(), ['correo', 'telegram']);
		assert.equal(res.json.data.correo, false);
	});

	test('POST /auth/recuperar/solicitar con canal "correo" pasa el canal y responde igual exista o no', async () => {
		const pedidos = [];
		mock.method(RecuperacionService, 'request', async (email, canal) => { pedidos.push([email, canal]); });
		const a = await inject(app, { method: 'POST', url: '/api/auth/recuperar/solicitar', body: { email: 'd@escuela.test', canal: 'correo' }, remoteAddress: nuevaIp('10.91') });
		const b = await inject(app, { method: 'POST', url: '/api/auth/recuperar/solicitar', body: { email: 'nadie@escuela.test', canal: 'correo' }, remoteAddress: nuevaIp('10.91') });
		assert.equal(a.status, 200);
		assert.equal(a.text, b.text);
		assert.deepEqual(pedidos, [['d@escuela.test', 'correo'], ['nadie@escuela.test', 'correo']]);
	});

	test('canal desconocido: 400', async () => {
		const res = await inject(app, { method: 'POST', url: '/api/auth/recuperar/solicitar', body: { email: 'd@escuela.test', canal: 'sms' }, remoteAddress: nuevaIp('10.92') });
		assert.equal(res.status, 400);
	});
});
