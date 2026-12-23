import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// M6: POST /asistencias/escanear responde sin esperar a Telegram; los avisos van en segundo plano
// con tope de 3 s y sp_marcar_notificacion_enviada se llama al terminar.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { default: TelegramService } = await import('../src/modules/notificaciones/telegram.service.js');
const { notifyTutors, pendingTutorNotices, SEND_TIMEOUT_MS } = await import('../src/modules/asistencias/asistencias.service.js');
const { logger } = await import('../src/utils/logger.js');
const { reiniciarCola } = await import('../src/modules/asistencias/avisos.cola.js');

const REGISTRO = { id: 7, nombre: 'Alumno de Prueba', grado: '1A', foto_url: null, id_asistencia: 501, tipo_registrado: 'entrada', estado: 'puntual', hora_programada: '13:00', fecha_hora: '2026-11-16 12:58:00' };
const TUTORES = [{ telegram_chat_id: '111' }, { telegram_chat_id: '222' }];
const bdCon = tutores => createBd(async sql => {
	if (sql.startsWith('CALL sp_registrar_asistencia')) return [[[REGISTRO], tutores, {}]];
	if (sql.startsWith('CALL sp_marcar_notificacion_enviada')) return [[]];
	throw new Error(`inesperada: ${sql}`);
});
const escanear = () => inject(app, { method: 'POST', url: '/api/asistencias/escanear', remoteAddress: nuevaIp(), headers: auth('escaner'), body: { token: 'qr-de-prueba' } });
const marcas = bd => bd.consultas.filter(c => c.sql.startsWith('CALL sp_marcar_notificacion_enviada'));
const esperar = ms => new Promise(resolve => setTimeout(resolve, ms));

// Cada prueba empieza sin turnos de ritmo (1 msg/s por chat) ni reintentos pendientes de la anterior.
afterEach(() => { mock.restoreAll(); reiniciarCola(); });

describe('el escaneo no espera a Telegram', () => {
	test('con Telegram colgado, responde 201 de inmediato con los avisos en cola', async () => {
		const bd = bdCon(TUTORES);
		mock.method(db, 'query', bd.query);
		mock.method(TelegramService, 'notifyAttendance', () => new Promise(() => {}));
		const inicio = Date.now();
		const res = await escanear();
		assert.equal(res.status, 201, res.text);
		assert.ok(Date.now() - inicio < 1000, 'la respuesta tardó demasiado');
		assert.equal(res.json.data.asistencia.tutores_por_avisar, 2);
		assert.equal('notificacion_enviada' in res.json.data.asistencia, false, 'no debe decir "enviado" si solo está en cola');
		assert.equal(marcas(bd).length, 0);
	});

	test('al confirmar Telegram, se marca la asistencia (después de responder)', async () => {
		const bd = bdCon(TUTORES);
		mock.method(db, 'query', bd.query);
		mock.method(TelegramService, 'notifyAttendance', async () => { await esperar(30); return true; });
		const res = await escanear();
		assert.equal(res.status, 201);
		assert.equal(marcas(bd).length, 0, 'se marcó antes de que Telegram respondiera');
		await pendingTutorNotices();
		assert.deepEqual(marcas(bd).map(c => c.params), [[501]]);
	});

	test('si Telegram rechaza, no hay unhandledRejection ni marca', async () => {
		const bd = bdCon(TUTORES);
		mock.method(db, 'query', bd.query);
		mock.method(logger, 'error', () => {});
		mock.method(TelegramService, 'notifyAttendance', async () => { throw new Error('ETELEGRAM: 429'); });
		const rechazos = [];
		const alRechazo = reason => rechazos.push(reason);
		process.on('unhandledRejection', alRechazo);
		try {
			assert.equal((await escanear()).status, 201);
			await pendingTutorNotices();
			await esperar(10);
		} finally {
			process.off('unhandledRejection', alRechazo);
		}
		assert.deepEqual(rechazos, []);
		assert.equal(marcas(bd).length, 0);
	});

	test('si falla la BD al marcar, se registra y no rechaza', async () => {
		const bd = createBd(async sql => {
			if (sql.startsWith('CALL sp_registrar_asistencia')) return [[[REGISTRO], TUTORES, {}]];
			throw new Error('BD caída');
		});
		mock.method(db, 'query', bd.query);
		const error = mock.method(logger, 'error', () => {});
		mock.method(TelegramService, 'notifyAttendance', async () => true);
		assert.equal((await escanear()).status, 201);
		await pendingTutorNotices();
		assert.equal(error.mock.callCount(), 1);
	});

	test('sin tutores con Telegram: tutores_por_avisar 0 y no se intenta enviar', async () => {
		const bd = bdCon([]);
		mock.method(db, 'query', bd.query);
		const envio = mock.method(TelegramService, 'notifyAttendance', async () => true);
		const res = await escanear();
		assert.equal(res.json.data.asistencia.tutores_por_avisar, 0);
		assert.equal(envio.mock.callCount(), 0);
	});
});

describe('notifyTutors', () => {
	test('el tope por envío es de 3 s', () => {
		assert.equal(SEND_TIMEOUT_MS, 3000);
	});

	test('un envío que no termina a tiempo cuenta como no enviado; los demás sí', async () => {
		const bd = bdCon(TUTORES);
		mock.method(db, 'query', bd.query);
		mock.method(TelegramService, 'notifyAttendance', chatId => (chatId === '111' ? new Promise(() => {}) : Promise.resolve(true)));
		const inicio = Date.now();
		const enviados = await notifyTutors({ id: 9 }, 'Alumno', TUTORES, { timeoutMs: 50 });
		assert.equal(enviados, 1);
		assert.ok(Date.now() - inicio < 1000);
		assert.deepEqual(marcas(bd).map(c => c.params), [[9]]);
	});

	test('si todos vencen, no se marca', async () => {
		const bd = bdCon(TUTORES);
		mock.method(db, 'query', bd.query);
		mock.method(TelegramService, 'notifyAttendance', () => new Promise(() => {}));
		assert.equal(await notifyTutors({ id: 9 }, 'Alumno', TUTORES, { timeoutMs: 20 }), 0);
		assert.equal(marcas(bd).length, 0);
	});
});

describe('con el cliente real de Telegram (sin red)', () => {
	test('si Telegram falla (red caída o respuesta rara), el escaneo responde 201 y no se marca', async () => {
		const { createTelegramClient } = await import('../src/modules/notificaciones/telegram.service.js');
		const bd = bdCon(TUTORES);
		mock.method(db, 'query', bd.query);
		mock.method(logger, 'error', () => {});
		const rechazos = [];
		const alRechazo = reason => rechazos.push(reason);
		process.on('unhandledRejection', alRechazo);
		try {
			for (const fetchImpl of [
				async () => { throw new TypeError('fetch failed'); },
				async () => ({ status: 502, json: async () => { throw new SyntaxError('no es JSON'); } }),
			]) {
				TelegramService.useBot(createTelegramClient('123456:prueba', { polling: false, fetchImpl }));
				const res = await escanear();
				assert.equal(res.status, 201, res.text);
				await pendingTutorNotices();
			}
			assert.equal(marcas(bd).length, 0);
			assert.deepEqual(rechazos, []);
		} finally {
			process.off('unhandledRejection', alRechazo);
			TelegramService.useBot(null);
		}
	});
});
