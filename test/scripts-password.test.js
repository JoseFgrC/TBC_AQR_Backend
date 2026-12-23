import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// La contraseña de crear-admin y restablecer-password no va como argumento (quedaba en el historial
// de bash y se veía en `ps`): se pide sin mostrarla o se lee de la entrada estándar.
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const correr = (script, args, input = '') => spawnSync(process.execPath, [`scripts/${script}`, ...args], {
	cwd: RAIZ, encoding: 'utf8', input, timeout: 10_000, env: { ...process.env, TELEGRAM_BOT_TOKEN: '' },
});

test('crear-admin rechaza la contraseña como argumento', () => {
	const res = correr('crear-admin.js', ['Directora', 'dir@prueba.test', 'ClaveSecreta123']);
	assert.equal(res.status, 1);
	assert.match(res.stderr, /Uso: npm run crear-admin -- "Nombre Completo" correo@escuela.com$/m);
});

test('crear-admin lee la contraseña de la entrada estándar (y la valida antes de tocar la BD)', () => {
	const res = correr('crear-admin.js', ['Directora', 'dir@prueba.test'], 'corta\n');
	assert.equal(res.status, 1);
	assert.match(res.stderr, /password: Mínimo 12 caracteres/);
	assert.doesNotMatch(res.stdout + res.stderr, /corta/);
});

test('restablecer-password rechaza la contraseña como argumento y la lee de la entrada estándar', () => {
	const conArgumento = correr('restablecer-password.js', ['dir@prueba.test', 'ClaveSecreta123']);
	assert.equal(conArgumento.status, 1);
	assert.match(conArgumento.stderr, /Uso: npm run restablecer-password -- correo@escuela.com$/m);
	const res = correr('restablecer-password.js', ['dir@prueba.test'], 'corta\n');
	assert.equal(res.status, 1);
	assert.match(res.stderr, /password: Mínimo 12 caracteres/);
});
