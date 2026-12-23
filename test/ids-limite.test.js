import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd } from './bd-simulada.js';

// Hallazgo de la prueba E2E (2026-12-21): un ID más grande que INT de MySQL (2147483647) pasaba la
// validación y MySQL lo rechazaba con ER_WARN_DATA_OUT_OF_RANGE -> 500. Debe ser 400 sin tocar la BD.
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');

afterEach(() => mock.restoreAll());

const sinConsultas = async peticion => {
	const bd = createBd();
	mock.method(db, 'query', bd.query);
	const res = await inject(app, { headers: auth('directora'), ...peticion });
	return { res, consultas: bd.consultas.length };
};

describe('IDs fuera del rango INT de MySQL', () => {
	const casos = [
		['GET', '/api/alumnos/99999999999999999999'],
		['GET', '/api/alumnos/2147483648'],
		['GET', '/api/credenciales/2147483648/pdf'],
		['GET', '/api/calificaciones/historial?id_alumno=2147483648'],
		['GET', '/api/asistencias/historial?desde=2026-12-01&hasta=2026-12-31&alumnoId=99999999999'],
	];
	for (const [method, url] of casos) {
		test(`${method} ${url} -> 400 sin consultar la BD`, async () => {
			const { res, consultas } = await sinConsultas({ method, url });
			assert.equal(res.status, 400);
			assert.equal(consultas, 0);
		});
	}

	test('PUT /api/calificaciones con id_alumno enorme -> 400', async () => {
		const { res, consultas } = await sinConsultas({ method: 'PUT', url: '/api/calificaciones', body: { id_periodo: 1, calificaciones: [{ id_alumno: 2147483648, id_materia: 1, calificacion: 8 }] } });
		assert.equal(res.status, 400);
		assert.equal(consultas, 0);
	});

	test('2147483647 (el máximo) sí llega a la BD', async () => {
		const bd = createBd(async () => [[], {}]);
		mock.method(db, 'query', bd.query);
		const res = await inject(app, { url: '/api/alumnos/2147483647', headers: auth('directora') });
		assert.notEqual(res.status, 400);
		assert.ok(bd.consultas.length > 0);
	});
});

// Hallazgo de la revisión: String(["5"]) es "5", así que un arreglo de un elemento pasaba como entero.
describe('Campos enteros que llegan como arreglo u objeto', () => {
	for (const valor of [['5'], [5], { 0: 5 }, true]) {
		test(`id_padre = ${JSON.stringify(valor)} -> 400 sin consultar la BD`, async () => {
			const { res, consultas } = await sinConsultas({ method: 'POST', url: '/api/alumnos/1/tutores', body: { id_padre: valor } });
			assert.equal(res.status, 400);
			assert.equal(consultas, 0);
		});
	}

	test('PUT /api/calificaciones con id_alumno ["1"] -> 400', async () => {
		const { res, consultas } = await sinConsultas({ method: 'PUT', url: '/api/calificaciones', body: { id_periodo: 1, calificaciones: [{ id_alumno: ['1'], id_materia: 1, calificacion: 8 }] } });
		assert.equal(res.status, 400);
		assert.equal(consultas, 0);
	});

	for (const valor of [5, '5']) {
		test(`id_padre = ${JSON.stringify(valor)} sigue aceptándose`, async () => {
			const bd = createBd(async () => [[], {}]);
			mock.method(db, 'query', bd.query);
			const res = await inject(app, { method: 'POST', url: '/api/alumnos/1/tutores', headers: auth('directora'), body: { id_padre: valor } });
			assert.notEqual(res.status, 400);
		});
	}
});
