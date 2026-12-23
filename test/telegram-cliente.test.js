import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';

// Cliente propio de la Bot API (fetch de Node, sin node-telegram-bot-api, AUDITORIA.md B20).
// Sin red: un Telegram falso con la misma regla de getUpdates (lo menor que offset queda confirmado
// y no se vuelve a entregar).
const { default: TelegramService, createTelegramClient, TIEMPOS } = await import('../src/modules/notificaciones/telegram.service.js');
const { logger } = await import('../src/utils/logger.js');

const TOKEN = '1234567890:AAH-token_de_prueba_secreto_0123456789';
const respuesta = (body, status = 200) => ({ status, json: async () => body });
const esperar = ms => new Promise(resolve => setTimeout(resolve, ms));
// sleep que se queda esperando hasta stopPolling (así el bucle no da vueltas en la prueba).
const sleepHastaParar = esperas => (ms, signal) => {
	esperas.push(ms);
	return signal ? new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })) : Promise.resolve();
};
const crearLog = () => {
	const lineas = [];
	return { lineas, error: (...partes) => lineas.push(partes.join(' ')), info() {}, warn() {} };
};

const telegramFalso = updates => {
	const estado = { pendientes: [...updates], eventos: [], enviados: [] };
	estado.fetch = async (url, { body, signal }) => {
		const metodo = url.split('/').at(-1);
		const params = JSON.parse(body);
		if (metodo === 'getUpdates') {
			estado.pendientes = estado.pendientes.filter(u => u.update_id >= (params.offset ?? 0));
			estado.eventos.push(`getUpdates offset=${params.offset}`);
			const lote = estado.pendientes.slice(0, params.limit ?? 100);
			if (lote.length || params.timeout === 0) return respuesta({ ok: true, result: lote });
			return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
		}
		if (metodo === 'sendMessage') {
			estado.enviados.push(params);
			return respuesta({ ok: true, result: { message_id: estado.enviados.length } });
		}
		if (metodo === 'getMe') return respuesta({ ok: true, result: { username: 'aqr_pruebas_bot' } });
		throw new Error(`método inesperado ${metodo}`);
	};
	return estado;
};
const start = (updateId, texto = '/start codigo-1') => ({ update_id: updateId, message: { chat: { id: 555, type: 'private' }, text: texto } });

afterEach(() => {
	mock.restoreAll();
	TelegramService.useBot(null);
});

describe('/start reenviado al reiniciar', () => {
	test('se confirma antes de atenderlo: el proceso nuevo no lo vuelve a procesar ni responde dos veces', async () => {
		mock.method(logger, 'error', () => {});
		const telegram = telegramFalso([start(41)]);
		let vinculaciones = 0;
		const handler = async chatId => {
			vinculaciones += 1;
			telegram.eventos.push('atendido');
			await TelegramService.notify(chatId, 'Listo ✅');
		};

		// Proceso 1: recibe el /start, lo confirma, lo atiende y se apaga (pm2 reload).
		const primero = createTelegramClient(TOKEN, { fetchImpl: telegram.fetch });
		TelegramService.useBot(primero);
		TelegramService.onStart(handler);
		await esperar(50);
		await primero.stopPolling();
		assert.deepEqual(telegram.eventos.slice(0, 2), ['getUpdates offset=0', 'getUpdates offset=42']);
		assert.ok(telegram.eventos.indexOf('atendido') > 1, 'se atendió antes de confirmarlo');

		// Proceso 2: arranca con offset 0, como tras un reinicio. Telegram ya no lo entrega.
		const segundo = createTelegramClient(TOKEN, { fetchImpl: telegram.fetch });
		TelegramService.useBot(segundo);
		TelegramService.onStart(handler);
		await esperar(50);
		await segundo.stopPolling();

		assert.equal(vinculaciones, 1);
		assert.equal(telegram.enviados.length, 1);
	});

	test('si el proceso se cae al confirmar, no se atendió: el proceso nuevo lo atiende una sola vez', async () => {
		mock.method(logger, 'error', () => {});
		const telegram = telegramFalso([start(41)]);
		let vinculaciones = 0;
		const handler = async () => { vinculaciones += 1; };
		// Proceso 1: la confirmación nunca llega (se apaga en ese momento).
		const caido = createTelegramClient(TOKEN, {
			log: crearLog(), sleep: sleepHastaParar([]),
			fetchImpl: (url, opciones) => (JSON.parse(opciones.body).timeout === 0
				? new Promise((_, reject) => opciones.signal.addEventListener('abort', () => reject(opciones.signal.reason), { once: true }))
				: telegram.fetch(url, opciones)),
		});
		TelegramService.useBot(caido);
		TelegramService.onStart(handler);
		await esperar(50);
		await caido.stopPolling();
		assert.equal(vinculaciones, 0);
		// Proceso 2: Telegram lo reenvía (no se confirmó) y se atiende una vez.
		const nuevo = createTelegramClient(TOKEN, { fetchImpl: telegram.fetch });
		TelegramService.useBot(nuevo);
		TelegramService.onStart(handler);
		await esperar(50);
		await nuevo.stopPolling();
		assert.equal(vinculaciones, 1);
	});

	test('un update con update_id ya confirmado se ignora', async () => {
		const telegram = telegramFalso([start(7), start(8, '/start otro')]);
		const vistos = [];
		const bot = createTelegramClient(TOKEN, { fetchImpl: telegram.fetch });
		bot.onText(/^\/start (\S+)$/, (_mensaje, match) => vistos.push(match[1]));
		await esperar(50);
		// Telegram (mal) vuelve a entregar el 7: ya quedó atrás del offset.
		telegram.pendientes.push(start(7));
		await esperar(50);
		await bot.stopPolling();
		assert.deepEqual(vistos, ['codigo-1', 'otro']);
	});
});

