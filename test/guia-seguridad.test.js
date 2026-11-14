import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { BANDERA_ESCRITURA, problemasDeEntorno } from '../scripts/guia/seguridad.js';

// Los scripts de scripts/guia/ escriben datos de ejemplo: solo en una BD local de pruebas.
const local = { DB_HOST: '127.0.0.1', NODE_ENV: 'development' };
const con = argv => ['node', 'script.js', ...argv];

describe('scripts/guia: protecciones', () => {
	test('BD local + bandera -> se puede escribir', () => {
		assert.deepEqual(problemasDeEntorno({ env: local, argv: con([BANDERA_ESCRITURA]), escribe: true }), []);
		for (const host of ['localhost', '::1', ' LOCALHOST ', undefined]) {
			assert.deepEqual(problemasDeEntorno({ env: { DB_HOST: host }, argv: con([BANDERA_ESCRITURA]), escribe: true }), [], String(host));
		}
	});

	test('sin --bd-de-pruebas no escribe', () => {
		const problemas = problemasDeEntorno({ env: local, argv: con([]), escribe: true });
		assert.equal(problemas.length, 1);
		assert.match(problemas[0], /--bd-de-pruebas/);
		// Solo lectura (guia.js): no hace falta la bandera.
		assert.deepEqual(problemasDeEntorno({ env: local, argv: con([]), escribe: false }), []);
	});

	test('NODE_ENV=production nunca, ni con la bandera ni en solo lectura', () => {
		for (const escribe of [true, false]) {
			const problemas = problemasDeEntorno({ env: { ...local, NODE_ENV: 'Production' }, argv: con([BANDERA_ESCRITURA]), escribe });
			assert.ok(problemas.some(p => /producción/.test(p)), problemas.join());
		}
	});

	test('BD remota nunca', () => {
		for (const host of ['10.0.0.5', 'db.escuela.mx', '127.0.0.2', '0.0.0.0']) {
			const problemas = problemasDeEntorno({ env: { ...local, DB_HOST: host }, argv: con([BANDERA_ESCRITURA]), escribe: true });
			assert.ok(problemas.some(p => p.includes(`DB_HOST=${host}`)), host);
		}
	});
});
