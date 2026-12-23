import './setup.js';
import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd } from './bd-simulada.js';

// Resumen del día para Asistencias (2026-12-21).
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');
afterEach(() => mock.restoreAll());

const conBd = filas => {
	const bd = createBd(async sql => {
		if (/fn_motivo_sin_clases/.test(sql)) return [[{ motivo: filas.motivo ?? null }], {}];
		return [[filas.conteo], {}];
	});
	mock.method(db, 'query', bd.query);
	return bd;
};

test('GET /asistencias/resumen cuenta presentes, retardos, anticipadas y sin entrada', async () => {
	conBd({ conteo: { inscritos: '10', presentes: '7', retardos: '2', salidas: '5', anticipadas: '1' } });
	const res = await inject(app, { url: '/api/asistencias/resumen?fecha=2026-12-21', headers: auth('directora') });
	assert.equal(res.status, 200);
	assert.deepEqual(res.json.data, { fecha: '2026-12-21', sin_clases: null, inscritos: 10, presentes: 7, retardos: 2, salidas: 5, anticipadas: 1, sin_entrada: 3 });
});

test('día sin clases: lo dice con el motivo', async () => {
	conBd({ motivo: 'Nochebuena', conteo: { inscritos: 10, presentes: 0, retardos: 0, salidas: 0, anticipadas: 0 } });
	const res = await inject(app, { url: '/api/asistencias/resumen?fecha=2026-12-24', headers: auth('directora') });
	assert.equal(res.json.data.sin_clases, 'Nochebuena');
	assert.equal(res.json.data.sin_entrada, 0);
});

test('solo la directora y con fecha válida', async () => {
	conBd({ conteo: {} });
	assert.equal((await inject(app, { url: '/api/asistencias/resumen?fecha=2026-12-21', headers: auth('escaner') })).status, 403);
	assert.equal((await inject(app, { url: '/api/asistencias/resumen?fecha=ayer', headers: auth('directora') })).status, 400);
});
