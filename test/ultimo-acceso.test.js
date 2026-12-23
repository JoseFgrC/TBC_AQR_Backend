import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { nuevaIp } from './bd-simulada.js';

// El último acceso es "mejor esfuerzo": si no se puede guardar (BD lenta, procedimiento faltante), el
// login sigue y el error queda en el log (antes un correcto daba 500/503).
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { logger } = await import('../src/utils/logger.js');
const bcrypt = (await import('bcrypt')).default;
const HASH = await bcrypt.hash('K7PQ-M3XA-9RTW-larga', 4);

afterEach(() => mock.restoreAll());
const esperar = () => new Promise(resolve => setImmediate(resolve));

describe('último acceso: mejor esfuerzo', () => {
	test('personal: si falla sp_registrar_acceso_admin, el login responde 200 y se registra el error', async () => {
		const errores = mock.method(logger, 'error', () => {});
		mock.method(db, 'query', async sql => {
			if (sql.startsWith('CALL sp_obtener_admin_por_email')) return [[[{ id: 2, nombre: 'Portero', email: 'p@escuela.test', password_hash: HASH, rol: 'escaner', activo: 1, token_version: 0, debe_cambiar_password: 0 }], {}]];
			if (sql.startsWith('CALL sp_registrar_acceso_admin')) throw Object.assign(new Error('no existe'), { code: 'ER_SP_DOES_NOT_EXIST' });
			throw new Error(`inesperada: ${sql}`);
		});
		const res = await inject(app, { method: 'POST', url: '/api/auth/login', remoteAddress: nuevaIp('10.130'), body: { email: 'p@escuela.test', password: 'K7PQ-M3XA-9RTW-larga' } });
		assert.equal(res.status, 200, res.text);
		assert.ok(res.json.data.accessToken);
		await esperar();
		assert.equal(errores.mock.callCount(), 1);
	});

	test('alumno: si falla guardar el último acceso, el login responde 200 y se registra el error', async () => {
		const errores = mock.method(logger, 'error', () => {});
		mock.method(db, 'query', async sql => {
			if (sql.includes('WHERE c.numero = ?')) return [[{ id_alumno: 7, numero: '123456', password_hash: HASH, token_version: 0, codigo_hash: null, intentos: 0, nombre: 'Ana', foto_url: null, grupo: '1°', activo: 1, alumno_activo: 1, activada: 1, codigo_pendiente: 0, codigo_vigente: 0, bloqueo_temporal: 0, codigo_agotado: 0 }], {}];
			if (sql.startsWith('UPDATE alumno_cuentas SET intentos = 0')) throw Object.assign(new Error('timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' });
			throw new Error(`inesperada: ${sql}`);
		});
		const res = await inject(app, { method: 'POST', url: '/api/alumno/login', remoteAddress: nuevaIp('10.131'), body: { numero: '123456', password: 'K7PQ-M3XA-9RTW-larga' } });
		assert.equal(res.status, 200, res.text);
		assert.ok(res.json.data.accessToken);
		await esperar();
		assert.equal(errores.mock.callCount(), 1);
	});
});

describe('CSV de asistencia', () => {
	test('el nombre de un alumno de baja es el mismo que en el PDF (nombreConBaja)', async () => {
		const fs = await import('node:fs/promises');
		const fuente = await fs.readFile(new URL('../src/modules/asistencias/reporte.csv.js', import.meta.url), 'utf8');
		assert.match(fuente, /nombreConBaja/, 'el CSV debe usar el mismo nombreConBaja que el PDF');
		const { generateAttendanceCsv } = await import('../src/modules/asistencias/reporte.csv.js');
		const { nombreConBaja } = await import('../src/modules/asistencias/reporte.service.js');
		const alumno = { nombre: 'Elena Paz', baja: true, grado: '2°', asistencias: 1, faltas: 0, retardos: 0, salidas_anticipadas: 0, porcentaje: 100 };
		const csv = generateAttendanceCsv({ alumnos: [alumno], grado: '2°' }).toString('utf8');
		assert.ok(csv.includes(nombreConBaja(alumno)), csv);
	});
});