describe('errores de Telegram', () => {
	test('429 con retry_after corto: espera lo que pide Telegram y reintenta una vez', async () => {
		const esperas = [];
		let intentos = 0;
		const bot = createTelegramClient(TOKEN, {
			polling: false, sleep: async ms => { esperas.push(ms); },
			fetchImpl: async () => (++intentos === 1
				? respuesta({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 2', parameters: { retry_after: 2 } }, 429)
				: respuesta({ ok: true, result: { message_id: 1 } })),
		});
		assert.deepEqual(await bot.sendMessage('1', 'hola'), { message_id: 1 });
		assert.deepEqual(esperas, [2000]);
		assert.equal(intentos, 2);
	});

	test('429 con retry_after largo: no espera; falla como error temporal (el scheduler reintenta)', async () => {
		mock.method(logger, 'error', () => {});
		const esperas = [];
		let intentos = 0;
		TelegramService.useBot(createTelegramClient(TOKEN, {
			polling: false, sleep: async ms => { esperas.push(ms); },
			fetchImpl: async () => { intentos++; return respuesta({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 40', parameters: { retry_after: 40 } }, 429); },
		}));
		assert.deepEqual(await TelegramService.deliver('1', 'hola'), { ok: false, permanent: false });
		assert.deepEqual(esperas, []);
		assert.equal(intentos, 1);
	});

	test('409 (otro proceso con el mismo token): una línea clara en el log y espera 60 s, sin ciclo', async () => {
		const esperas = [];
		const log = crearLog();
		let llamadas = 0;
		const bot = createTelegramClient(TOKEN, {
			log, sleep: sleepHastaParar(esperas),
			fetchImpl: async () => { llamadas++; return respuesta({ ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running' }, 409); },
		});
		bot.onText(/^\/start$/, () => {});
		await esperar(50);
		await bot.stopPolling();
		assert.equal(llamadas, 1);
		assert.deepEqual(esperas, [TIEMPOS.esperaConflictoMs]);
		assert.equal(log.lineas.length, 1);
		assert.match(log.lineas[0], /409: otro proceso escucha al bot con el mismo token/);
	});

	test('token inválido (401/404): una línea clara y espera 60 s, sin llenar el log', async () => {
		for (const [status, description] of [[401, 'Unauthorized'], [404, 'Not Found']]) {
			const esperas = [];
			const log = crearLog();
			const bot = createTelegramClient(TOKEN, { log, sleep: sleepHastaParar(esperas), fetchImpl: async () => respuesta({ ok: false, error_code: status, description }, status) });
			bot.onText(/^\/start$/, () => {});
			await esperar(30);
			await bot.stopPolling();
			assert.deepEqual(esperas, [TIEMPOS.esperaConflictoMs], String(status));
			assert.equal(log.lineas.length, 1);
			assert.match(log.lineas[0], /token.*TELEGRAM_BOT_TOKEN/);
			assert.ok(!log.lineas[0].includes(TOKEN));
		}
	});

	test('respuesta que no es JSON o sin ok: error temporal, sin tronar y sin copiar la respuesta al log', async () => {
		const errores = [];
		mock.method(logger, 'error', (...partes) => errores.push(partes.join(' ')));
		for (const res of [
			{ status: 502, json: async () => { throw new SyntaxError('Unexpected token < in JSON: <html>PAGINA-DE-PROXY</html>'); } },
			respuesta({ resultado: 'PAGINA-DE-PROXY' }),
			respuesta('PAGINA-DE-PROXY'),
		]) {
			TelegramService.useBot(createTelegramClient(TOKEN, { polling: false, fetchImpl: async () => res }));
			assert.deepEqual(await TelegramService.deliver('1', 'hola'), { ok: false, permanent: false });
		}
		assert.equal(errores.length, 3);
		for (const linea of errores) {
			assert.match(linea, /Respuesta inesperada de Telegram \(HTTP \d+\)/);
			assert.doesNotMatch(linea, /PAGINA-DE-PROXY/);
		}
	});

	test('ok: false de la API: 403 sigue siendo permanente (bloqueó el bot); otros 400 son temporales', async () => {
		mock.method(logger, 'error', () => {});
		const con = (status, description) => createTelegramClient(TOKEN, { polling: false, fetchImpl: async () => respuesta({ ok: false, error_code: status, description }, status) });
		TelegramService.useBot(con(403, 'Forbidden: bot was blocked by the user'));
		assert.deepEqual(await TelegramService.deliver('1', 'hola'), { ok: false, permanent: true });
		TelegramService.useBot(con(400, 'Bad Request: message is too long'));
		assert.deepEqual(await TelegramService.deliver('1', 'hola'), { ok: false, permanent: false });
	});

	test('el token nunca sale en el log, aunque el error traiga la URL completa', async () => {
		const errores = [];
		mock.method(logger, 'error', (...partes) => errores.push(partes.join(' ')));
		const falla = async url => { throw new TypeError(`fetch failed: ${url}`); };
		TelegramService.useBot(createTelegramClient(TOKEN, { polling: false, fetchImpl: falla }));
		await TelegramService.deliver('1', 'hola');
		const log = crearLog();
		const bot = createTelegramClient(TOKEN, { fetchImpl: falla, log, sleep: sleepHastaParar([]) });
		bot.onText(/^\/start$/, () => {});
		await esperar(30);
		await bot.stopPolling();
		const todo = [...errores, ...log.lineas].join('\n');
		assert.equal(errores.length + log.lineas.length, 2, todo);
		assert.ok(!todo.includes(TOKEN) && !todo.includes('AAH-token'), todo);
		assert.match(todo, /bot<token>\/sendMessage/);
	});
});

describe('apagado y getMe', () => {
	test('stopPolling corta el long-poll en curso de inmediato', async () => {
		const telegram = telegramFalso([]);
		const bot = createTelegramClient(TOKEN, { fetchImpl: telegram.fetch });
		bot.onText(/^\/start$/, () => {});
		await esperar(20);
		assert.equal(bot.isPolling(), true);
		const inicio = Date.now();
		await bot.stopPolling();
		assert.ok(Date.now() - inicio < 200);
		assert.equal(bot.isPolling(), false);
	});

	test('sin polling (scripts, segunda instancia) registrar /start no se pone a escuchar', async () => {
		let llamadas = 0;
		const bot = createTelegramClient(TOKEN, { polling: false, fetchImpl: async () => { llamadas++; return respuesta({ ok: true, result: [] }); } });
		bot.onText(/^\/start$/, () => {});
		await esperar(20);
		assert.equal(bot.isPolling(), false);
		assert.equal(llamadas, 0);
	});

	test('getMe se pide una sola vez y se guarda en memoria', async () => {
		const telegram = telegramFalso([]);
		let getMe = 0;
		TelegramService.useBot(createTelegramClient(TOKEN, { polling: false, fetchImpl: async (url, opciones) => { if (url.endsWith('/getMe')) getMe++; return telegram.fetch(url, opciones); } }));
		assert.equal(await TelegramService.username(), 'aqr_pruebas_bot');
		assert.equal(await TelegramService.username(), 'aqr_pruebas_bot');
		assert.equal(getMe, 1);
	});

	test('/start con un código de más de 64 caracteres (límite de Telegram) se ignora', async () => {
		const telegram = telegramFalso([start(1, `/start ${'x'.repeat(65)}`), start(2, `/start ${'y'.repeat(64)}`)]);
		const vistos = [];
		const bot = createTelegramClient(TOKEN, { fetchImpl: telegram.fetch });
		TelegramService.useBot(bot);
		TelegramService.onStart(async (_chatId, codigo) => { vistos.push(codigo.length); });
		await esperar(50);
		await bot.stopPolling();
		assert.deepEqual(vistos, [64]);
	});
});
