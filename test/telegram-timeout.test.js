import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

// Una conexión colgada no debe dejar esperando para siempre (antes frenaba el aviso de "no llegó").
// getUpdates espera en Telegram hasta longPollS: su tope debe ser mayor, o cortaría cada long-poll.
const { createTelegramClient, TIEMPOS } = await import('../src/modules/notificaciones/telegram.service.js');

const TOKEN = '123456:prueba';
const silencio = { error() {}, info() {}, warn() {} };
// fetch que nunca responde: solo termina cuando se aborta la señal (por tope o por stopPolling).
const fetchColgado = registro => (url, { body, signal }) => {
	const inicio = Date.now();
	registro.push({ metodo: url.split('/').at(-1), params: JSON.parse(body), inicio });
	return new Promise((_, reject) => signal.addEventListener('abort', () => {
		registro.at(-1).abortadoEn = Date.now() - inicio;
		reject(signal.reason);
	}, { once: true }));
};

describe('tiempos límite', () => {
	test('valores: sendMessage y getMe 30 s; getUpdates con long-poll de 25 s y tope de 35 s', () => {
		assert.equal(TIEMPOS.peticionMs, 30_000);
		assert.equal(TIEMPOS.longPollS, 25);
		assert.equal(TIEMPOS.getUpdatesMs, 35_000);
		assert.ok(TIEMPOS.getUpdatesMs > TIEMPOS.longPollS * 1000);
	});

	test('sendMessage y getMe se cortan en peticionMs', async () => {
		const registro = [];
		const bot = createTelegramClient(TOKEN, { polling: false, fetchImpl: fetchColgado(registro), log: silencio, tiempos: { ...TIEMPOS, peticionMs: 60 } });
		await assert.rejects(bot.sendMessage('1', 'hola'), { name: 'TimeoutError' });
		await assert.rejects(bot.getMe(), { name: 'TimeoutError' });
		for (const { abortadoEn } of registro) assert.ok(abortadoEn >= 50 && abortadoEn < 1000, `abortó en ${abortadoEn} ms`);
	});

	test('getUpdates pide timeout=longPollS y se corta en getUpdatesMs (no en peticionMs)', async () => {
		const registro = [];
		const bot = createTelegramClient(TOKEN, {
			fetchImpl: fetchColgado(registro), log: silencio,
			sleep: (_ms, signal) => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })),
			tiempos: { ...TIEMPOS, peticionMs: 40, getUpdatesMs: 250 },
		});
		bot.onText(/^\/start$/, () => {});
		await new Promise(resolve => setTimeout(resolve, 400));
		await bot.stopPolling();
		const [primero] = registro;
		assert.equal(primero.metodo, 'getUpdates');
		assert.equal(primero.params.timeout, TIEMPOS.longPollS);
		assert.deepEqual(primero.params.allowed_updates, ['message']);
		assert.ok(primero.abortadoEn >= 240, `abortó en ${primero.abortadoEn} ms`);
	});
});
