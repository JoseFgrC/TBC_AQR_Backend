import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createShutdown } from '../src/utils/shutdown.js';

// B10: apagado ordenado con SIGINT/SIGTERM.
const silencioso = { info() {}, error() {} };

describe('createShutdown', () => {
	test('cierra en orden: servidor, scheduler, bot, pendientes y MySQL; sale con 0', async () => {
		const pasos = [];
		let codigo;
		const shutdown = createShutdown({
			server: { close: cb => { pasos.push('server.close'); setTimeout(cb, 5); } },
			db: { end: async () => pasos.push('db.end') },
			stopScheduler: () => pasos.push('scheduler'),
			stopPolling: async () => pasos.push('stopPolling'),
			pending: async () => pasos.push('pendientes'),
			log: silencioso,
			exit: c => { codigo = c; },
		});
		await shutdown('SIGTERM');
		assert.deepEqual(pasos, ['server.close', 'scheduler', 'stopPolling', 'pendientes', 'db.end']);
		assert.equal(codigo, 0);
	});

	test('una segunda señal no repite el apagado', async () => {
		let cierres = 0;
		const shutdown = createShutdown({ server: { close: cb => { cierres += 1; cb(); } }, db: { end: async () => {} }, log: silencioso, exit: () => {} });
		await Promise.all([shutdown('SIGINT'), shutdown('SIGTERM')]);
		assert.equal(cierres, 1);
	});

	test('si un paso falla, los demás se ejecutan igual (el pool se cierra)', async () => {
		let cerrado = false;
		let codigo;
		const shutdown = createShutdown({
			server: { close: cb => cb() },
			db: { end: async () => { cerrado = true; } },
			stopPolling: async () => { throw new Error('Telegram no responde'); },
			log: silencioso,
			exit: c => { codigo = c; },
		});
		await shutdown('SIGINT');
		assert.equal(cerrado, true);
		assert.equal(codigo, 0);
	});

	test('si algo se cuelga, a los timeoutMs corta conexiones y sale con 1', async () => {
		const codigos = [];
		let cortadas = false;
		const shutdown = createShutdown({
			server: { close: () => {}, closeAllConnections: () => { cortadas = true; } },
			db: { end: async () => {} },
			log: silencioso,
			exit: c => codigos.push(c),
			timeoutMs: 30,
		});
		shutdown('SIGTERM');
		await new Promise(resolve => setTimeout(resolve, 80));
		assert.deepEqual(codigos, [1]);
		assert.equal(cortadas, true);
	});
});

describe('server.js', () => {
	test('con SIGTERM se detiene ordenadamente y sale con código 0', async () => {
		const RAIZ = fileURLToPath(new URL('..', import.meta.url));
		// cwd vacío: dotenv no lee tu .env. Sin consultas no toca MySQL, y con TELEGRAM_POLLING=false el token
		// falso (que producción exige) nunca llega a Telegram. Los demás valores también son falsos.
		const vacia = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-apagado-'));
		const hijo = spawn(process.execPath, [path.join(RAIZ, 'server.js')], {
			cwd: vacia,
			env: {
				PATH: process.env.PATH, JWT_SECRET: process.env.JWT_SECRET, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'production',
				DB_USER: 'aqr_app', DB_PASSWORD: 'falsa', PUBLIC_URL: 'https://prueba.invalid', ALLOWED_ORIGINS: 'https://prueba.invalid',
				TELEGRAM_BOT_TOKEN: '1234567890:AAH-token_de_prueba_que_no_existe_000', TELEGRAM_POLLING: 'false',
			},
		});
		let salida = '';
		hijo.stdout.on('data', d => { salida += d; });
		hijo.stderr.on('data', d => { salida += d; });
		try {
			await new Promise((resolve, reject) => {
				const t = setTimeout(() => reject(new Error(`no arrancó: ${salida}`)), 10_000);
				hijo.stdout.on('data', () => { if (salida.includes('API ejecutándose')) { clearTimeout(t); resolve(); } });
			});
			const fin = new Promise(resolve => hijo.on('exit', (code, signal) => resolve({ code, signal })));
			hijo.kill('SIGTERM');
			const { code } = await fin;
			assert.equal(code, 0, salida);
			assert.match(salida, /SIGTERM: apagando/);
			assert.match(salida, /Servidor detenido/);
		} finally {
			hijo.kill('SIGKILL');
			fs.rmSync(vacia, { recursive: true, force: true });
		}
	});
});
