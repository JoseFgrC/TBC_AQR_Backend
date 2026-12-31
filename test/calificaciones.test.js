import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// Calificaciones sin MySQL: db.query responde con datos simulados. Las reglas que viven en
// sp_guardar_calificaciones (transacción, periodo cerrado, historial) se prueban contra un MySQL
// real aparte; aquí se prueba que el backend valida antes de llegar a la BD, que manda el lote
// completo en UNA llamada y que traduce las respuestas del SP.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { estadoMateria, reportFilename } = await import('../src/modules/calificaciones/calificaciones.service.js');
const { isCalificacion } = await import('../src/modules/calificaciones/calificaciones.schema.js');
const { generateGradesPdf } = await import('../src/modules/calificaciones/reporte.pdf.js');
const { default: CalificacionesService } = await import('../src/modules/calificaciones/calificaciones.service.js');

afterEach(() => mock.restoreAll());

const usarBd = responder => {
	const bd = createBd(responder);
	mock.method(db, 'query', bd.query);
	return bd;
};
const pedir = ({ method = 'GET', url, body, rol = 'directora' }) =>
	inject(app, { method, url, body, headers: rol ? auth(rol) : {}, remoteAddress: nuevaIp() });
const celda = (calificacion, id_alumno = 1, id_materia = 1) => ({ id_alumno, id_materia, calificacion });
const guardar = (calificaciones, rol) => pedir({ method: 'PUT', url: '/api/calificaciones', body: { id_periodo: 1, calificaciones }, rol });
const errorSp = message => Object.assign(new Error(message), { sqlState: '45000', sqlMessage: message });

// Grupo "1°A" con dos materias; la segunda se llama como una fórmula de Excel.
const REPORTE = [
	[{ id: 3, nombre: 'Semestre 2026-B' }],
	[{ id: 7, nombre: '1°A', activo: 1 }],
	[{ id: 10, nombre: 'Ana López', grado: '1°A' }, { id: 11, nombre: '+Beto', grado: '1°A' }],
	[{ id: 1, nombre: 'Matemáticas' }, { id: 2, nombre: '=HYPERLINK("http://x")' }],
	[
		{ id_alumno: 10, id_materia: 1, numero: 1, calificacion: '4.0' },
		{ id_alumno: 10, id_materia: 1, numero: 2, calificacion: '10.0' },
		{ id_alumno: 10, id_materia: 1, numero: 3, calificacion: '10.0' },
		{ id_alumno: 11, id_materia: 1, numero: 1, calificacion: '8.0' },
		{ id_alumno: 11, id_materia: 1, numero: 2, calificacion: '8.0' },
		{ id_alumno: 11, id_materia: 1, numero: 3, calificacion: '7.9' },
		{ id_alumno: 11, id_materia: 2, numero: 1, calificacion: '9.5' },
	],
];
const SEMESTRES = [
	[{ id: 3, nombre: 'Semestre 2026-B', fecha_inicio: '2026-08-01', fecha_fin: '2027-01-31', estado: 'actual' },
		{ id: 2, nombre: 'Semestre 2026-A', fecha_inicio: '2026-02-01', fecha_fin: '2026-07-31', estado: 'terminado' }],
	[{ id: 7, id_ciclo: 3, numero: 1, nombre: 'Parcial 1', abierto: 0 }, { id: 8, id_ciclo: 3, numero: 2, nombre: 'Parcial 2', abierto: 0 },
		{ id: 9, id_ciclo: 3, numero: 3, nombre: 'Parcial 3', abierto: 1 }],
];
const responderReporte = async sql => {
	if (sql.startsWith('CALL sp_reporte_calificaciones')) return [REPORTE];
	throw new Error(`consulta inesperada: ${sql}`);
};

