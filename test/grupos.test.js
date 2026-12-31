import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// Grupos como catálogo (2026-12-22): solo la directora, sin duplicados, sin borrar (se desactivan),
// y alumnos y materias eligen el grupo por id.
const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');
afterEach(() => mock.restoreAll());

const GRUPO = { id: 3, grado: 1, nombre: '1°', activo: 1, creado_en: '2026-12-22 08:00:00', actualizado_en: '2026-12-22 08:00:00' };
const errorSp = message => Object.assign(new Error(message), { sqlState: '45000', sqlMessage: message });
const conBd = responder => {
	const bd = createBd(responder ?? (async sql => {
		if (sql.startsWith('CALL sp_obtener_grupo')) return [[[GRUPO], [{ id: 10, nombre: 'Ana', activo: 1 }, { id: 11, nombre: 'Beto', activo: 0 }], [{ id: 1, nombre: 'Matemáticas', activo: 1 }]], {}];
		if (sql.startsWith('CALL sp_crear_grupo')) return [[[{ id_grupo: 3 }], {}]];
		if (sql.startsWith('CALL sp_mover_alumnos')) return [[[{ movidos: 1 }], {}]];
		if (sql.startsWith('CALL sp_listar_grupos')) return [[[{ ...GRUPO, total_alumnos: '2', materias: 'Matemáticas' }], {}]];
		return [[{ actualizados: 1 }], {}];
	}));
	mock.method(db, 'query', bd.query);
	return bd;
};
const pedir = (method, url, body, rol = 'directora') => inject(app, { method, url, body, headers: auth(rol), remoteAddress: nuevaIp('10.120') });

describe('permisos', () => {
	for (const [method, url, body] of [['GET', '/api/grupos'], ['POST', '/api/grupos', { grado: 1 }], ['POST', '/api/grupos/mover', { alumnos: [1], id_grupo: 3 }], ['PATCH', '/api/grupos/3/estado', { activo: false }]]) {
		test(`escáner: ${method} ${url} -> 403 sin tocar la BD`, async () => {
			const bd = conBd();
			assert.equal((await pedir(method, url, body, 'escaner')).status, 403);
			assert.equal(bd.consultas.length, 0);
		});
	}
});

describe('crear y editar', () => {
	test('lista con total de alumnos como número', async () => {
		conBd();
		const res = await pedir('GET', '/api/grupos');
		assert.equal(res.status, 200);
		assert.deepEqual([res.json.data[0].nombre, res.json.data[0].total_alumnos, res.json.data[0].activo], ['1°', 2, true]);
	});

	// Sin letra (2026-12-22): un grupo por grado, "1°".
	test('crear el grupo de 1°', async () => {
		const bd = conBd();
		const res = await pedir('POST', '/api/grupos', { grado: 1 });
		assert.equal(res.status, 201, res.text);
		assert.deepEqual(bd.consultas[0].params, [1]);
		assert.equal(res.json.data.nombre, '1°');
	});

	for (const [caso, body] of [['grado 0', { grado: 0 }], ['grado 7', { grado: 7 }], ['grado texto', { grado: '1' }], ['sin grado', {}]]) {
		test(`${caso} -> 400 sin tocar la BD`, async () => {
			const bd = conBd();
			assert.equal((await pedir('POST', '/api/grupos', body)).status, 400);
			assert.equal(bd.consultas.length, 0);
		});
	}

	test('duplicado -> 409', async () => {
		conBd(async () => { throw errorSp('Ya existe un grupo de ese grado'); });
		const res = await pedir('POST', '/api/grupos', { grado: 1 });
		assert.equal(res.status, 409);
		assert.match(res.json.message, /Ya existe/);
	});

	test('renombrar llama a sp_actualizar_grupo', async () => {
		const bd = conBd();
		assert.equal((await pedir('PUT', '/api/grupos/3', { grado: 2 })).status, 200);
		assert.ok(bd.consultas.some(c => c.sql.startsWith('CALL sp_actualizar_grupo') && c.params[1] === 2 && c.params.length === 2));
	});

	test('desactivar (no hay ruta para borrar)', async () => {
		const bd = conBd();
		assert.equal((await pedir('PATCH', '/api/grupos/3/estado', { activo: false })).status, 200);
		assert.ok(bd.consultas.some(c => c.sql.startsWith('CALL sp_cambiar_estado_grupo')));
		assert.equal((await pedir('DELETE', '/api/grupos/3')).status, 404);
	});
});

describe('mover y promover', () => {
	test('mover sin repetir ids', async () => {
		const bd = conBd();
		const res = await pedir('POST', '/api/grupos/mover', { alumnos: [10, 10, 11], id_grupo: 4 });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(bd.consultas[0].params, ['[10,11]', 4, false]);
	});

	test('mover sin alumnos -> 400', async () => {
		conBd();
		assert.equal((await pedir('POST', '/api/grupos/mover', { alumnos: [], id_grupo: 4 })).status, 400);
	});

	test('mover a un grupo desactivado -> 400 con el mensaje del SP', async () => {
		conBd(async () => { throw errorSp('El grupo no existe o está desactivado'); });
		const res = await pedir('POST', '/api/grupos/mover', { alumnos: [10], id_grupo: 9 });
		assert.equal(res.status, 400);
		assert.match(res.json.message, /desactivado/);
	});

	test('promover mueve solo a los alumnos activos del grupo', async () => {
		const bd = conBd();
		assert.equal((await pedir('POST', '/api/grupos/3/promover', { id_grupo: 4 })).status, 200);
		const mover = bd.consultas.find(c => c.sql.startsWith('CALL sp_mover_alumnos'));
		assert.deepEqual(mover.params, ['[10]', 4, true], 'promoción: quien tiene calificaciones en el actual conserva ese grupo');
	});

	test('mover es una corrección (también cambia el grupo del semestre actual) y devuelve cuántos conservan su grupo', async () => {
		const bd = conBd(async sql => (sql.startsWith('CALL sp_mover_alumnos') ? [[[{ movidos: 1, conservan_grupo: 0 }], {}]] : [[[]]]));
		const res = await pedir('POST', '/api/grupos/mover', { alumnos: [10], id_grupo: 4 });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(bd.consultas.find(c => c.sql.startsWith('CALL sp_mover_alumnos')).params, ['[10]', 4, false]);
		assert.deepEqual(res.json.data, { movidos: 1, conservan_grupo: 0 });
	});

	test('promover al mismo grupo -> 400', async () => {
		conBd();
		assert.equal((await pedir('POST', '/api/grupos/3/promover', { id_grupo: 3 })).status, 400);
	});
});

describe('alumnos eligen el grupo del catálogo', () => {
	for (const [caso, body] of [['sin grupo', { nombre: 'Ana' }], ['grupo como texto', { nombre: 'Ana', grado: '1°' }], ['id_grupo texto', { nombre: 'Ana', id_grupo: '1°' }]]) {
		test(`alta ${caso} -> 400 sin tocar la BD`, async () => {
			const bd = conBd();
			assert.equal((await pedir('POST', '/api/alumnos', body)).status, 400);
			assert.equal(bd.consultas.length, 0);
		});
	}
});
