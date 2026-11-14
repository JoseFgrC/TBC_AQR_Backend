import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';
import { responderReporte, simularGrupo } from './reporte-simulado.js';

// GET /api/asistencias/reporte/pdf y /csv sin MySQL: db.query responde con datos simulados.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { hoy } = await import('../src/modules/horarios/horarios.service.js');
const { resolveRange, reportFilename, buildDetail, toAlumnoRow } = await import('../src/modules/asistencias/reporte.service.js');
const { csvCell } = await import('../src/modules/asistencias/reporte.csv.js');

afterEach(() => mock.restoreAll());

const hasTool = name => { try { execFileSync(name, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } };
const POPPLER = hasTool('pdftotext');

const OCTUBRE = 'desde=2026-10-01&hasta=2026-10-31';
const usarBd = grupo => {
	const bd = createBd(responderReporte(grupo));
	mock.method(db, 'query', bd.query);
	return bd;
};
const pedir = (url, rol = 'directora') => inject(app, { url, headers: rol ? auth(rol) : {}, remoteAddress: nuevaIp() });
// El cuerpo binario tal cual (inject lo da como texto UTF-8; el PDF se vuelve a pedir en latin1).
const pedirBuffer = async (url, rol = 'directora') => {
	const res = await pedir(url, rol);
	return { ...res, buffer: Buffer.from(res.text, 'utf8') };
};
const pageCount = buffer => (buffer.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
const filenameFrom = header => {
	const match = String(header || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
	return match ? decodeURIComponent(match[1]) : null;
};
const pdfText = async buffer => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reporte-'));
	try {
		await fs.writeFile(path.join(dir, 'r.pdf'), buffer);
		return execFileSync('pdftotext', ['-layout', path.join(dir, 'r.pdf'), '-'], { encoding: 'utf8' });
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
};

// El PDF se genera directo con los mismos datos que usa la ruta (inject no conserva binarios).
const { buildReport } = await import('../src/modules/asistencias/reporte.service.js');
const { generateAttendancePdf } = await import('../src/modules/asistencias/reporte.pdf.js');
const pdfDe = async (grupo, filtros) => {
	usarBd(grupo);
	return generateAttendancePdf(await buildReport(filtros, { today: '2026-11-14', now: new Date(2026, 10, 14, 9, 0) }), { firmante: 'Directora de Prueba' });
};

describe('permisos', () => {
	for (const formato of ['pdf', 'csv']) {
		test(`${formato}: sin token -> 401`, async () => {
			usarBd(simularGrupo({ total: 2 }));
			assert.equal((await pedir(`/api/asistencias/reporte/${formato}?${OCTUBRE}`, null)).status, 401);
		});
		test(`${formato}: escáner -> 403 y no consulta la BD`, async () => {
			const bd = usarBd(simularGrupo({ total: 2 }));
			const res = await pedir(`/api/asistencias/reporte/${formato}?${OCTUBRE}`, 'escaner');
			assert.equal(res.status, 403);
			assert.equal(bd.consultas.length, 0);
		});
		test(`${formato}: directora -> 200`, async () => {
			usarBd(simularGrupo({ total: 2 }));
			const res = await pedir(`/api/asistencias/reporte/${formato}?${OCTUBRE}`);
			assert.equal(res.status, 200, res.text);
			assert.match(res.headers['content-disposition'], /^attachment; /);
			assert.equal(res.headers['cache-control'], 'no-store');
		});
	}
});

describe('validación de fechas y filtros', () => {
	const casos = {
		'desde con formato inválido': 'desde=01-10-2026&hasta=2026-10-31',
		'fecha que no existe': 'desde=2026-02-30&hasta=2026-03-10',
		'desde posterior a hasta': 'desde=2026-11-10&hasta=2026-11-01',
		'más de un ciclo escolar (366 días)': 'desde=2025-08-01&hasta=2026-08-15',
		'alumnoId no numérico': `${OCTUBRE}&alumnoId=abc`,
		'grado de más de 20 caracteres': `${OCTUBRE}&grado=${'x'.repeat(21)}`,
	};
	for (const [nombre, query] of Object.entries(casos)) {
		for (const formato of ['pdf', 'csv']) {
			test(`${formato}: ${nombre} -> 400`, async () => {
				const bd = usarBd(simularGrupo({ total: 2 }));
				const res = await pedir(`/api/asistencias/reporte/${formato}?${query}`);
				assert.equal(res.status, 400, res.text);
				assert.equal(res.json.success, false);
				assert.ok(!bd.consultas.some(c => c.sql.includes('sp_reporte')), 'no debe llegar a la BD');
			});
		}
	}

	test('366 días exactos se aceptan', async () => {
		usarBd(simularGrupo({ total: 1 }));
		assert.equal((await pedir('/api/asistencias/reporte/csv?desde=2025-08-15&hasta=2026-08-16')).status, 200);
	});

	test('sin fechas usa el mes actual (del día 1 a hoy)', async () => {
		const bd = usarBd(simularGrupo({ total: 1 }));
		const res = await pedir('/api/asistencias/reporte/csv');
		assert.equal(res.status, 200, res.text);
		const today = hoy();
		const call = bd.consultas.find(c => c.sql.startsWith('CALL sp_reporte_asistencia'));
		assert.deepEqual(call.params, [`${today.slice(0, 8)}01`, today, null]);
		assert.equal(filenameFrom(res.headers['content-disposition']), `reporte-asistencia-todos-${today.slice(0, 8)}01-al-${today}.csv`);
	});

	test('alumno inexistente o dado de baja -> 404', async () => {
		usarBd(simularGrupo({ total: 2 }));
		assert.equal((await pedir(`/api/asistencias/reporte/pdf?${OCTUBRE}&alumnoId=999`)).status, 404);
	});

	test('resolveRange: solo "hasta" -> desde el día 1 de ese mes', () => {
		assert.deepEqual(resolveRange({ hasta: '2026-10-15' }, '2026-11-14'), { desde: '2026-10-01', hasta: '2026-10-15' });
		assert.deepEqual(resolveRange({}, '2026-11-14'), { desde: '2026-11-01', hasta: '2026-11-14' });
	});
});

describe('CSV', () => {
	test('UTF-8 con BOM, encabezados en español, orden alfabético y nombre con grupo y fechas', async () => {
		const grupo = simularGrupo({ total: 25, grado: '1°A' });
		usarBd(grupo);
		const res = await pedirBuffer(`/api/asistencias/reporte/csv?${OCTUBRE}&grado=${encodeURIComponent('1°A')}`);
		assert.equal(res.status, 200);
		assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
		assert.deepEqual([...res.buffer.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'debe empezar con BOM');
		assert.equal(filenameFrom(res.headers['content-disposition']), 'reporte-asistencia-1A-2026-10-01-al-2026-10-31.csv');

		const lines = res.text.slice(1).split('\r\n');
		assert.equal(lines.at(-1), '', 'termina con salto de línea');
		assert.equal(lines[0], 'No.,Nombre,Asistencias,Faltas,Retardos,Salidas anticipadas,% de asistencia');
		const rows = lines.slice(1, -1);
		assert.equal(rows.length, 25);
		const nombres = rows.map(line => line.split(',')[1]);
		assert.deepEqual(nombres, [...nombres].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' })));
		assert.ok(nombres.includes('María Guadalupe Hernández de la Cruz Ñúñez'));
		for (const line of rows) assert.match(line, /^\d+,[^,]+,\d+,\d+,\d+,\d+,\d{1,3}\.\d$/);
	});

	test('sin filtro de grupo agrega la columna Grupo; con 0 alumnos solo el encabezado', async () => {
		usarBd(simularGrupo({ total: 3, grado: '2°B' }));
		const res = await pedir(`/api/asistencias/reporte/csv?${OCTUBRE}`);
		assert.match(res.text, /^﻿No\.,Nombre,Grupo,Asistencias/);
		assert.match(res.text, /,2°B,/);
		usarBd(simularGrupo({ total: 3, grado: '2°B' }));
		const vacio = await pedir(`/api/asistencias/reporte/csv?${OCTUBRE}&grado=3C`);
		assert.equal(vacio.text.split('\r\n').filter(Boolean).length, 1);
	});

	test('celdas: comillas, comas y fórmulas', () => {
		assert.equal(csvCell('Pérez, Ana'), '"Pérez, Ana"');
		assert.equal(csvCell('Ana "La Güera"'), '"Ana ""La Güera"""');
		assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
		assert.equal(csvCell('+52'), "'+52");
		assert.equal(csvCell(null), '');
		assert.equal(csvCell(0), '0');
	});
});

describe('PDF', () => {
	test('responde application/pdf con nombre por grupo (codificación segura de B1)', async () => {
		usarBd(simularGrupo({ total: 3, grado: '1°A' }));
		const res = await pedir(`/api/asistencias/reporte/pdf?${OCTUBRE}&grado=${encodeURIComponent('1°A')}`);
		assert.equal(res.status, 200);
		assert.equal(res.headers['content-type'], 'application/pdf');
		assert.match(res.headers['content-disposition'], /^attachment; filename\*=UTF-8''reporte-asistencia-1A-2026-10-01-al-2026-10-31\.pdf; filename="reporte-asistencia-1A-2026-10-01-al-2026-10-31\.pdf"$/);
		assert.ok(res.text.startsWith('%PDF-'));
	});

	test('0 alumnos -> 1 hoja', async () => {
		const buffer = await pdfDe(simularGrupo({ total: 0 }), { desde: '2026-10-01', hasta: '2026-10-31' });
		assert.ok(buffer.subarray(0, 5).toString() === '%PDF-');
		assert.equal(pageCount(buffer), 1);
	});

	test('1 alumno (filtro por alumno) -> resumen y detalle día por día', async () => {
		const grupo = simularGrupo({ total: 5 });
		const buffer = await pdfDe(grupo, { desde: '2026-10-01', hasta: '2026-10-31', alumnoId: '104' });
		assert.equal(pageCount(buffer), 1);
	});

	test('60 alumnos -> varias hojas', async () => {
		const buffer = await pdfDe(simularGrupo({ total: 60 }), { desde: '2026-10-01', hasta: '2026-10-31' });
		assert.ok(pageCount(buffer) >= 2, `${pageCount(buffer)} hojas`);
	});

	describe('contenido (pdftotext)', { skip: !POPPLER && 'pdftotext no instalado' }, () => {
		test('0 alumnos: encabezado, aviso de tabla vacía y pie', async () => {
			const text = await pdfText(await pdfDe(simularGrupo({ total: 0 }), { desde: '2026-10-01', hasta: '2026-10-31', grado: '1°A' }));
			for (const esperado of ['Reporte de asistencia', '1 al 31 de octubre de 2026', '1°A', '14 de noviembre de 2026', 'No hay alumnos activos', 'Página 1 de 1', 'Directora de Prueba']) {
				assert.ok(text.includes(esperado), `falta "${esperado}"`);
			}
			assert.match(text, /21\s+0\s+—/, 'días hábiles 21, alumnos 0, porcentaje —');
		});

		test('1 alumno: detalle con fechas, horas y faltas', async () => {
			const grupo = simularGrupo({ total: 5 });
			const text = await pdfText(await pdfDe(grupo, { desde: '2026-10-01', hasta: '2026-10-31', alumnoId: '104' }));
			assert.ok(text.includes('Detalle día por día'));
			assert.ok(text.includes(grupo.alumnos[4].nombre));
			const faltas = grupo.alumnos[4].fechas_falta.split(', ');
			for (const fecha of faltas) {
				const [y, m, d] = fecha.split('-');
				assert.match(text, new RegExp(`${d}/${m}/${y}\\s+—\\s+—\\s+Falta`));
			}
			assert.equal((text.match(/\d{2}\/10\/2026/g) || []).length, grupo.dias.length);
		});

		test('60 alumnos: todos aparecen, la tabla continúa con su encabezado y "Página X de Y"', async () => {
			const grupo = simularGrupo({ total: 60 });
			const buffer = await pdfDe(grupo, { desde: '2026-10-01', hasta: '2026-10-31' });
			const pages = pageCount(buffer);
			const text = await pdfText(buffer);
			for (const alumno of grupo.alumnos) assert.ok(text.includes(alumno.nombre.slice(0, 20)), `falta ${alumno.nombre}`);
			assert.ok(text.includes('Asistencia por alumno (continuación)'));
			assert.equal((text.match(/No\.\s+Nombre/g) || []).length, pages, 'encabezado de tabla en cada hoja');
			for (let i = 1; i <= pages; i++) assert.ok(text.includes(`Página ${i} de ${pages}`));
			assert.equal((text.match(/Directora de Prueba/g) || []).length, pages, 'línea de firma en cada hoja');
		});
	});
});

describe('cálculos', () => {
	test('porcentaje por alumno y resalte debajo de 80 %', () => {
		const fila = toAlumnoRow({ id: 1, nombre: 'A', grado: '1°A', dias_clase: 20, asistencias: 15, faltas: 5, retardos: '2', salidas_anticipadas: '0', fechas_falta: null });
		assert.equal(fila.porcentaje, 75);
		assert.equal(fila.bajo, true);
		assert.equal(toAlumnoRow({ id: 2, nombre: 'B', dias_clase: 0, asistencias: 0 }).porcentaje, null);
		assert.equal(toAlumnoRow({ id: 3, nombre: 'C', dias_clase: 5, asistencias: 4 }).bajo, false);
	});

	test('detalle: retardo, falta, salida anticipada y días antes del alta', () => {
		const alumno = { fechas_falta: ['2026-10-02'] };
		const registros = [
			{ tipo: 'entrada', estado: 'retardo', fecha_hora: '2026-10-05 13:20:00' },
			{ tipo: 'salida', estado: 'anticipada', fecha_hora: '2026-10-05 16:00:00' },
		];
		assert.deepEqual(buildDetail(alumno, ['2026-10-01', '2026-10-02', '2026-10-05'], registros), [
			{ fecha: '2026-10-01', entrada: null, salida: null, estado: 'Sin registro' },
			{ fecha: '2026-10-02', entrada: null, salida: null, estado: 'Falta' },
			{ fecha: '2026-10-05', entrada: '13:20', salida: '16:00', estado: 'Retardo · salida anticipada' },
		]);
	});

	test('nombre de archivo', () => {
		const base = { desde: '2026-11-01', hasta: '2026-11-30' };
		assert.equal(reportFilename({ ...base, grado: '1°A' }, 'pdf'), 'reporte-asistencia-1A-2026-11-01-al-2026-11-30.pdf');
		assert.equal(reportFilename({ ...base, grado: '2º B' }, 'csv'), 'reporte-asistencia-2-B-2026-11-01-al-2026-11-30.csv');
		assert.equal(reportFilename({ ...base, alumno: { id: 7 } }, 'pdf'), 'reporte-asistencia-alumno-7-2026-11-01-al-2026-11-30.pdf');
		assert.equal(reportFilename(base, 'pdf'), 'reporte-asistencia-todos-2026-11-01-al-2026-11-30.pdf');
	});
});