describe('regla de aprobación: suma de 3 parciales >= 24', () => {
	test('4 + 10 + 10 = 24.0 aprueba', () => {
		assert.deepEqual(estadoMateria([4, 10, 10]), { parciales: [4, 10, 10], suma: 24, estado: 'Aprobada' });
	});
	test('8 + 8 + 7.9 = 23.9 reprueba (sin redondear)', () => {
		assert.equal(estadoMateria([8, 8, 7.9]).estado, 'Reprobada');
		assert.equal(estadoMateria([8, 8, 7.9]).suma, 23.9);
	});
	test('6.6 + 9.7 + 7.7 suma exactamente 24 (sin error de punto flotante)', () => {
		assert.ok(6.6 + 9.7 + 7.7 < 24); // 23.999999999999996: por eso se suma en décimas
		assert.deepEqual(estadoMateria([6.6, 9.7, 7.7]), { parciales: [6.6, 9.7, 7.7], suma: 24, estado: 'Aprobada' });
	});
	test('con parciales sin capturar queda Pendiente', () => {
		assert.deepEqual(estadoMateria([10, null, 10]), { parciales: [10, null, 10], suma: 20, estado: 'Pendiente' });
		assert.deepEqual(estadoMateria([null, null, null]), { parciales: [null, null, null], suma: null, estado: 'Pendiente' });
	});
	test('cero en los tres parciales es Reprobada, no Pendiente', () => {
		assert.equal(estadoMateria([0, 0, 0]).estado, 'Reprobada');
	});
});

describe('validación del lote (no llega a la BD)', () => {
	const invalidos = {
		'fuera de rango (10.5)': [celda(10.5)],
		'negativa': [celda(-1)],
		'tres decimales (8.755)': [celda(8.755)],
		'dos decimales (8.75)': [celda(8.75)],
		'texto ("8")': [celda('8')],
		'booleano': [celda(true)],
		'sin la llave calificacion': [{ id_alumno: 1, id_materia: 1 }],
		'id de alumno no entero': [celda(8, 1.5)],
		'id de materia con texto': [celda(8, 1, 'abc')],
		'celda repetida': [celda(8), celda(9)],
		'lote vacío': [],
		'una celda mala entre válidas': [celda(7, 1, 1), celda(8, 1, 2), celda(11, 1, 3), celda(9, 2, 1)],
	};
	for (const [nombre, calificaciones] of Object.entries(invalidos)) {
		test(`${nombre} -> 400 sin consultar la BD`, async () => {
			const bd = usarBd();
			const res = await guardar(calificaciones);
			assert.equal(res.status, 400, res.text);
			assert.equal(bd.consultas.length, 0);
		});
	}

	test('más de 1000 celdas -> 400', async () => {
		const bd = usarBd();
		const lote = Array.from({ length: 1001 }, (_v, i) => celda(8, i + 1, 1));
		const res = await guardar(lote);
		assert.equal(res.status, 400);
		assert.equal(bd.consultas.length, 0);
	});

	test('isCalificacion: 0, 10, 8.5 y 9.3 sí; NaN, Infinity y 10.01 no', () => {
		for (const ok of [0, 10, 8.5, 9.3, 0.1]) assert.equal(isCalificacion(ok), true, String(ok));
		for (const mal of [Number.NaN, Infinity, 10.01, 10.1, '9', null]) assert.equal(isCalificacion(mal), false, String(mal));
	});
});

describe('guardar lote', () => {
	test('manda el lote completo en UNA llamada al SP, con quien lo registra', async () => {
		const bd = usarBd(async () => [[[{ cambios: 2 }], {}]]);
		const res = await guardar([celda(8.5, 1, 1), celda(null, 2, 1)]);
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(res.json.data, { cambios: 2 });
		assert.equal(bd.consultas.length, 1);
		assert.match(bd.consultas[0].sql, /^CALL sp_guardar_calificaciones\(\?, \?, \?\)$/);
		const [idPeriodo, registradoPor, datos] = bd.consultas[0].params;
		assert.equal(idPeriodo, 1);
		assert.equal(registradoPor, 1); // la directora de bd-simulada
		assert.deepEqual(JSON.parse(datos), [celda(8.5, 1, 1), celda(null, 2, 1)]);
	});

	test('periodo cerrado: el error del SP llega como 400 con su mensaje', async () => {
		usarBd(async () => { throw errorSp('El periodo está cerrado'); });
		const res = await guardar([celda(8)]);
		assert.equal(res.status, 400);
		assert.equal(res.json.message, 'El periodo está cerrado');
	});

	test('un error de MySQL que no es del SP no expone SQL (500 genérico)', async () => {
		usarBd(async () => { throw Object.assign(new Error('Table x'), { code: 'ER_X', sql: 'CALL sp_guardar_calificaciones(...)' }); });
		const res = await guardar([celda(8)]);
		assert.equal(res.status, 500);
		assert.equal(res.json.message, 'Error interno del servidor');
		assert.doesNotMatch(res.text, /sp_|CALL|Table/);
	});
});

