import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';

// A2: cada conexión del pool fija time_zone='-06:00' y /api/health compara la fecha de Node con CURDATE().
const { db, configureSession, SESSION_TIME_ZONE_SQL } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { hoy } = await import('../src/modules/horarios/horarios.service.js');

describe('zona horaria de la sesión de MySQL', () => {
	test('el pool tiene un listener de conexión nueva que es configureSession', () => {
		assert.ok(db.listeners('connection').includes(configureSession));
	});

	test("configureSession ejecuta SET time_zone = '-06:00' en la conexión", () => {
		const consultas = [];
		configureSession({ query: (sql, callback) => { consultas.push(sql); callback(null); } });
		assert.deepEqual(consultas, ["SET time_zone = '-06:00'"]);
		assert.equal(SESSION_TIME_ZONE_SQL, "SET time_zone = '-06:00'");
	});

	test('si el SET falla, se registra y no lanza', t => {
		const error = t.mock.method(console, 'error', () => {});
		assert.doesNotThrow(() => configureSession({ query: (_sql, callback) => callback(Object.assign(new Error('x'), { code: 'ER_UNKNOWN_TIME_ZONE' })) }));
		assert.equal(error.mock.callCount(), 1);
	});

	test('al emitir "connection" el pool llama a configureSession con esa conexión', () => {
		const consultas = [];
		db.emit('connection', { query: (sql, callback) => { consultas.push(sql); callback(null); } });
		assert.deepEqual(consultas, [SESSION_TIME_ZONE_SQL]);
	});
});

describe('/api/health compara la fecha de Node con CURDATE()', () => {
	afterEach(() => mock.restoreAll());
	let ip = 0;
	const health = () => inject(app, { url: '/api/health', remoteAddress: `10.77.0.${++ip}` });

	test('misma fecha -> 200', async () => {
		const consulta = mock.method(db, 'query', async () => [[{ fecha: hoy() }]]);
		const res = await health();
		assert.equal(res.status, 200, res.text);
		assert.equal(res.json.data.fecha, hoy());
		assert.match(consulta.mock.calls[0].arguments[0], /CURDATE\(\)/);
	});

	test('fecha distinta (zona horaria mal configurada) -> 503', async () => {
		mock.method(db, 'query', async () => [[{ fecha: '1999-01-01' }]]);
		const res = await health();
		assert.equal(res.status, 503);
		assert.match(res.json.message, /zona horaria/);
	});

	test('sin BD -> 503', async () => {
		mock.method(db, 'query', async () => { throw new Error('ECONNREFUSED'); });
		assert.equal((await health()).status, 503);
	});
});
