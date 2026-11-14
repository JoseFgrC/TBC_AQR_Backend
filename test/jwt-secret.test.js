import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateJwtSecret } from '../src/config/env.js';

// C1: el servidor no arranca nunca sin un JWT_SECRET propio, sin importar NODE_ENV.
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const BUENO = 'x'.repeat(40);
const MALOS = {
	'sin definir': undefined,
	vacío: '',
	'solo espacios': '      ',
	'de 31 caracteres': 'a'.repeat(31),
	'el valor de ejemplo del repositorio': 'cambia-esta-clave-en-produccion',
	'que empieza con "cambia-" aunque sea largo': `cambia-${'z'.repeat(60)}`,
	'que empieza con "Cambia-" en mayúsculas': `Cambia-${'z'.repeat(60)}`,
};

// Carga env.js en un proceso nuevo con exactamente estas variables (sin dotenv ni tu .env).
const cargarEnv = vars => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config/env.js')"], {
	cwd: RAIZ,
	env: { PATH: process.env.PATH, ...vars },
	encoding: 'utf8',
});

describe('validateJwtSecret', () => {
	for (const [nombre, valor] of Object.entries(MALOS)) {
		test(`rechaza un secreto ${nombre}`, () => {
			assert.throws(() => validateJwtSecret(valor), /JWT_SECRET .*openssl rand -base64 48/);
		});
	}
	test('acepta uno de 32 caracteres o más', () => {
		assert.equal(validateJwtSecret('a'.repeat(32)), 'a'.repeat(32));
		assert.equal(validateJwtSecret(` ${BUENO} `), BUENO);
	});
});

describe('arranque', () => {
	for (const nodeEnv of [undefined, 'development', 'production', 'test']) {
		test(`con NODE_ENV=${nodeEnv ?? '(sin definir)'} y sin JWT_SECRET, env.js no carga`, () => {
			const res = cargarEnv(nodeEnv ? { NODE_ENV: nodeEnv } : {});
			assert.notEqual(res.status, 0);
			assert.match(res.stderr, /JWT_SECRET no está definido.*openssl rand -base64 48/);
		});
		test(`con NODE_ENV=${nodeEnv ?? '(sin definir)'} y el secreto de ejemplo, env.js no carga`, () => {
			const res = cargarEnv({ ...(nodeEnv ? { NODE_ENV: nodeEnv } : {}), JWT_SECRET: 'cambia-esta-clave-en-produccion' });
			assert.notEqual(res.status, 0);
			assert.match(res.stderr, /JWT_SECRET/);
		});
	}

	test('con un secreto propio, env.js carga', () => {
		const res = cargarEnv({ JWT_SECRET: BUENO });
		assert.equal(res.status, 0, res.stderr);
	});

	test('server.js termina con el error de JWT_SECRET si el .env no lo tiene', () => {
		// cwd en una carpeta vacía: dotenv no encuentra ningún .env (tampoco el tuyo).
		const vacia = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-sin-env-'));
		try {
			const res = spawnSync(process.execPath, [path.join(RAIZ, 'server.js')], {
				cwd: vacia, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 15_000,
			});
			assert.notEqual(res.status, 0);
			assert.match(res.stderr, /JWT_SECRET no está definido/);
		} finally {
			fs.rmSync(vacia, { recursive: true, force: true });
		}
	});
});