describe('permisos', () => {
	test('sin token -> 401', async () => {
		usarBd();
		assert.equal((await guardar([celda(8)], null)).status, 401);
	});
	test('escaner -> 403 al guardar, al ver la tabla y al descargar', async () => {
		const bd = usarBd();
		assert.equal((await guardar([celda(8)], 'escaner')).status, 403);
		assert.equal((await pedir({ url: '/api/calificaciones?id_grupo=7&id_periodo=1', rol: 'escaner' })).status, 403);
		assert.equal((await pedir({ url: '/api/calificaciones/reporte/csv?id_grupo=7&id_semestre=1', rol: 'escaner' })).status, 403);
		assert.equal(bd.consultas.length, 0);
	});
});

describe('consultas', () => {
	test('captura del grupo: id_grupo, nombre del grupo y calificaciones como número', async () => {
		const bd = usarBd(async () => [[
			[{ id: 7, nombre: '1°A', activo: 1 }],
			[{ id: 1, id_ciclo: 3, numero: 1, nombre: 'Parcial 1', abierto: 1, semestre: 'Semestre 2026-B' }],
			[{ id: 10, nombre: 'Ana' }],
			[{ id: 1, nombre: 'Matemáticas' }],
			[{ id_alumno: 10, id_materia: 1, calificacion: '8.5' }],
		]]);
		const res = await pedir({ url: '/api/calificaciones?id_grupo=7&id_periodo=1' });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(bd.consultas[0].params, ['7', '1']);
		assert.equal(res.json.data.grado, '1°A');
		assert.equal(res.json.data.calificaciones[0].calificacion, 8.5);
	});

	test('periodo inexistente -> 404', async () => {
		usarBd(async () => [[[{ id: 7, nombre: '1°A', activo: 1 }], [], [], [], []]]);
		const res = await pedir({ url: '/api/calificaciones?id_grupo=7&id_periodo=99' });
		assert.equal(res.status, 404);
	});

	test('boleta: suma, estado, resumen con promedio y parciales abiertos marcados', async () => {
		usarBd(async sql => (sql.startsWith('CALL sp_listar_ciclos') ? [SEMESTRES] : [[
			[{ id: 10, nombre: 'Ana', grado: '1°A', activo: 1, foto_url: null }],
			[{ id: 3, nombre: 'Semestre 2026-B', estado: 'actual' }],
			[
				{ id: 1, nombre: 'Matemáticas', p1: '4.0', p2: '10.0', p3: '10.0' },
				{ id: 2, nombre: 'Historia', p1: '8.0', p2: '8.0', p3: '7.9' },
				{ id: 4, nombre: 'Inglés', p1: '9.0', p2: null, p3: null },
			],
		]]));
		const res = await pedir({ url: '/api/calificaciones/alumno/10?id_semestre=3' });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(res.json.data.materias.map(m => [m.nombre, m.suma, m.estado]), [
			['Matemáticas', 24, 'Aprobada'], ['Historia', 23.9, 'Reprobada'], ['Inglés', 9, 'Pendiente'],
		]);
		assert.deepEqual(res.json.data.resumen, { promedio: 8.1, aprobadas: 1, reprobadas: 1, pendientes: 1 });
		assert.deepEqual(res.json.data.semestre, { id: 3, nombre: 'Semestre 2026-B', estado: 'actual' });
		assert.deepEqual(res.json.data.parciales.map(p => p.cerrado), [true, true, false]);
	});

	test('boleta del alumno en PDF (panel): sin caché y con nombre seguro', async () => {
		usarBd(async sql => (sql.startsWith('CALL sp_listar_ciclos') ? [SEMESTRES] : sql.includes('escuela') ? [[{ id: 1, nombre: 'TBC', nombre_corto: 'TBC' }]] : [[
			[{ id: 10, nombre: 'Ana López', grado: '1°', activo: 1, foto_url: null }],
			[{ id: 3, nombre: 'Semestre 2026-B', estado: 'actual' }],
			[{ id: 1, nombre: 'Matemáticas', p1: '4.0', p2: '10.0', p3: null }],
		]]));
		const res = await pedir({ url: '/api/calificaciones/alumno/10/pdf?id_semestre=3' });
		assert.equal(res.status, 200, res.text);
		assert.equal(res.headers['cache-control'], 'no-store');
		assert.match(res.headers['content-disposition'], /boleta-Ana-L%C3%B3pez-Semestre-2026-B\.pdf/);
		assert.ok(res.text.startsWith('%PDF'));
	});

	test('boleta sin id_semestre -> 400; alumno inexistente -> 404', async () => {
		usarBd(async sql => (sql.startsWith('CALL sp_listar_ciclos') ? [SEMESTRES] : [[[], [], []]]));
		assert.equal((await pedir({ url: '/api/calificaciones/alumno/10' })).status, 400);
		assert.equal((await pedir({ url: '/api/calificaciones/alumno/99?id_semestre=3' })).status, 404);
	});

	test('historial: valor anterior y nuevo como número (null = capturada o borrada)', async () => {
		usarBd(async () => [[
			[{ id: 10, nombre: 'Ana', grado: '1°A' }],
			[
				{ id: 2, materia: 'Matemáticas', semestre: 'Semestre 2026-B', periodo: 'Parcial 1', valor_anterior: '7.0', valor_nuevo: '8.5', cambiado_por: 'Directora', cambiado_en: '2026-12-20 10:00:00' },
				{ id: 1, materia: 'Matemáticas', semestre: 'Semestre 2026-B', periodo: 'Parcial 1', valor_anterior: null, valor_nuevo: '7.0', cambiado_por: 'Directora', cambiado_en: '2026-12-19 10:00:00' },
			],
		]]);
		const res = await pedir({ url: '/api/calificaciones/historial?id_alumno=10' });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(res.json.data.cambios.map(c => [c.valor_anterior, c.valor_nuevo]), [[7, 8.5], [null, 7]]);
	});

	test('varias materias a la vez: recortadas; separa creadas de existentes', async () => {
		const bd = usarBd(async () => [[[{ id: 5, nombre: 'Física', creada: 1 }, { id: 1, nombre: 'Matemáticas', creada: 0 }], {}]]);
		const res = await pedir({ method: 'POST', url: '/api/calificaciones/materias', body: { nombres: ['  Física  ', 'Matemáticas'] } });
		assert.equal(res.status, 201, res.text);
		assert.match(bd.consultas[0].sql, /^CALL sp_crear_materias\(\?\)$/);
		assert.deepEqual(JSON.parse(bd.consultas[0].params[0]), ['Física', 'Matemáticas']);
		assert.deepEqual(res.json.data, { creadas: [{ id: 5, nombre: 'Física', creada: true }], existentes: [{ id: 1, nombre: 'Matemáticas', creada: false }] });
	});

	test('lote de materias: vacío, más de 50, nombre de más de 100 caracteres o sin lista -> 400 sin consultar', async () => {
		const bd = usarBd();
		for (const nombres of [[], Array.from({ length: 51 }, (_v, i) => `M${i}`), ['x'.repeat(101)], 'Física', [7]]) {
			assert.equal((await pedir({ method: 'POST', url: '/api/calificaciones/materias', body: { nombres } })).status, 400, JSON.stringify(nombres).slice(0, 40));
		}
		assert.equal(bd.consultas.length, 0);
	});

	test('borrar materia: con calificaciones -> 409; inexistente -> 404; sin uso -> 200', async () => {
		for (const [resultado, status] of [['con_calificaciones', 409], ['no_existe', 404], ['borrada', 200]]) {
			usarBd(async () => [[[{ resultado }], {}]]);
			const res = await pedir({ method: 'DELETE', url: '/api/calificaciones/materias/5' });
			assert.equal(res.status, status, resultado);
			mock.restoreAll();
		}
	});

	test('materias del semestre: grupos del semestre pedido y usos por semestre', async () => {
		const bd = usarBd(async () => [[
			[{ id: 5, nombre: 'Química', activo: 1, con_calificaciones: 0 }],
			[{ id_materia: 5, id_grupo: 7, grado: '1°' }],
			[{ id_materia: 5, id_ciclo: 3, semestre: 'Ago 2026 – Ene 2027', grupos: '1°, 2°' }],
		]]);
		const res = await pedir({ url: '/api/calificaciones/materias?id_semestre=3' });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(bd.consultas[0].params, ['3']);
		assert.deepEqual(res.json.data[0], {
			id: 5, nombre: 'Química', activo: 1, con_calificaciones: false, grupos: [{ id: 7, nombre: '1°' }],
			usos: [{ id_semestre: 3, semestre: 'Ago 2026 – Ene 2027', grupos: '1°, 2°' }],
		});
	});

	test('cuadrícula: reemplaza las asignaciones del semestre en una llamada; semestre inexistente -> 404', async () => {
		const bd = usarBd(async () => [[[{ asignaciones: 2 }], {}]]);
		const body = { asignaciones: [{ id_materia: 1, id_grupo: 7 }, { id_materia: 2, id_grupo: '8' }] };
		const res = await pedir({ method: 'PUT', url: '/api/calificaciones/semestres/3/asignaciones', body });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(bd.consultas[0].params, ['3', JSON.stringify([{ id_materia: 1, id_grupo: 7 }, { id_materia: 2, id_grupo: 8 }])]);
		mock.restoreAll();
		usarBd(async () => [[[{ asignaciones: null }], {}]]);
		assert.equal((await pedir({ method: 'PUT', url: '/api/calificaciones/semestres/99/asignaciones', body })).status, 404);
	});

	test('cuadrícula inválida -> 400 sin consultar', async () => {
		const bd = usarBd();
		for (const asignaciones of [null, [{ id_materia: 1 }], [{ id_materia: 'x', id_grupo: 1 }], Array.from({ length: 601 }, () => ({ id_materia: 1, id_grupo: 1 }))]) {
			assert.equal((await pedir({ method: 'PUT', url: '/api/calificaciones/semestres/3/asignaciones', body: { asignaciones } })).status, 400);
		}
		assert.equal(bd.consultas.length, 0);
	});


	test('materia o periodo inexistente -> 404', async () => {
		usarBd(async sql => (sql.startsWith('CALL sp_guardar_materia') ? [[[{ id_materia: null }], {}]] : [[[], {}]]));
		assert.equal((await pedir({ method: 'PUT', url: '/api/calificaciones/materias/99', body: { activo: false } })).status, 404);
		assert.equal((await pedir({ method: 'PATCH', url: '/api/calificaciones/periodos/99', body: { abierto: false } })).status, 404);
	});
});

