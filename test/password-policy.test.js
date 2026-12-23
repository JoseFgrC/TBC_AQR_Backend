import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';
import { problemaPassword } from '../src/utils/password-policy.js';

// Contraseñas nuevas (2026-12-21): al menos 12 caracteres y que no sean comunes. Sin dependencias.
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');
afterEach(() => mock.restoreAll());

describe('problemaPassword', () => {
	for (const comun of ['password1234', 'Contraseña123', '123456789012', 'qwertyuiop12', 'aaaaaaaaaaaa', 'telebachillerato', 'Admin12345678']) {
		test(`"${comun}" se rechaza por común`, () => assert.match(problemaPassword(comun), /común|fácil/));
	}
	test('11 caracteres se rechaza por corta', () => assert.match(problemaPassword('Kq9-mxT2#pL'), /12 caracteres/));
	test('una frase larga y propia se acepta', () => assert.equal(problemaPassword('Mango-verde-sobre-la-mesa'), null));
});

describe('rutas que fijan contraseñas', () => {
	const casos = [
		['POST', '/api/auth/registro', pw => ({ nombre: 'Escáner', email: 'e@escuela.test', password: pw })],
		['PATCH', '/api/auth/usuarios/2/password', pw => ({ password: pw })],
		['PATCH', '/api/auth/password', pw => ({ password_actual: 'cualquiera', password_nueva: pw })],
	];
	for (const [method, url, body] of casos) {
		for (const pw of ['Corta-2026', 'password1234']) {
			test(`${method} ${url} con "${pw}" -> 400 sin tocar la BD`, async () => {
				const bd = createBd();
				mock.method(db, 'query', bd.query);
				const res = await inject(app, { method, url, body: body(pw), headers: auth('directora'), remoteAddress: nuevaIp('10.77') });
				assert.equal(res.status, 400);
				assert.equal(bd.consultas.length, 0);
			});
		}
	}

	test('recuperar/confirmar también exige 12 caracteres', async () => {
		const res = await inject(app, { method: 'POST', url: '/api/auth/recuperar/confirmar', body: { email: 'd@escuela.test', codigo: '123456', password: 'Corta-2026' }, remoteAddress: nuevaIp('10.78') });
		assert.equal(res.status, 400);
		assert.deepEqual(res.json.details.map(d => d.field), ['password']);
	});
});
