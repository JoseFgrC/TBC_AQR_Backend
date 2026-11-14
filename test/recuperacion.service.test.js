import './setup.js';
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecuperacionService, INVALID_CODE_MESSAGE, PASSWORD_CHANGED_TEXT } from '../src/modules/auth/recuperacion.service.js';
import { hashCode, MAX_ATTEMPTS } from '../src/modules/auth/recuperacion.logic.js';
import { createClock, createFakeRepo, createFakeTelegram, lastCode } from './fakes.js';

let clock, repo, telegram, service;
const hash = async password => `hash(${password})`;
const DIRECTORA = 'directora@escuela.test';
const directora = () => repo.cuentas[0];
const wrong = code => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
const rejects = promise => assert.rejects(promise, { statusCode: 400, message: INVALID_CODE_MESSAGE });

beforeEach(() => {
	clock = createClock();
	repo = createFakeRepo(clock);
	telegram = createFakeTelegram();
	service = createRecuperacionService({ repo, telegram, hash, checkPassword: async (plain, stored) => stored === `hash(${plain})` || (stored === 'original' && plain === 'Actual123') });
});

describe('pedir el código', () => {
	test('a una directora activa con Telegram le llega un código de 6 dígitos; se guarda solo el hash', async () => {
		await service.request(DIRECTORA);
		assert.equal(telegram.sent.length, 1);
		assert.equal(telegram.sent[0].chatId, '900111');
		const code = lastCode(telegram);
		assert.match(code, /^\d{6}$/);
		const row = repo.codigos.get('1:recuperar_password');
		assert.equal(row.codigo_hash, hashCode(code));
		assert.ok(!JSON.stringify(row).includes(code));
	});

	for (const [caso, email] of [
		['correo que no existe', 'nadie@escuela.test'],
		['directora sin Telegram', 'sintelegram@escuela.test'],
		['cuenta de escáner', 'entrada@escuela.test'],
		['directora desactivada', 'inactiva@escuela.test'],
	]) {
		test(`${caso}: no se genera ni se envía nada`, async () => {
			assert.equal(await service.request(email), undefined);
			assert.equal(telegram.sent.length, 0);
			assert.equal(repo.codigos.size, 0);
		});
	}

	test('sin bot configurado no se genera código', async () => {
		telegram.enabled = false;
		await service.request(DIRECTORA);
		assert.equal(repo.codigos.size, 0);
	});

	test('pedir uno nuevo anula el anterior', async () => {
		await service.request(DIRECTORA);
		const first = lastCode(telegram);
		await service.request(DIRECTORA);
		const second = lastCode(telegram);
		if (first === second) return; // 1 en un millón: mismo código, nada que probar
		await rejects(service.confirm({ email: DIRECTORA, codigo: first, password: 'NuevaClave123' }));
		await service.confirm({ email: DIRECTORA, codigo: second, password: 'NuevaClave123' });
		assert.equal(directora().password_hash, 'hash(NuevaClave123)');
	});
});

