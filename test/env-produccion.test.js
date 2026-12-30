import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProductionEnv } from '../src/config/env.js';

// En producción el backend no debe arrancar "a medias" (con root sin contraseña, fotos y CORS apuntando a
// localhost o sin avisos a padres): falla al inicio con la lista de lo que falta.
const COMPLETO = {
	NODE_ENV: 'production',
	DB_USER: 'aqr_app',
	DB_PASSWORD: 'x'.repeat(20),
	PUBLIC_URL: 'https://escuela.duckdns.org',
	ALLOWED_ORIGINS: 'https://escuela.duckdns.org',
	TELEGRAM_BOT_TOKEN: '1234567890:AAH-token_de_prueba_que_no_existe_000',
};

test('fuera de producción no exige nada', () => {
	assert.doesNotThrow(() => validateProductionEnv({}));
	assert.doesNotThrow(() => validateProductionEnv({ NODE_ENV: 'development' }));
});

test('en producción con todo definido no falla', () => {
	assert.doesNotThrow(() => validateProductionEnv(COMPLETO));
});

test('en producción lista cada variable obligatoria que falta o no sirve', () => {
	const casos = [
		[{ DB_USER: '' }, /DB_USER/],
		[{ DB_USER: 'root' }, /DB_USER/],
		[{ DB_PASSWORD: '' }, /DB_PASSWORD/],
		[{ PUBLIC_URL: '' }, /PUBLIC_URL/],
		[{ PUBLIC_URL: 'http://escuela.duckdns.org' }, /PUBLIC_URL/],
		[{ ALLOWED_ORIGINS: ' ' }, /ALLOWED_ORIGINS/],
		[{ TELEGRAM_BOT_TOKEN: '' }, /TELEGRAM_BOT_TOKEN/],
	];
	for (const [cambio, esperado] of casos) {
		assert.throws(() => validateProductionEnv({ ...COMPLETO, ...cambio }), esperado, JSON.stringify(cambio));
	}
	assert.throws(() => validateProductionEnv({ NODE_ENV: 'production' }),
		error => ['DB_USER', 'DB_PASSWORD', 'PUBLIC_URL', 'ALLOWED_ORIGINS', 'TELEGRAM_BOT_TOKEN'].every(nombre => error.message.includes(nombre)));
});

test('el proceso termina con el mensaje claro y sin mostrar valores', () => {
	const raiz = fileURLToPath(new URL('..', import.meta.url));
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config/env.js')"], {
		cwd: raiz,
		encoding: 'utf8',
		env: { PATH: process.env.PATH, NODE_ENV: 'production', JWT_SECRET: process.env.JWT_SECRET, DB_PASSWORD: 'valor-secreto-no-debe-salir' },
	});
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /producción/);
	assert.match(r.stderr, /TELEGRAM_BOT_TOKEN/);
	assert.doesNotMatch(r.stderr, /valor-secreto-no-debe-salir/);
});

test('deploy/03-backend.sh no deja el token de Telegram vacío (el backend no arrancaría)', () => {
	const script = fs.readFileSync(fileURLToPath(new URL('../deploy/03-backend.sh', import.meta.url)), 'utf8');
	assert.doesNotMatch(script, /env_set TELEGRAM_BOT_TOKEN ''/);
	assert.match(script, /\[\[ -n \$TOKEN_BOT \]\] \|\| fallar/);
});

test('actualizar.sh se detiene ANTES de respaldar y migrar si al .env le falta una variable obligatoria', () => {
	const lib = fileURLToPath(new URL('../deploy/lib.sh', import.meta.url));
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-env-'));
	const archivo = path.join(dir, '.env');
	const correr = contenido => {
		fs.writeFileSync(archivo, contenido);
		try {
			return { codigo: 0, salida: execFileSync('bash', ['-c', 'source "$LIB"; trap - ERR; ENV_FILE="$ARCHIVO"; revisar_env_produccion'],
				{ env: { PATH: process.env.PATH, HOME: dir, LIB: lib, ARCHIVO: archivo }, encoding: 'utf8', stdio: 'pipe' }) };
		} catch (error) { return { codigo: error.status, salida: error.stderr }; }
	};
	try {
		const completo = 'JWT_SECRET=a\nDB_USER=aqr_app\nDB_PASSWORD=b\nPUBLIC_URL=https://x\nALLOWED_ORIGINS=https://x\nTELEGRAM_BOT_TOKEN=c\n';
		assert.equal(correr(completo).codigo, 0);
		const falta = correr(completo.replace('TELEGRAM_BOT_TOKEN=c', 'TELEGRAM_BOT_TOKEN=').replace('DB_PASSWORD=b\n', ''));
		assert.equal(falta.codigo, 1);
		assert.match(falta.salida, /DB_PASSWORD TELEGRAM_BOT_TOKEN/);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
	const actualizar = fs.readFileSync(fileURLToPath(new URL('../deploy/actualizar.sh', import.meta.url)), 'utf8');
	const revision = actualizar.indexOf('revisar_env_produccion');
	assert.ok(revision > 0 && revision < actualizar.indexOf('paso "2/8'));
});
