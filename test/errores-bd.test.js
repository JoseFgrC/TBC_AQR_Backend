import './setup.js';
import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd } from './bd-simulada.js';

// Hallazgo del 2026-12-21: con la BD sin la migración de Calificaciones, MySQL respondía
// ER_SP_DOES_NOT_EXIST y el panel solo mostraba "Algo salió mal". Ahora: 503 con un mensaje que
// dice qué hacer, sin nombres internos; el log sí dice qué falta.
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');
afterEach(() => mock.restoreAll());

for (const [code, sqlMessage] of [
	['ER_SP_DOES_NOT_EXIST', 'PROCEDURE TBC_AQR.sp_listar_ciclos does not exist'],
	['ER_NO_SUCH_TABLE', "Table 'TBC_AQR.ciclos' doesn't exist"],
	['ER_BAD_FIELD_ERROR', "Unknown column 'token_version' in 'field list'"],
]) {
	test(`${code} -> 503 "falta actualizar la base de datos"`, async () => {
		const bd = createBd(async () => { throw Object.assign(new Error(sqlMessage), { code, sqlMessage }); });
		mock.method(db, 'query', bd.query);
		const errores = [];
		mock.method(console, 'error', (...args) => errores.push(args.join(' ')));
		const res = await inject(app, { url: '/api/calificaciones/semestres', headers: auth('directora') });
		assert.equal(res.status, 503);
		assert.match(res.json.message, /actualiz/i);
		assert.doesNotMatch(res.json.message, /sp_|TBC_AQR|ciclos|token_version/);
		assert.ok(errores.some(linea => /migraci/i.test(linea)), 'el log debe decir que faltan migraciones');
	});
}
