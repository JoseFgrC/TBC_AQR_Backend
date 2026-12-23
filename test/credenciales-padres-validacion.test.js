import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd } from './bd-simulada.js';

// Hallazgos de la prueba E2E contra TBC_AQR_pruebas (2026-12-21), sin MySQL:
// - GET /credenciales/:id y POST /credenciales/:id/regenerar devuelven el token del QR: sin caché,
//   igual que los PDF (PC compartida de la dirección).
// - PATCH /padres/:id/telegram aceptaba cualquier texto como chat_id ("abc; DROP TABLE padres").
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');

afterEach(() => mock.restoreAll());

const conBd = responder => mock.method(db, 'query', createBd(responder).query);

describe('credenciales: el token del QR no se guarda en caché', () => {
	test('GET /credenciales/:id responde con Cache-Control: no-store', async () => {
		conBd(async () => [[{ id: 1, qr_token: 'tokenDePrueba0000000000000000001' }], {}]);
		const res = await inject(app, { url: '/api/credenciales/1', headers: auth('directora') });
		assert.equal(res.status, 200);
		assert.equal(res.headers['cache-control'], 'no-store');
	});

	test('POST /credenciales/:id/regenerar responde con Cache-Control: no-store', async () => {
		conBd(async () => [[{ id: 1, qr_token: 'tokenNuevo000000000000000000002' }], {}]);
		const res = await inject(app, { method: 'POST', url: '/api/credenciales/1/regenerar', headers: auth('directora'), body: {} });
		assert.equal(res.status, 200);
		assert.equal(res.headers['cache-control'], 'no-store');
	});
});

describe('padres: chat_id de Telegram', () => {
	for (const malo of ['abc; DROP TABLE padres', '12 34', '1e9', '', '-']) {
		test(`rechaza ${JSON.stringify(malo)} sin tocar la BD`, async () => {
			const bd = createBd();
			mock.method(db, 'query', bd.query);
			const res = await inject(app, { method: 'PATCH', url: '/api/padres/1/telegram', headers: auth('directora'), body: { telegram_chat_id: malo } });
			assert.equal(res.status, 400);
			assert.equal(bd.consultas.length, 0);
		});
	}

	for (const bueno of ['123456789', '-1001234567890']) {
		test(`acepta ${bueno} (chat privado o grupo)`, async () => {
			conBd(async () => [{ affectedRows: 1 }]);
			const res = await inject(app, { method: 'PATCH', url: '/api/padres/1/telegram', headers: auth('directora'), body: { telegram_chat_id: bueno } });
			assert.notEqual(res.status, 400);
		});
	}
});