describe('borrar materia: resultado desconocido del SP', () => {
	test('cualquier resultado que no sea "borrada" es un error (no se responde éxito)', async () => {
		usarBd(async () => [[[{ resultado: 'otra_cosa' }]]]);
		const res = await pedir({ method: 'DELETE', url: '/api/calificaciones/materias/5' });
		assert.equal(res.status, 500, res.text);
	});
});

describe('semestre terminado: con inscripciones se ve todo lo de su grupo de ESE semestre (2026-12-31)', () => {
	// Los SP ya usan el grupo de ese semestre (inscripciones): una materia asignada y sin capturar es real y sale Pendiente.
	test('boleta: la materia sin capturar sale como Pendiente', async () => {
		usarBd(async sql => (sql.startsWith('CALL sp_listar_ciclos') ? [SEMESTRES] : [[
			[{ id: 10, nombre: 'Ana', grado: '1°A', activo: 1, foto_url: null }],
			[{ id: 2, nombre: 'Semestre 2026-A', estado: 'terminado' }],
			[{ id: 1, nombre: 'Matemáticas', p1: '8.0', p2: '8.0', p3: '8.0' }, { id: 4, nombre: 'Inglés', p1: null, p2: null, p3: null }],
		]]));
		const res = await pedir({ url: '/api/calificaciones/alumno/10?id_semestre=2' });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(res.json.data.materias.map(m => [m.nombre, m.estado]), [['Matemáticas', 'Aprobada'], ['Inglés', 'Pendiente']]);
		assert.equal(res.json.data.resumen.pendientes, 1);
	});

	test('reporte: los inscritos sin calificaciones también salen', async () => {
		const terminado = [[{ id: 2, nombre: 'Semestre 2026-A', estado: 'terminado' }], ...REPORTE.slice(1, 2),
			[...REPORTE[2], { id: 12, nombre: 'Inscrito Sin Calificar', grado: '1°A' }], ...REPORTE.slice(3)];
		usarBd(async () => [terminado]);
		const res = await pedir({ url: '/api/calificaciones/reporte?id_grupo=7&id_semestre=2' });
		assert.equal(res.status, 200, res.text);
		assert.ok(res.json.data.alumnos.some(a => a.nombre === 'Inscrito Sin Calificar'));
	});
});

