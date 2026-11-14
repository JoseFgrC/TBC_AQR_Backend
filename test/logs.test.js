import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// B4 y B5: los errores de MySQL se registran sin error.sql ni valores; morgan 'combined' en producción.
const { db } = await import('../src/config/db.js');
const { default: app, requestLogFormat } = await import('../src/app.js');
const { describeError } = await import('../src/utils/logger.js');

const HASH = '$2b$12$abcdefghijklmnopqrstuuJ0nKqWm0s3cR3t0Hash000000000000';
// Error con la forma que produce mysql2 al fallar un CALL con valores interpolados.
const errorMysql = () => Object.assign(new Error(`Data too long for column 'password_hash' at row 1: '${HASH}'`), {
	code: 'ER_DATA_TOO_LONG', errno: 1406, sqlState: '22001',
	sqlMessage: `Data too long for column 'password_hash' at row 1: '${HASH}'`,
	sql: `CALL sp_cambiar_password_admin(1, '${HASH}')`,
});

afterEach(() => mock.restoreAll());

describe('describeError', () => {
	test('error de MySQL: código, errno, sqlState y ubicación; sin consulta ni valores', () => {
		const texto = describeError(errorMysql());
		assert.match(texto, /ER_DATA_TOO_LONG/);
		assert.match(texto, /1406/);
		assert.match(texto, /22001/);
		assert.match(texto, /\s+at /, 'debe conservar dónde ocurrió');
		assert.ok(!texto.includes(HASH), 'quedó el hash en el log');
		assert.ok(!texto.includes('CALL sp_'), 'quedó la consulta en el log');
	});

	test('error común: el stack completo', () => {
		const texto = describeError(new TypeError('x is not a function'));
		assert.match(texto, /TypeError: x is not a function\n\s+at /);
	});

	test('valores que no son Error', () => {
		assert.equal(describeError('texto'), 'texto');
		assert.equal(describeError(undefined), 'undefined');
	});
});

describe('errorHandler', () => {
	test('un 500 por MySQL responde genérico y registra sin la consulta ni el hash', async () => {
		mock.method(db, 'query', createBd(async () => { throw errorMysql(); }).query);
		const registrado = [];
		mock.method(console, 'error', (...args) => registrado.push(args.join(' ')));
		const res = await inject(app, { url: '/api/alumnos/7', headers: auth('directora'), remoteAddress: nuevaIp() });
		assert.equal(res.status, 500);
		assert.deepEqual(res.json, { success: false, message: 'Error interno del servidor' });
		const log = registrado.join('\n');
		assert.match(log, /ER_DATA_TOO_LONG/);
		assert.ok(!log.includes(HASH));
		assert.ok(!log.includes('CALL sp_'));
		assert.ok(!res.text.includes(HASH));
	});
});

describe('formato de morgan', () => {
	test("'combined' en producción y 'dev' en desarrollo", () => {
		assert.equal(requestLogFormat('production'), 'combined');
		assert.equal(requestLogFormat('development'), 'dev');
		assert.equal(requestLogFormat(undefined), 'dev');
	});
});
