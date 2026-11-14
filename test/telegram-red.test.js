import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';

// Redes con IPv6 roto: IPv4 primero y 2 s por intento, y un log de "Telegram polling" que muestre la
// causa real ("EFATAL: AggregateError" sola no sirve para diagnosticar) sin el token.
const { describeTelegramError } = await import('../src/modules/notificaciones/telegram.service.js');
const { FatalError, TelegramError } = createRequire(import.meta.url)('node-telegram-bot-api/src/errors.js');

const TOKEN = '1234567890:AAH-token_de_prueba_secreto_0123456789';

// Lo que llega en polling_error cuando no conecta ni IPv6 ni IPv4: FatalError -> RequestError -> AggregateError.
const errorDeRed = () => {
	const ipv6 = Object.assign(new Error('connect ENETUNREACH 2001:67c:4e8:f004::9:443'), { code: 'ENETUNREACH', syscall: 'connect', address: '2001:67c:4e8:f004::9', port: 443 });
	const ipv4 = Object.assign(new Error('connect ETIMEDOUT 149.154.167.220:443'), { code: 'ETIMEDOUT', syscall: 'connect', address: '149.154.167.220', port: 443 });
	const agregado = Object.assign(new AggregateError([ipv6, ipv4]), { code: 'ETIMEDOUT' });
	const peticion = Object.assign(new Error(`AggregateError (POST https://api.telegram.org/bot${TOKEN}/getUpdates)`), { name: 'RequestError', cause: agregado });
	return new FatalError(peticion);
};

describe('red: IPv4 primero', () => {
	test('cargar Telegram fija ipv4first y 2 s por intento de conexión', () => {
		assert.equal(dns.getDefaultResultOrder(), 'ipv4first');
		assert.equal(net.getDefaultAutoSelectFamilyAttemptTimeout(), 2000);
	});

	test('server.js lo carga antes que cualquier otro módulo (y antes del bot)', () => {
		const primerImport = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8').split('\n').find(linea => linea.startsWith('import '));
		assert.equal(primerImport, "import './src/config/red.js';");
	});
});

describe('describeTelegramError', () => {
	test('EFATAL con AggregateError: muestra cada intento (código, IP y puerto)', () => {
		const texto = describeTelegramError(errorDeRed(), TOKEN);
		assert.match(texto, /^EFATAL: /);
		assert.match(texto, /AggregateError \[ENETUNREACH connect 2001:67c:4e8:f004::9:443, ETIMEDOUT connect 149\.154\.167\.220:443\]/);
	});

	test('el token nunca aparece, ni con el valor exacto ni dentro de una URL', () => {
		const texto = describeTelegramError(errorDeRed(), TOKEN);
		assert.ok(!texto.includes(TOKEN), texto);
		assert.ok(!texto.includes('AAH-token_de_prueba'), texto);
		// Aunque no se pase el token, el patrón bot<id>:<secreto> de las URLs se tacha.
		const sinToken = describeTelegramError(new FatalError(new Error(`fallo en https://api.telegram.org/bot${TOKEN}/sendMessage`)), undefined);
		assert.ok(!sinToken.includes(TOKEN), sinToken);
		assert.match(sinToken, /bot<token>/);
	});

	test('error de la API: código y descripción de Telegram', () => {
		const error = new TelegramError('ETELEGRAM: 409 Conflict', { body: { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' } });
		assert.match(describeTelegramError(error, TOKEN), /Telegram 409: Conflict: terminated by other getUpdates request/);
	});

	test('causa circular o valores raros no rompen el log', () => {
		const a = new Error('a');
		a.cause = a;
		assert.equal(describeTelegramError(a, TOKEN), 'a');
		assert.equal(describeTelegramError('texto suelto', TOKEN), 'texto suelto');
		assert.equal(describeTelegramError(undefined, TOKEN), '');
	});
});