describe('reporte descargable', () => {
	test('CSV: una fila por alumno y materia, con fórmulas escapadas', async () => {
		usarBd(responderReporte);
		const res = await pedir({ url: `/api/calificaciones/reporte/csv?id_grupo=7&id_semestre=3` });
		assert.equal(res.status, 200, res.text);
		assert.equal(res.headers['cache-control'], 'no-store');
		assert.match(res.headers['content-disposition'], /attachment; filename\*=UTF-8''calificaciones-1A-Semestre-2026-B\.csv/);
		const lineas = res.text.replace(/^﻿/, '').trim().split('\r\n');
		assert.equal(lineas.length, 1 + 2 * 2);
		assert.equal(lineas[1], '1,Ana López,1°A,Semestre 2026-B,Matemáticas,4.0,10.0,10.0,24.0,Aprobada');
		assert.equal(lineas[3], "2,'+Beto,1°A,Semestre 2026-B,Matemáticas,8.0,8.0,7.9,23.9,Reprobada");
		assert.equal(lineas[4], `2,'+Beto,1°A,Semestre 2026-B,"'=HYPERLINK(""http://x"")",9.5,,,9.5,Pendiente`);
	});

	test('PDF del grupo "1°A": se genera, sin caché y con nombre de archivo seguro', async () => {
		usarBd(responderReporte);
		const res = await pedir({ url: `/api/calificaciones/reporte/pdf?id_grupo=7&id_semestre=3` });
		assert.equal(res.status, 200, res.text);
		assert.equal(res.headers['content-type'], 'application/pdf');
		assert.equal(res.headers['cache-control'], 'no-store');
		assert.match(res.headers['content-disposition'], /filename\*=UTF-8''calificaciones-1A-Semestre-2026-B\.pdf; filename="calificaciones-1A-Semestre-2026-B\.pdf"/);
		assert.ok(res.text.startsWith('%PDF'));
	});

	test('PDF con 20 materias y 45 alumnos: varias hojas, sin errores', async () => {
		const materias = Array.from({ length: 20 }, (_v, i) => ({ id: i + 1, nombre: `Materia con un nombre largo ${i + 1}` }));
		const alumnos = Array.from({ length: 45 }, (_v, i) => ({ id: i + 1, nombre: `Alumno ${i + 1}`, grado: '3°B' }));
		usarBd(async () => [[[{ id: 1, nombre: 'Semestre' }], [{ id: 9, nombre: '3°B', activo: 1 }], alumnos, materias, []]]);
		const report = await CalificacionesService.buildReport({ id_grupo: 9, id_ciclo: 1 });
		const pdf = await generateGradesPdf(report, { firmante: 'Directora' });
		const hojas = (pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
		assert.ok(hojas >= 2, `hojas: ${hojas}`);
	});

	test('nombre de archivo: sin "°" ni espacios', () => {
		assert.equal(reportFilename({ grado: '1°A', semestre: { nombre: 'Semestre 2026-B' } }, 'csv'), 'calificaciones-1A-Semestre-2026-B.csv');
		assert.equal(reportFilename({ grado: '2 º B', semestre: { nombre: 'Semestre "x"' } }, 'pdf'), 'calificaciones-2-B-Semestre-"x".pdf');
		assert.equal(reportFilename({ grado: '1°', semestre: { nombre: 'Ago 2026 – Ene 2027' } }, 'pdf', 'boletas'), 'boletas-1-Ago-2026-Ene-2027.pdf');
	});

	test('semestre inexistente -> 404', async () => {
		usarBd(async () => [[[], [], [], [], []]]);
		assert.equal((await pedir({ url: '/api/calificaciones/reporte/csv?id_grupo=7&id_semestre=99' })).status, 404);
	});
});

describe('semestres', () => {
	const nuevo = { nombre: 'Feb – Jul 2027', fecha_inicio: '2027-02-01', fecha_fin: '2027-07-31', copiar_de: 3, actual: true };

	test('crear: una llamada al SP con copia y "actual"; devuelve el semestre con sus parciales', async () => {
		const bd = usarBd(async sql => (sql.startsWith('CALL sp_crear_semestre') ? [[[{ id_ciclo: 3 }], {}]] : [SEMESTRES]));
		const res = await pedir({ method: 'POST', url: '/api/calificaciones/semestres', body: { ...nuevo, nombre: '  Feb – Jul 2027 ' } });
		assert.equal(res.status, 201, res.text);
		assert.deepEqual(bd.consultas[0].params, ['Feb – Jul 2027', '2027-02-01', '2027-07-31', 3, true]);
		assert.equal(res.json.data.periodos.length, 3);
	});

	test('sin fechas, fecha imposible, nombre vacío o estado desconocido -> 400 sin consultar', async () => {
		const bd = usarBd();
		for (const body of [{ nombre: 'X' }, { ...nuevo, fecha_fin: '2027-02-30' }, { ...nuevo, nombre: '' }, { ...nuevo, copiar_de: 'x' }]) {
			assert.equal((await pedir({ method: 'POST', url: '/api/calificaciones/semestres', body })).status, 400, JSON.stringify(body));
		}
		assert.equal((await pedir({ method: 'PATCH', url: '/api/calificaciones/semestres/3', body: { estado: 'abierto' } })).status, 400);
		assert.equal(bd.consultas.length, 0);
	});

	test('nombre repetido -> 409 "Ya existe un semestre con ese nombre"; fin antes del inicio -> 400 del SP', async () => {
		usarBd(async () => { throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }); });
		const res = await pedir({ method: 'POST', url: '/api/calificaciones/semestres', body: nuevo });
		assert.equal(res.status, 409);
		assert.equal(res.json.message, 'Ya existe un semestre con ese nombre');
		mock.restoreAll();
		usarBd(async () => { throw errorSp('La fecha de fin debe ser posterior a la de inicio'); });
		const mal = await pedir({ method: 'POST', url: '/api/calificaciones/semestres', body: { ...nuevo, fecha_fin: '2027-01-01' } });
		assert.equal(mal.status, 400);
		assert.equal(mal.json.message, 'La fecha de fin debe ser posterior a la de inicio');
	});

	test('marcar como actual: manda el estado al SP; semestre inexistente -> 404', async () => {
		const bd = usarBd(async sql => (sql.startsWith('CALL sp_guardar_semestre') ? [[[{ id_ciclo: 2 }], {}]] : [SEMESTRES]));
		const res = await pedir({ method: 'PATCH', url: '/api/calificaciones/semestres/2', body: { estado: 'actual' } });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(bd.consultas[0].params, ['2', null, null, null, 'actual']);
		mock.restoreAll();
		usarBd(async sql => (sql.startsWith('CALL sp_guardar_semestre') ? [[[{ id_ciclo: null }], {}]] : [SEMESTRES]));
		assert.equal((await pedir({ method: 'PATCH', url: '/api/calificaciones/semestres/99', body: { nombre: 'X' } })).status, 404);
	});

	test('semestrePorDefecto: el actual; si no hay, el más reciente', async () => {
		const { semestrePorDefecto } = await import('../src/modules/calificaciones/calificaciones.service.js');
		assert.equal(semestrePorDefecto([{ id: 4, estado: 'proximo' }, { id: 3, estado: 'actual' }]).id, 3);
		assert.equal(semestrePorDefecto([{ id: 4, estado: 'proximo' }, { id: 3, estado: 'terminado' }]).id, 4);
		assert.equal(semestrePorDefecto([]), null);
	});
});

