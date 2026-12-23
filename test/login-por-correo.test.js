import './setup.js';
import { before, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { inject } from './inject.js';
import { createBd, CUENTAS } from './bd-simulada.js';

// Quien rota IPs no puede probar contraseñas sin límite contra el correo de la directora.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');

const CLAVE = 'ClaveCorrecta123';
const HASH = await bcrypt.hash(CLAVE, 4);
before(() => {
	mock.method(db, 'query', createBd(async (sql, params) => {
		if (sql.startsWith('CALL sp_obtener_admin_por_email')) {
			return [[params[0] === CUENTAS.directora.email ? [{ ...CUENTAS.directora, password_hash: HASH }] : [], {}]];
		}
		return [[[], {}]];
	}).query);
});

const login = (email, password, i) => inject(app, {
	method: 'POST', url: '/api/auth/login', remoteAddress: `192.0.2.${i}`, body: { email, password },
});

test('30 intentos fallidos al mismo correo desde IPs distintas: el 31 responde 429', async () => {
	const statuses = [];
	for (let i = 1; i <= 31; i++) statuses.push((await login(CUENTAS.directora.email, 'incorrecta', i)).status);
	assert.deepEqual(statuses, [...Array(30).fill(401), 429]);
	// Otro correo no se ve afectado.
	assert.equal((await login('otra@prueba.test', 'incorrecta', 100)).status, 401);
});
