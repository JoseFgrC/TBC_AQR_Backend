import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	MAX_ATTEMPTS, adminLinkCode, createLinkCode, createRecoveryCode, hashCode, isRecoveryCode, isUsable, sameHash,
} from '../src/modules/auth/recuperacion.logic.js';

test('el código de recuperación siempre son 6 dígitos (también los que empiezan con 0)', () => {
	for (let i = 0; i < 2000; i++) assert.match(createRecoveryCode(), /^\d{6}$/);
	assert.equal(isRecoveryCode('012345'), true);
	for (const value of ['12345', '1234567', '12a456', ' 123456', 123456, null]) assert.equal(isRecoveryCode(value), false);
});

test('se guarda un HMAC de 64 hex que no contiene el código', () => {
	const hash = hashCode('123456');
	assert.match(hash, /^[0-9a-f]{64}$/);
	assert.ok(!hash.includes('123456'));
	assert.equal(hash, hashCode('123456'));
	assert.notEqual(hash, hashCode('123457'));
});

test('sameHash compara en tiempo constante y rechaza valores mal formados', () => {
	assert.equal(sameHash(hashCode('111111'), hashCode('111111')), true);
	assert.equal(sameHash(hashCode('111111'), hashCode('222222')), false);
	assert.equal(sameHash(hashCode('111111'), 'abc'), false);
	assert.equal(sameHash(undefined, hashCode('111111')), false);
});

test('el bot separa los enlaces de cuentas (adm_) de los de padres', () => {
	const codigo = createLinkCode();
	assert.equal(adminLinkCode(`adm_${codigo}`), codigo);
	assert.equal(adminLinkCode(codigo.startsWith('adm_') ? 'x' : codigo), null);
	assert.equal(adminLinkCode(undefined), null);
	assert.equal(adminLinkCode('adm_'), '');
	// Telegram solo acepta [A-Za-z0-9_-] y hasta 64 caracteres en ?start=
	assert.match(`adm_${codigo}`, /^[A-Za-z0-9_-]{1,64}$/);
});

test('isUsable: vencido o con más intentos que el máximo no sirve', () => {
	assert.equal(isUsable(null), false);
	assert.equal(isUsable({ intentos: 1, vencido: 0 }), true);
	assert.equal(isUsable({ intentos: MAX_ATTEMPTS, vencido: 0 }), true);
	assert.equal(isUsable({ intentos: MAX_ATTEMPTS + 1, vencido: 0 }), false);
	assert.equal(isUsable({ intentos: 1, vencido: 1 }), false);
});
