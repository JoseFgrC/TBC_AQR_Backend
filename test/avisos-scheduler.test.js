import './setup.js';
import { beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';

// M5: errores permanentes de Telegram (403, 400 chat not found) desvinculan al tutor y no se
// reintentan; los temporales se reintentan como máximo MAX_TEMPORARY_ATTEMPTS veces.
const { db } = await import('../src/config/db.js');
const { default: TelegramService, isPermanentTelegramError } = await import('../src/modules/notificaciones/telegram.service.js');
const { sendAbsenceNotices, resetAbsenceRetries, MAX_TEMPORARY_ATTEMPTS, startAbsenceScheduler, stopAbsenceScheduler } = await import('../src/modules/asistencias/avisos.scheduler.js');
const { logger } = await import('../src/utils/logger.js');

// Errores con la forma que produce el cliente de Telegram (telegram.service.js).
const telegramError = (status, description) => Object.assign(new Error(`ETELEGRAM: ${status} ${description}`), {
	code: 'ETELEGRAM', response: { statusCode: status, body: { ok: false, error_code: status, description } },
});
const ERRORES = {
	bloqueado: telegramError(403, 'Forbidden: bot was blocked by the user'),
	desactivado: telegramError(403, 'Forbidden: user is deactivated'),
	sinChat: telegramError(400, 'Bad Request: chat not found'),
	saturado: telegramError(429, 'Too Many Requests: retry after 5'),
	caido: telegramError(502, 'Bad Gateway'),
	red: Object.assign(new Error('EFATAL: Error: getaddrinfo EAI_AGAIN api.telegram.org'), { code: 'EFATAL' }),
	otro400: telegramError(400, 'Bad Request: message text is empty'),
};

describe('isPermanentTelegramError', () => {
	for (const nombre of ['bloqueado', 'desactivado', 'sinChat']) {
		test(`${nombre} es permanente`, () => assert.equal(isPermanentTelegramError(ERRORES[nombre]), true));
	}
	for (const nombre of ['saturado', 'caido', 'red', 'otro400']) {
		test(`${nombre} es temporal`, () => assert.equal(isPermanentTelegramError(ERRORES[nombre]), false));
	}
});

// BD en memoria con las reglas de los procedimientos: sp_alumnos_sin_entrada no devuelve alumnos que
// ya tienen reserva en avisos_falta, ni tutores desvinculados.
const FECHA = '2026-11-16';
let estado;
const crearEstado = tutoresPorAlumno => ({
	reservas: new Map(),
	padres: new Map(Object.values(tutoresPorAlumno).flat().map(chat => [chat, { vinculado: true }])),
	tutoresPorAlumno,
	desvinculados: [],
});
const bdQuery = async (sql, params = []) => {
	if (sql.startsWith('CALL sp_alumnos_sin_entrada')) {
		const alumnos = Object.keys(estado.tutoresPorAlumno).map(Number)
			.filter(id => !estado.reservas.has(id))
			.map(id => ({ id, nombre: `Alumno ${id}`, fecha: FECHA, hora_entrada: '13:00' }));
		const tutores = alumnos.flatMap(a => estado.tutoresPorAlumno[a.id]
			.filter(chat => estado.padres.get(chat)?.vinculado)
			.map(chat => ({ id_alumno: a.id, telegram_chat_id: chat })));
		return [[alumnos, tutores, {}]];
	}
	if (sql.startsWith('CALL sp_registrar_aviso_falta')) {
		const nueva = !estado.reservas.has(params[0]);
		if (nueva) estado.reservas.set(params[0], { tutores_notificados: null });
		return [[[{ registrado: nueva ? 1 : 0 }], {}]];
	}
	if (sql.startsWith('DELETE FROM avisos_falta')) { estado.reservas.delete(params[0]); return [{ affectedRows: 1 }]; }
	if (sql.startsWith('CALL sp_marcar_aviso_falta')) { estado.reservas.get(params[0]).tutores_notificados = params[2]; return [[]]; }
	if (sql.startsWith('UPDATE padres SET telegram_chat_id = NULL')) {
		const padre = estado.padres.get(params[0]);
		if (padre) { padre.vinculado = false; estado.desvinculados.push(params[0]); }
		return [{ affectedRows: padre ? 1 : 0 }];
	}
	throw new Error(`consulta inesperada: ${sql}`);
};

// Bot simulado: cada chat responde con lo que diga `respuestas` (true = entregado, o un error).
let respuestas;
let envios;
const fakeBot = {
	async sendMessage(chatId) {
		envios.push(chatId);
		const r = respuestas[chatId];
		if (r === true) return { message_id: 1 };
		throw r;
	},
};

beforeEach(() => {
	resetAbsenceRetries();
	envios = [];
	mock.restoreAll();
	mock.method(db, 'query', bdQuery);
	mock.method(logger, 'error', () => {});
	mock.method(logger, 'warn', () => {});
	mock.method(logger, 'info', () => {});
	TelegramService.useBot(fakeBot);
});

const minutos = async n => { for (let i = 0; i < n; i++) await sendAbsenceNotices(); };

describe('scheduler de "no llegó"', () => {
	test('único tutor bloqueó el bot: un solo intento, se desvincula y no se reintenta en toda la tarde', async () => {
		estado = crearEstado({ 1: ['chat-bloqueado'] });
		respuestas = { 'chat-bloqueado': ERRORES.bloqueado };
		await minutos(30);
		assert.deepEqual(envios, ['chat-bloqueado']);
		assert.deepEqual(estado.desvinculados, ['chat-bloqueado']);
		assert.equal(estado.reservas.get(1).tutores_notificados, 0);
	});

	test('chat not found (400): igual que bloqueado', async () => {
		estado = crearEstado({ 1: ['chat-borrado'] });
		respuestas = { 'chat-borrado': ERRORES.sinChat };
		await minutos(10);
		assert.equal(envios.length, 1);
		assert.deepEqual(estado.desvinculados, ['chat-borrado']);
	});

	test(`Telegram caído (temporal): ${MAX_TEMPORARY_ATTEMPTS} intentos y luego se deja`, async () => {
		estado = crearEstado({ 1: ['chat-a'] });
		respuestas = { 'chat-a': ERRORES.caido };
		await minutos(30);
		assert.equal(envios.length, MAX_TEMPORARY_ATTEMPTS);
		assert.deepEqual(estado.desvinculados, []);
		assert.equal(estado.reservas.get(1).tutores_notificados, 0);
	});

	test('temporal que se recupera al tercer minuto: se envía y se marca', async () => {
		estado = crearEstado({ 1: ['chat-a'] });
		respuestas = { 'chat-a': ERRORES.saturado };
		await minutos(2);
		assert.equal(estado.reservas.has(1), false, 'debe quedar libre para reintentar');
		respuestas['chat-a'] = true;
		await minutos(5);
		assert.equal(envios.length, 3);
		assert.equal(estado.reservas.get(1).tutores_notificados, 1);
	});

	test('un tutor bloqueado y otro con red caída: se desvincula al primero y solo se reintenta el segundo', async () => {
		estado = crearEstado({ 1: ['chat-bloqueado', 'chat-temporal'] });
		respuestas = { 'chat-bloqueado': ERRORES.bloqueado, 'chat-temporal': ERRORES.red };
		await minutos(30);
		assert.equal(envios.filter(c => c === 'chat-bloqueado').length, 1);
		assert.equal(envios.filter(c => c === 'chat-temporal').length, MAX_TEMPORARY_ATTEMPTS);
		assert.deepEqual(estado.desvinculados, ['chat-bloqueado']);
	});

	test('un tutor recibe y otro bloqueó el bot: se marca con 1 y se desvincula al que bloqueó', async () => {
		estado = crearEstado({ 1: ['chat-ok', 'chat-bloqueado'] });
		respuestas = { 'chat-ok': true, 'chat-bloqueado': ERRORES.bloqueado };
		await minutos(5);
		assert.equal(envios.length, 2);
		assert.equal(estado.reservas.get(1).tutores_notificados, 1);
		assert.deepEqual(estado.desvinculados, ['chat-bloqueado']);
	});

	test('los intentos son por alumno: uno con Telegram caído no afecta a otro que sí recibe', async () => {
		estado = crearEstado({ 1: ['chat-caido'], 2: ['chat-ok'] });
		respuestas = { 'chat-caido': ERRORES.caido, 'chat-ok': true };
		await minutos(10);
		assert.equal(envios.filter(c => c === 'chat-ok').length, 1);
		assert.equal(envios.filter(c => c === 'chat-caido').length, MAX_TEMPORARY_ATTEMPTS);
	});

	test('alumno sin tutores: se marca con 0 sin enviar', async () => {
		estado = crearEstado({ 1: [] });
		respuestas = {};
		await minutos(3);
		assert.equal(envios.length, 0);
		assert.equal(estado.reservas.get(1).tutores_notificados, 0);
	});
});

describe('apagado ordenado', () => {
	test('stopAbsenceScheduler espera el aviso que se está enviando (no corta la reserva a la mitad)', async () => {
		estado = crearEstado({ 1: ['chat-lento'] });
		TelegramService.useBot({ async sendMessage() { await new Promise(resolve => setTimeout(resolve, 80)); return { message_id: 1 }; } });
		startAbsenceScheduler();
		await new Promise(resolve => setTimeout(resolve, 10));
		assert.equal(estado.reservas.get(1).tutores_notificados, null, 'el envío aún no termina');
		await stopAbsenceScheduler();
		assert.equal(estado.reservas.get(1).tutores_notificados, 1);
	});
});