describe('confirmar el código', () => {
	test('el correcto cambia la contraseña, borra el código y avisa por Telegram', async () => {
		await service.request(DIRECTORA);
		await service.confirm({ email: DIRECTORA, codigo: lastCode(telegram), password: 'NuevaClave123' });
		assert.equal(directora().password_hash, 'hash(NuevaClave123)');
		assert.equal(repo.codigos.size, 0);
		assert.deepEqual(telegram.sent.at(-1), { chatId: '900111', text: PASSWORD_CHANGED_TEXT });
	});

	test('sirve una sola vez', async () => {
		await service.request(DIRECTORA);
		const code = lastCode(telegram);
		await service.confirm({ email: DIRECTORA, codigo: code, password: 'NuevaClave123' });
		await rejects(service.confirm({ email: DIRECTORA, codigo: code, password: 'OtraClave456' }));
		assert.equal(directora().password_hash, 'hash(NuevaClave123)');
	});

	test('dos confirmaciones simultáneas con el código correcto: solo una cambia la contraseña', async () => {
		await service.request(DIRECTORA);
		const code = lastCode(telegram);
		const results = await Promise.allSettled([
			service.confirm({ email: DIRECTORA, codigo: code, password: 'PrimeraClave1' }),
			service.confirm({ email: DIRECTORA, codigo: code, password: 'SegundaClave2' }),
		]);
		assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
	});

	test('vence a los 10 minutos', async () => {
		await service.request(DIRECTORA);
		const code = lastCode(telegram);
		clock.advance(10);
		await rejects(service.confirm({ email: DIRECTORA, codigo: code, password: 'NuevaClave123' }));
		assert.equal(directora().password_hash, 'original');
	});

	test('a los 9 minutos todavía sirve', async () => {
		await service.request(DIRECTORA);
		clock.advance(9);
		await service.confirm({ email: DIRECTORA, codigo: lastCode(telegram), password: 'NuevaClave123' });
		assert.equal(directora().password_hash, 'hash(NuevaClave123)');
	});

	test(`tras ${MAX_ATTEMPTS} intentos fallidos se invalida, aunque después llegue el correcto`, async () => {
		await service.request(DIRECTORA);
		const code = lastCode(telegram);
		for (let i = 0; i < MAX_ATTEMPTS; i++) await rejects(service.confirm({ email: DIRECTORA, codigo: wrong(code), password: 'NuevaClave123' }));
		await rejects(service.confirm({ email: DIRECTORA, codigo: code, password: 'NuevaClave123' }));
		assert.equal(directora().password_hash, 'original');
	});

	test(`con ${MAX_ATTEMPTS - 1} fallos el correcto aún sirve (el quinto intento cuenta)`, async () => {
		await service.request(DIRECTORA);
		const code = lastCode(telegram);
		for (let i = 0; i < MAX_ATTEMPTS - 1; i++) await rejects(service.confirm({ email: DIRECTORA, codigo: wrong(code), password: 'x' }));
		await service.confirm({ email: DIRECTORA, codigo: code, password: 'NuevaClave123' });
		assert.equal(directora().password_hash, 'hash(NuevaClave123)');
	});

	test('un código mal formado no gasta intentos', async () => {
		await service.request(DIRECTORA);
		await rejects(service.confirm({ email: DIRECTORA, codigo: '12', password: 'NuevaClave123' }));
		assert.equal(repo.codigos.get('1:recuperar_password').intentos, 0);
	});

	test('correo inexistente, escáner o sin código: mismo error que un código incorrecto', async () => {
		for (const email of ['nadie@escuela.test', 'entrada@escuela.test', 'sintelegram@escuela.test', DIRECTORA]) {
			await rejects(service.confirm({ email, codigo: '123456', password: 'NuevaClave123' }));
		}
	});

	test('si Telegram falla al avisar, la contraseña igual queda cambiada', async () => {
		await service.request(DIRECTORA);
		const code = lastCode(telegram);
		telegram.fail = true;
		await service.confirm({ email: DIRECTORA, codigo: code, password: 'NuevaClave123' });
		assert.equal(directora().password_hash, 'hash(NuevaClave123)');
	});
});

describe('cambio desde Mi cuenta (passwordChanged)', () => {
	test('avisa por Telegram y anula un código de recuperación pendiente', async () => {
		await service.request(DIRECTORA);
		await service.passwordChanged(1);
		assert.equal(repo.codigos.size, 0);
		assert.equal(telegram.sent.at(-1).text, PASSWORD_CHANGED_TEXT);
	});

	test('sin Telegram no envía nada; con Telegram caído no lanza', async () => {
		await service.passwordChanged(2);
		assert.equal(telegram.sent.length, 0);
		telegram.fail = true;
		await assert.doesNotReject(service.passwordChanged(1));
	});
});

