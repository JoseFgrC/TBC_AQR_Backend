import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { createBd } from './bd-simulada.js';

// B3: el login ejecuta bcrypt aunque el correo no exista, para que el tiempo no lo delate.
const { db } = await import('../src/config/db.js');
const { default: AuthService, DUMMY_PASSWORD_HASH } = await import('../src/modules/auth/auth.service.js');

const HASH_REAL = await bcrypt.hash('ClaveCorrecta123', 12);
const CUENTAS = {
	'activa@prueba.test': { id: 1, nombre: 'Activa', email: 'activa@prueba.test', rol: 'directora', activo: 1, password_hash: HASH_REAL },
	'inactiva@prueba.test': { id: 2, nombre: 'Inactiva', email: 'inactiva@prueba.test', rol: 'escaner', activo: 0, password_hash: HASH_REAL },
};
const usarBd = () => mock.method(db, 'query', createBd(async (_sql, [email]) => [[CUENTAS[email] ? [{ ...CUENTAS[email] }] : [], {}]]).query);
const intentar = email => AuthService.login({ email, password: 'incorrecta' }).catch(error => error);

afterEach(() => mock.restoreAll());

describe('login con correo inexistente', () => {
	test('el hash ficticio es bcrypt válido con costo 12 (igual que hashPassword)', async () => {
		assert.match(DUMMY_PASSWORD_HASH, /^\$2b\$12\$[./A-Za-z0-9]{53}$/);
		assert.equal(await bcrypt.compare('cualquier cosa', DUMMY_PASSWORD_HASH), false);
	});

	test('compara contra el hash ficticio y responde lo mismo que con contraseña incorrecta', async () => {
		usarBd();
		const compare = mock.method(bcrypt, 'compare');
		const noExiste = await intentar('nadie@prueba.test');
		const malaClave = await intentar('activa@prueba.test');
		assert.equal(compare.mock.callCount(), 2);
		assert.equal(compare.mock.calls[0].arguments[1], DUMMY_PASSWORD_HASH);
		assert.deepEqual([noExiste.statusCode, noExiste.message], [401, 'Credenciales inválidas']);
		assert.deepEqual([malaClave.statusCode, malaClave.message], [noExiste.statusCode, noExiste.message]);
	});

	test('una cuenta desactivada también ejecuta bcrypt (y no entra aunque la clave sea correcta)', async () => {
		usarBd();
		const compare = mock.method(bcrypt, 'compare');
		const error = await AuthService.login({ email: 'inactiva@prueba.test', password: 'ClaveCorrecta123' }).catch(e => e);
		assert.equal(compare.mock.callCount(), 1);
		assert.equal(error.statusCode, 401);
	});

	test('el tiempo de respuesta es parecido exista o no el correo', async () => {
		usarBd();
		const medir = async email => { const inicio = process.hrtime.bigint(); await intentar(email); return Number(process.hrtime.bigint() - inicio) / 1e6; };
		await medir('activa@prueba.test');
		const noExiste = Math.min(await medir('nadie@prueba.test'), await medir('otro@prueba.test'));
		const existe = Math.min(await medir('activa@prueba.test'), await medir('activa@prueba.test'));
		// Antes: sin bcrypt, el correo inexistente respondía en ~1 ms frente a ~200 ms.
		assert.ok(noExiste > existe * 0.5, `inexistente ${noExiste.toFixed(1)} ms vs existente ${existe.toFixed(1)} ms`);
	});

	test('con la contraseña correcta sí entra', async () => {
		usarBd();
		const res = await AuthService.login({ email: 'activa@prueba.test', password: 'ClaveCorrecta123' });
		assert.equal(res.user.id, 1);
		assert.ok(res.accessToken);
	});
});
