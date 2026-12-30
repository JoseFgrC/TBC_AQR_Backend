import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import app from '../src/app.js';

// Una ruta inexistente de la API responde 404 en JSON (nunca la página de la app ni HTML de Express).
test('GET /api/no-existe -> 404 JSON', async () => {
	const res = await inject(app, { url: '/api/no-existe' });
	assert.equal(res.status, 404);
	assert.match(res.headers['content-type'], /application\/json/);
	assert.equal(res.json.success, false);
	assert.equal(res.json.message, 'Ruta no encontrada');
});
