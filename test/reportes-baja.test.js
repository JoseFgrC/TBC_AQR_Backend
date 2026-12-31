import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAlumnoRow } from '../src/modules/asistencias/reporte.service.js';
import { generateAttendanceCsv } from '../src/modules/asistencias/reporte.csv.js';
import { generateGradesCsv } from '../src/modules/calificaciones/reporte.csv.js';

// Decisión del 2026-12-21: los reportes conservan a los alumnos dados de baja, marcados "(baja)".
const fila = activo => ({ id: 5, nombre: 'Elena Paz', grado: '2°B', activo, dias_clase: 4, asistencias: 3, faltas: 1, retardos: 0, salidas_anticipadas: 0, fechas_falta: '2026-12-02' });

test('toAlumnoRow marca la baja solo con activo = 0', () => {
	assert.equal(toAlumnoRow(fila(0)).baja, true);
	assert.equal(toAlumnoRow(fila(1)).baja, false);
	assert.equal(toAlumnoRow({ ...fila(1), activo: undefined }).baja, false);
});

test('CSV de asistencia: "Elena Paz (baja)"', () => {
	const alumnos = [toAlumnoRow(fila(0)), toAlumnoRow({ ...fila(1), id: 6, nombre: 'Ana López' })];
	const csv = generateAttendanceCsv({ desde: '2026-12-01', hasta: '2026-12-05', alumnos, resumen: {}, dias_habiles: [], detalle: null }).toString('utf8');
	assert.match(csv, /Elena Paz \(baja\)/);
	assert.doesNotMatch(csv, /Ana López \(baja\)/);
});

test('CSV de calificaciones: "Elena Paz (baja)"', () => {
	const materia = { id: 1, nombre: 'Matemáticas', parciales: [8, 9, null], suma: 17, estado: 'Pendiente' };
	const csv = generateGradesCsv({ grado: '2°B', semestre: { nombre: 'Semestre' }, materias: [{ id: 1, nombre: 'Matemáticas' }], alumnos: [{ id: 5, nombre: 'Elena Paz', baja: true, materias: [materia] }] }).toString('utf8');
	assert.match(csv, /Elena Paz \(baja\)/);
});