describe('vincular Telegram', () => {
	const linkCode = url => url.match(/start=adm_([A-Za-z0-9_-]+)$/)[1];

	test('genera t.me/<bot>?start=adm_<código> con QR; el código vence a los 15 min', async () => {
		const enlace = await service.createLink(2, 'Actual123');
		assert.match(enlace.url, /^https:\/\/t\.me\/aqr_prueba_bot\?start=adm_[A-Za-z0-9_-]{22}$/);
		assert.match(enlace.qrDataUrl, /^data:image\/png;base64,/);
		assert.equal(repo.codigos.get('2:vincular_telegram').codigo_hash, hashCode(linkCode(enlace.url)));
		clock.advance(15);
		assert.equal(await service.linkByCode(linkCode(enlace.url), '777'), null);
	});

	test('guarda el chat_id, responde con el nombre y sirve una sola vez', async () => {
		const code = linkCode((await service.createLink(2, 'Actual123')).url);
		assert.deepEqual(await service.linkByCode(code, '777'), { nombre: 'Directora Sin Telegram' });
		assert.equal(repo.cuentas[1].telegram_chat_id, '777');
		assert.equal(await service.linkByCode(code, '888'), null);
		assert.equal(repo.cuentas[1].telegram_chat_id, '777');
	});

	test('generar otro enlace anula el anterior', async () => {
		const first = linkCode((await service.createLink(2, 'Actual123')).url);
		await service.createLink(2, 'Actual123');
		assert.equal(await service.linkByCode(first, '777'), null);
	});

	test('pide la contraseña actual (con solo una sesión robada no se puede vincular otro Telegram)', async () => {
		await assert.rejects(service.createLink(2, 'equivocada'), { statusCode: 400, message: 'La contraseña actual no es correcta' });
		assert.equal(repo.codigos.size, 0);
	});

	test('si ya tenía otro Telegram, se avisa al chat anterior', async () => {
		const code = linkCode((await service.createLink(1, 'Actual123')).url);
		await service.linkByCode(code, '777');
		assert.equal(directora().telegram_chat_id, '777');
		assert.equal(telegram.sent.at(-1).chatId, '900111');
		assert.match(telegram.sent.at(-1).text, /Se vinculó otro Telegram/);
	});

	test('un chat ya vinculado a otra cuenta da ER_DUP_ENTRY', async () => {
		const code = linkCode((await service.createLink(2, 'Actual123')).url);
		await assert.rejects(service.linkByCode(code, '900111'), { code: 'ER_DUP_ENTRY' });
	});

	test('el estado refleja si está vinculado', async () => {
		assert.deepEqual(await service.telegramStatus(1), { vinculado: true, vinculado_en: 'antes' });
		assert.deepEqual(await service.telegramStatus(2), { vinculado: false, vinculado_en: null });
	});

	test('desvincular quita el chat, anula los códigos y avisa al chat anterior', async () => {
		await service.request(DIRECTORA);
		await service.unlink(1);
		assert.equal(directora().telegram_chat_id, null);
		assert.equal(repo.codigos.size, 0);
		assert.equal(telegram.sent.at(-1).chatId, '900111');
		assert.match(telegram.sent.at(-1).text, /Se desvinculó/);
	});
});

test('en los logs nunca aparecen el código ni el chat_id', async t => {
	const logged = [];
	for (const method of ['log', 'info', 'warn', 'error']) t.mock.method(console, method, (...args) => logged.push(args.map(String).join(' ')));
	let code;
	// Envío fallido: el servicio registra una advertencia.
	telegram.notify = async (_chatId, text) => { code = text.match(/\d{6}/)[0]; return false; };
	await service.request(DIRECTORA);
	telegram.notify = async () => { throw new Error('ETELEGRAM: 502'); };
	await service.passwordChanged(1);
	t.mock.restoreAll();
	assert.match(code, /^\d{6}$/);
	assert.ok(logged.length >= 2, 'se registraron las fallas');
	for (const line of logged) {
		assert.ok(!line.includes('900111'), `chat_id en el log: ${line}`);
		assert.ok(!line.includes(code), `código en el log: ${line}`);
	}
});
