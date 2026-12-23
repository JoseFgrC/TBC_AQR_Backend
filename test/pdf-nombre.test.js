import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// B1: el nombre del PDF por grupo no da 500 ni rompe la cabecera con acentos, guiones o comillas.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { contentDisposition } = await import('../src/utils/content-disposition.js');

afterEach(() => mock.restoreAll());

// Lo mismo que hace el frontend (src/api/client.js, filenameFrom).
const filenameFrom = header => {
	const match = String(header || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
	if (!match) return null;
	try { return decodeURIComponent(match[1]); } catch { return match[1]; }
};

const GRADOS = ['1°A', 'Grupo 1 – A', '3"B', '2º "B"; x', '二年A', 'Ñandú', 'a\\b/c', 'A%20B', "O'Neil (1)"];

describe('contentDisposition', () => {
	for (const grado of GRADOS) {
		test(`grado ${JSON.stringify(grado)}`, () => {
			const nombre = `credenciales-${grado}.pdf`;
			const header = contentDisposition(nombre);
			assert.match(header, /^inline; filename\*=UTF-8''[A-Za-z0-9\-._~%!]+; filename="[\x20-\x7e]+"$/);
			assert.ok(!/[^\x20-\x7e]/.test(header), 'la cabecera debe ser ASCII');
			const fallback = /filename="([^"]*)"/.exec(header)[1];
			assert.ok(!/["\\]/.test(fallback));
			// El frontend recupera el nombre original (con / y \ cambiados por _).
			assert.equal(filenameFrom(header), nombre.replace(/[/\\]/g, '_'));
		});
	}
	test('caracteres de control y saltos de línea no llegan a la cabecera', () => {
		assert.ok(!/[\r\n]/.test(contentDisposition('a\r\nSet-Cookie: x=1.pdf')));
	});
});

// Desde 2026-12-22 el grupo se elige por id_grupo; el nombre del archivo sigue siendo el del grupo.
describe('GET /api/credenciales/lote/pdf?id_grupo=...', () => {
	for (const grado of ['1°A', 'Grupo 1 – A', '3"B']) {
		test(`${grado} -> 200 con PDF`, async () => {
			mock.method(db, 'query', createBd(async sql => (/FROM grupos/.test(sql) && !/JOIN/.test(sql)
				? [[{ nombre: grado }]]
				: [[{ id: 1, nombre: 'Alumno de Prueba', grado, foto_url: null, qr_token: 'token-de-prueba' }]])).query);
			const res = await inject(app, { url: '/api/credenciales/lote/pdf?id_grupo=3', headers: auth('directora'), remoteAddress: nuevaIp() });
			assert.equal(res.status, 200, res.text);
			assert.equal(res.headers['content-type'], 'application/pdf');
			assert.equal(filenameFrom(res.headers['content-disposition']), `credenciales-${grado}.pdf`);
			// Lleva los QR de los alumnos: que no quede en la caché del navegador de una PC compartida.
			assert.equal(res.headers['cache-control'], 'no-store');
		});
	}
});
