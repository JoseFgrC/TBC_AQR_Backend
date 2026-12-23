import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { inject } from './inject.js';
import { auth, CUENTAS, createBd, nuevaIp } from './bd-simulada.js';

// Sesiones revocables (2026-12-21): el JWT lleva la versión de token de la cuenta (tv) y authenticate
// la compara con admins.token_version. Cerrar sesión, "Cerrar todas las sesiones", cambiar o
// restablecer la contraseña y desactivar la cuenta suben esa versión.
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');

afterEach(() => {
	mock.restoreAll();
	delete CUENTAS.directora.token_version;
});

const conBd = (responder = async () => [[{ actualizados: 1 }], {}]) => {
	const bd = createBd(responder);
	mock.method(db, 'query', bd.query);
	return bd;
};
const firmar = payload => jwt.sign(payload, process.env.JWT_SECRET, { issuer: 'asistencia-escolar', expiresIn: '1h' });

describe('versión de token', () => {
	test('un token sin tv sirve mientras la cuenta esté en la versión 0', async () => {
		conBd();
		const res = await inject(app, { url: '/api/auth/me', headers: auth('directora') });
		assert.equal(res.status, 200);
	});

	test('un token de una versión anterior se rechaza con 401', async () => {
		conBd();
		CUENTAS.directora.token_version = 1;
		const token = firmar({ id: 1, rol: 'directora', tv: 0 });
		const res = await inject(app, { url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
		assert.equal(res.status, 401);
	});

	test('el token de la versión actual sí sirve', async () => {
		conBd();
		CUENTAS.directora.token_version = 3;
		const token = firmar({ id: 1, rol: 'directora', tv: 3 });
		const res = await inject(app, { url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
		assert.equal(res.status, 200);
	});
});

describe('cerrar sesiones', () => {
	test('POST /auth/logout sube la versión de la propia cuenta', async () => {
		const bd = conBd();
		const res = await inject(app, { method: 'POST', url: '/api/auth/logout', headers: auth('escaner') });
		assert.equal(res.status, 200);
		assert.deepEqual(bd.consultas.map(c => [c.sql, c.params]), [['CALL sp_revocar_sesiones_admin(?)', [2]]]);
	});

	test('logout sin sesión: 401', async () => {
		conBd();
		const res = await inject(app, { method: 'POST', url: '/api/auth/logout' });
		assert.equal(res.status, 401);
	});

	test('la directora cierra todas las sesiones de otra cuenta', async () => {
		const bd = conBd(async sql => (sql.startsWith('CALL sp_obtener_admin_por_id') ? [[[CUENTAS.escaner], {}]] : [[{ actualizados: 1 }], {}]));
		const res = await inject(app, { method: 'POST', url: '/api/auth/usuarios/2/sesiones/cerrar', headers: auth('directora') });
		assert.equal(res.status, 200);
		assert.ok(bd.consultas.some(c => c.sql === 'CALL sp_revocar_sesiones_admin(?)' && Number(c.params[0]) === 2));
	});

	for (const [caso, id] of [['la propia cuenta', 1]]) {
		test(`no se cierran desde Cuentas las sesiones de ${caso}: 400 (revisión 2026-12-21)`, async () => {
			const bd = conBd(async sql => (sql.startsWith('CALL sp_obtener_admin_por_id') ? [[[{ id, rol: 'directora', activo: 1 }], {}]] : [[{ actualizados: 1 }], {}]));
			const res = await inject(app, { method: 'POST', url: `/api/auth/usuarios/${id}/sesiones/cerrar`, headers: auth('directora') });
			assert.equal(res.status, 400);
			assert.ok(!bd.consultas.some(c => /sp_revocar_sesiones_admin/.test(c.sql)));
		});
	}

	test('el escáner no puede cerrar sesiones de otros: 403', async () => {
		const bd = conBd();
		const res = await inject(app, { method: 'POST', url: '/api/auth/usuarios/1/sesiones/cerrar', headers: auth('escaner') });
		assert.equal(res.status, 403);
		assert.equal(bd.consultas.length, 0);
	});
});

describe('inicio de sesión', () => {
	test('el token lleva la versión de la cuenta y se guarda el último acceso', async () => {
		const hash = await bcrypt.hash('Una-clave-larga-2026', 4);
		const bd = conBd(async sql => {
			if (sql.startsWith('CALL sp_obtener_admin_por_email')) return [[[{ id: 1, nombre: 'D', email: 'd@escuela.test', password_hash: hash, rol: 'directora', activo: 1, token_version: 4 }], {}]];
			return [[], {}];
		});
		const res = await inject(app, { method: 'POST', url: '/api/auth/login', body: { email: 'd@escuela.test', password: 'Una-clave-larga-2026' }, remoteAddress: nuevaIp() });
		assert.equal(res.status, 200);
		assert.equal(jwt.decode(res.json.data.accessToken).tv, 4);
		assert.ok(bd.consultas.some(c => c.sql === 'CALL sp_registrar_acceso_admin(?)' && c.params[0] === 1));
	});
});

describe('restablecer la contraseña anula los códigos de recuperación pendientes (revisión 2026-12-21)', () => {
	test('PATCH /auth/usuarios/:id/password borra los códigos del escáner', async () => {
		const bd = conBd(async sql => {
			if (sql.startsWith('CALL sp_obtener_admin_por_id')) return [[[CUENTAS.escaner], {}]];
			if (sql.startsWith('SELECT id, nombre, email')) return [[CUENTAS.escaner], {}];
			return [[{ actualizados: 1 }], {}];
		});
		const res = await inject(app, { method: 'PATCH', url: '/api/auth/usuarios/2/password', headers: auth('directora'), body: { password: 'Mango-verde-sobre-la-mesa' }, remoteAddress: nuevaIp('10.95') });
		assert.equal(res.status, 200);
		await new Promise(resolve => setImmediate(resolve));
		assert.ok(bd.consultas.some(c => /DELETE FROM admin_codigos/.test(c.sql) && Number(c.params[0]) === 2), 'debe borrar los códigos pendientes');
	});
});
