import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseTrustProxy } from '../src/config/env.js';
import { limitByIp } from '../src/middlewares/rateLimiter.middlewares.js';
import { inject } from './inject.js';

// App mínima con la misma configuración que src/app.js y un límite de 1 petición por IP.
const createApp = trustProxy => {
	const app = express();
	app.set('trust proxy', parseTrustProxy(trustProxy));
	app.use(limitByIp(1));
	app.get('/', (req, res) => res.json({ ip: req.ip }));
	return app;
};
const fromIp = (app, remoteAddress, forwardedFor) =>
	inject(app, { remoteAddress, headers: forwardedFor ? { 'X-Forwarded-For': forwardedFor } : {} });

describe('parseTrustProxy', () => {
	test('apagado por defecto', () => {
		for (const value of [undefined, '', ' ', 'false', 'FALSE', '0']) assert.equal(parseTrustProxy(value), false);
	});
	test('nunca acepta true', () => {
		assert.throws(() => parseTrustProxy('true'), /no está permitido/);
		assert.throws(() => parseTrustProxy(' TRUE '), /no está permitido/);
	});
	test('loopback, IPs/subredes o saltos', () => {
		assert.deepEqual(parseTrustProxy('loopback'), ['loopback']);
		assert.deepEqual(parseTrustProxy('loopback, 10.0.0.2'), ['loopback', '10.0.0.2']);
		assert.equal(parseTrustProxy('1'), 1);
	});
});

describe('X-Forwarded-For y el rate limit', () => {
	test('con TRUST_PROXY=loopback, un X-Forwarded-For falso desde una IP que no es loopback no cambia la IP', async () => {
		const app = createApp('loopback');
		const first = await fromIp(app, '203.0.113.7', '198.51.100.1');
		assert.equal(first.status, 200);
		assert.equal(first.json.ip, '203.0.113.7');
		// Otra IP inventada en el encabezado: sigue contando como la misma IP y se bloquea.
		const second = await fromIp(app, '203.0.113.7', '198.51.100.2');
		assert.equal(second.status, 429);
		assert.equal(second.json.success, false);
	});

	test('con TRUST_PROXY=loopback, detrás del proxy local cada cliente real tiene su propio contador', async () => {
		const app = createApp('loopback');
		const a = await fromIp(app, '127.0.0.1', '192.168.1.20');
		const b = await fromIp(app, '127.0.0.1', '192.168.1.21');
		const c = await fromIp(app, '::1', '192.168.1.20');
		assert.deepEqual([a.status, b.status, c.status], [200, 200, 429]);
		assert.equal(a.json.ip, '192.168.1.20');
	});

	test('con TRUST_PROXY apagado se ignora X-Forwarded-For aunque venga de loopback', async () => {
		const app = createApp(undefined);
		const first = await fromIp(app, '127.0.0.1', '192.168.1.20');
		assert.equal(first.json.ip, '127.0.0.1');
		assert.equal((await fromIp(app, '127.0.0.1', '192.168.1.21')).status, 429);
	});
});