describe('Boletas: filtros del grupo', () => {
	const conBaja = async sql => {
		if (!sql.startsWith('CALL sp_reporte_calificaciones')) throw new Error(`consulta inesperada: ${sql}`);
		const [semestre, grupo, alumnos, materias, notas] = REPORTE;
		return [[semestre, grupo, [...alumnos, { id: 12, nombre: 'Álvaro Baja', grado: '1°A', activo: 0 }], materias, notas]];
	};

	test('resumen del grupo y filtro "Con reprobadas" con búsqueda sin mayúsculas', async () => {
		usarBd(conBaja);
		const res = await pedir({ url: '/api/calificaciones/reporte?id_grupo=7&id_semestre=3&estado=reprobadas&q=BETO&bajas=false' });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(res.json.data.alumnos.map(a => a.nombre), ['+Beto']);
		assert.deepEqual(res.json.data.resumen, { alumnos: 2, promedio: 8.1, todo_aprobado: 0, con_reprobadas: 1, con_pendientes: 2 });
		assert.deepEqual(res.json.data.filtros, { estado: 'reprobadas', q: 'BETO', bajas: false });
	});

	test('búsqueda sin acentos; las bajas se incluyen por defecto y se quitan con bajas=false', async () => {
		usarBd(conBaja);
		const con = await pedir({ url: '/api/calificaciones/reporte?id_grupo=7&id_semestre=3&q=alvaro' });
		assert.deepEqual(con.json.data.alumnos.map(a => [a.nombre, a.baja]), [['Álvaro Baja', true]]);
		const sin = await pedir({ url: '/api/calificaciones/reporte?id_grupo=7&id_semestre=3&q=alvaro&bajas=false' });
		assert.deepEqual(sin.json.data.alumnos, []);
	});

	test('filtro inválido -> 400 sin consultar', async () => {
		const bd = usarBd();
		for (const query of ['estado=malo', 'bajas=si', `q=${'x'.repeat(101)}`]) {
			assert.equal((await pedir({ url: `/api/calificaciones/reporte?id_grupo=7&id_semestre=3&${query}` })).status, 400, query);
		}
		assert.equal(bd.consultas.length, 0);
	});

	test('CSV y boletas en PDF respetan los filtros', async () => {
		usarBd(async sql => (sql.startsWith('CALL sp_listar_ciclos') ? [SEMESTRES] : sql.includes('escuela') ? [[{ id: 1, nombre: 'TBC', nombre_corto: 'TBC' }]] : conBaja(sql)));
		const vacio = await pedir({ url: '/api/calificaciones/reporte/csv?id_grupo=7&id_semestre=3&estado=aprobado' });
		assert.equal(vacio.status, 200, vacio.text);
		assert.equal(vacio.text.replace(/^﻿/, '').trim().split('\r\n').length, 1);
		const filtrado = await pedir({ url: '/api/calificaciones/reporte/csv?id_grupo=7&id_semestre=3&estado=reprobadas&bajas=false' });
		const filas = filtrado.text.replace(/^﻿/, '').trim().split('\r\n').slice(1);
		assert.ok(filas.length && filas.every(l => l.includes('+Beto')), filas.join('|'));
		const pdf = await pedir({ url: '/api/calificaciones/reporte/boletas?id_grupo=7&id_semestre=3&estado=reprobadas' });
		assert.equal(pdf.status, 200, pdf.text);
		assert.equal(pdf.headers['cache-control'], 'no-store');
		assert.match(pdf.headers['content-disposition'], /boletas-1A-Semestre-2026-B\.pdf/);
		assert.ok(pdf.text.startsWith('%PDF'));
	});
});
