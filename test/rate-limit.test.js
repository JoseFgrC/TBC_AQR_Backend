import './setup.js';
import { before, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { inject } from './inject.js';
import { auth, createBd, CUENTAS } from './bd-simulada.js';

// M4: los límites no se comparten entre el personal que sale por la misma IP de la escuela.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');

const CLAVE = 'ClaveCorrecta123';
const HASH = await bcrypt.hash(CLAVE, 4);
const responder = async (sql, params) => {
	if (sql.startsWith('CALL sp_obtener_admin_por_email')) {
		return [[params[0] === CUENTAS.directora.email ? [{ ...CUENTAS.directora, password_hash: HASH }] : [], {}]];
	}
	if (sql.startsWith('CALL sp_crear_admin')) return [[[{ id_admin: 99 }], {}]];
	return [[[], {}]];
};
before(() => {
	const bd = createBd(responder);
	mock.method(db, 'query', bd.query);
});

const login = (password, remoteAddress) => inject(app, {
	method: 'POST', url: '/api/auth/login', remoteAddress, body: { email: CUENTAS.directora.email, password },
});

describe('login', () => {
	test('los logins correctos no gastan intentos (15 seguidos desde la misma IP)', async () => {
		const ip = '198.51.100.10';
		for (let i = 0; i < 15; i++) assert.equal((await login(CLAVE, ip)).status, 200, `login correcto ${i + 1}`);
		// Y siguen quedando los 10 intentos fallidos completos.
		const fallidos = [];
		for (let i = 0; i < 11; i++) fallidos.push((await login('incorrecta', ip)).status);
		assert.deepEqual(fallidos, [...Array(10).fill(401), 429]);
	});

	test('10 fallidos desde una IP no bloquean otra IP', async () => {
		for (let i = 0; i < 11; i++) await login('incorrecta', '198.51.100.20');
		assert.equal((await login('incorrecta', '198.51.100.20')).status, 429);
		assert.equal((await login(CLAVE, '198.51.100.21')).status, 200);
	});

	test('el 429 responde JSON en español', async () => {
		for (let i = 0; i < 10; i++) await login('incorrecta', '198.51.100.30');
		const res = await login('incorrecta', '198.51.100.30');
		assert.equal(res.status, 429);
		assert.equal(res.json.success, false);
		assert.match(res.json.message, /intentos fallidos/);
	});
});

describe('/auth/registro tiene su propio límite', () => {
	test('con el login de la IP bloqueado, la directora sí puede registrar personal', async () => {
		const ip = '198.51.100.40';
		for (let i = 0; i < 11; i++) await login('incorrecta', ip);
		assert.equal((await login('incorrecta', ip)).status, 429);
		const res = await inject(app, {
			method: 'POST', url: '/api/auth/registro', remoteAddress: ip, headers: auth('directora'),
			body: { nombre: 'Portero Nuevo', email: 'nuevo@prueba.test', password: 'ClaveNueva123' },
		});
		assert.equal(res.status, 201, res.text);
	});

	test('sin token responde 401 (ya no 429 antes de revisar el token)', async () => {
		const statuses = [];
		for (let i = 0; i < 25; i++) statuses.push((await inject(app, { method: 'POST', url: '/api/auth/registro', remoteAddress: '198.51.100.50', body: {} })).status);
		assert.deepEqual([...new Set(statuses)], [401]);
	});
});

describe('rutas con sesión: el límite es por cuenta, no por IP', () => {
	const IP_ESCUELA = '203.0.113.99';
	const me = (rol, remoteAddress = IP_ESCUELA) => inject(app, { url: '/api/auth/me', remoteAddress, headers: auth(rol) });

	test('un escáner que agota su límite no bloquea a otro escáner ni a la directora en la misma IP', async () => {
		const statuses = [];
		for (let i = 0; i < 301; i++) statuses.push((await me('escaner')).status);
		assert.equal(statuses.filter(s => s === 200).length, 300);
		assert.equal(statuses.at(-1), 429);
		assert.equal((await me('escaner2')).status, 200);
		assert.equal((await me('directora')).status, 200);
	});

	test('la misma cuenta desde otra IP sigue limitada (la clave es la cuenta)', async () => {
		assert.equal((await me('escaner', '203.0.113.150')).status, 429);
	});

	test('el contador de cuenta se comparte entre módulos (escanear también cuenta)', async () => {
		const res = await inject(app, { method: 'POST', url: '/api/asistencias/escanear', remoteAddress: '203.0.113.151', headers: auth('escaner'), body: {} });
		assert.equal(res.status, 429);
	});

	test('cambiar la contraseña: 10 cada 15 min por cuenta, sin importar la IP', async () => {
		const statuses = [];
		for (let i = 0; i < 11; i++) {
			statuses.push((await inject(app, { method: 'PATCH', url: '/api/auth/password', remoteAddress: `203.0.114.${i + 1}`, headers: auth('escaner2'), body: {} })).status);
		}
		assert.deepEqual(statuses, [...Array(10).fill(400), 429]);
		// Otra cuenta en la misma IP no se ve afectada.
		const otra = await inject(app, { method: 'PATCH', url: '/api/auth/password', remoteAddress: '203.0.114.1', headers: auth('directora'), body: {} });
		assert.equal(otra.status, 400);
	});
});
