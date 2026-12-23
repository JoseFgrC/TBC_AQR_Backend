import './setup.js';
import { afterEach, before, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A1: un rechazo de Telegram al responder /start ya no tumba el proceso, y en grupos el bot calla.
// Bot simulado: guarda el callback de onText y sendMessage falla como lo haría Telegram (429).
const { default: TelegramService, reiniciarRitmo } = await import('../src/modules/notificaciones/telegram.service.js');
const { default: PadresService } = await import('../src/modules/padres/padres.service.js');
const { default: RecuperacionService } = await import('../src/modules/auth/recuperacion.service.js');
const { logger } = await import('../src/utils/logger.js');

const fakeBot = {
	listeners: [],
	sent: [],
	fail: true,
	onText(regexp, callback) { this.listeners.push({ regexp, callback }); },
	async sendMessage(chatId, text) {
		this.sent.push({ chatId, text });
		if (this.fail) throw Object.assign(new Error('ETELEGRAM: 429 Too Many Requests: retry after 5'), { code: 'ETELEGRAM' });
	},
};
TelegramService.useBot(fakeBot);
const { handleStart } = await import('../src/modules/notificaciones/telegram.bot.js');

// Simula un mensaje entrante como lo entrega el cliente al manejador de onText (sin manejar la promesa).
const recibir = (text, type = 'private', chatId = 555) => {
	for (const { regexp, callback } of fakeBot.listeners) {
		const match = regexp.exec(text);
		if (match) callback({ chat: { id: chatId, type }, text }, match);
	}
};
const esperar = () => new Promise(resolve => setTimeout(resolve, 20));

const rechazos = [];
const alRechazo = reason => rechazos.push(reason);
before(() => {
	process.on('unhandledRejection', alRechazo);
	mock.method(logger, 'error', () => {});
	mock.method(logger, 'info', () => {});
});
// reiniciarRitmo: cada prueba empieza sin turnos de envío pendientes (1 mensaje por segundo por chat).
afterEach(() => { fakeBot.sent.length = 0; fakeBot.fail = true; rechazos.length = 0; reiniciarRitmo(); });

describe('/start con Telegram rechazando las respuestas', () => {
	test('el handler queda registrado en el bot', () => {
		assert.equal(fakeBot.listeners.length, 1);
	});

	test('/start sin código: Telegram rechaza y no hay unhandledRejection', async () => {
		recibir('/start');
		await esperar();
		assert.equal(fakeBot.sent.length, 1);
		assert.deepEqual(rechazos, []);
	});

	test('/start con código de padre válido, inválido o con error de BD: sin unhandledRejection', async t => {
		const vincular = t.mock.method(PadresService, 'linkByCode', async codigo => {
			if (codigo === 'valido') return { nombre: 'Tutor de Prueba', alumnos: ['Alumno de Prueba'] };
			if (codigo === 'falla') throw Object.assign(new Error('BD caída'), { code: 'ECONNREFUSED' });
			if (codigo === 'duplicado') throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
			return null;
		});
		// Cuatro tutores distintos (un chat cada uno): las respuestas no esperan el turno de 1 s por chat.
		['valido', 'invalido', 'falla', 'duplicado'].forEach((codigo, i) => recibir(`/start ${codigo}`, 'private', 600 + i));
		await esperar();
		assert.equal(vincular.mock.callCount(), 4);
		assert.equal(fakeBot.sent.length, 4);
		assert.deepEqual(rechazos, []);
	});

	test('/start adm_<código> de la directora: sin unhandledRejection', async t => {
		t.mock.method(RecuperacionService, 'linkByCode', async () => ({ nombre: 'Directora de Prueba' }));
		recibir('/start adm_abc');
		await esperar();
		assert.equal(fakeBot.sent.length, 1);
		assert.deepEqual(rechazos, []);
	});

	test('si el propio handler lanza, el error se atrapa', async t => {
		t.mock.method(TelegramService, 'notify', async () => { throw new Error('inesperado'); });
		recibir('/start');
		await esperar();
		assert.deepEqual(rechazos, []);
	});

	test('handleStart nunca rechaza aunque Telegram falle', async () => {
		assert.equal(await handleStart('555', undefined), false);
	});
});

describe('/start fuera de chats privados', () => {
	for (const tipo of ['group', 'supergroup', 'channel']) {
		test(`en un ${tipo} se ignora sin responder ni consultar la BD`, async t => {
			const padres = t.mock.method(PadresService, 'linkByCode', async () => null);
			const directora = t.mock.method(RecuperacionService, 'linkByCode', async () => null);
			for (const texto of ['/start', '/start codigo', '/start adm_codigo', '/start@aqr_bot']) recibir(texto, tipo, -100123);
			await esperar();
			assert.equal(fakeBot.sent.length, 0);
			assert.equal(padres.mock.callCount() + directora.mock.callCount(), 0);
		});
	}
});

describe('manejadores del proceso (server.js)', () => {
	const RAIZ = fileURLToPath(new URL('..', import.meta.url));
	const correr = codigo => spawnSync(process.execPath, ['--input-type=module', '-e', codigo], { cwd: RAIZ, encoding: 'utf8', timeout: 10_000 });

	test('unhandledRejection se registra y el proceso sigue vivo', () => {
		const res = correr(`
			import { installProcessHandlers } from './src/utils/process-handlers.js';
			installProcessHandlers();
			Promise.reject(new Error('ETELEGRAM: 429 Too Many Requests'));
			setTimeout(() => { console.log('sigue vivo'); process.exit(0); }, 50);
		`);
		assert.equal(res.status, 0, res.stderr);
		assert.match(res.stdout, /sigue vivo/);
		assert.match(res.stderr, /Promesa rechazada sin manejar.*429/s);
	});

	test('sin los manejadores, el mismo rechazo sí terminaría el proceso (control)', () => {
		const res = correr(`
			Promise.reject(new Error('ETELEGRAM: 429 Too Many Requests'));
			setTimeout(() => { console.log('sigue vivo'); process.exit(0); }, 50);
		`);
		assert.notEqual(res.status, 0);
		assert.doesNotMatch(res.stdout, /sigue vivo/);
	});

	test('uncaughtException se registra y sale con código 1', () => {
		const res = correr(`
			import { installProcessHandlers } from './src/utils/process-handlers.js';
			installProcessHandlers();
			setTimeout(() => { throw new Error('fallo sincrónico'); }, 0);
			setTimeout(() => process.exit(0), 500);
		`);
		assert.equal(res.status, 1);
		assert.match(res.stderr, /Excepción no capturada.*fallo sincrónico/s);
	});
});
