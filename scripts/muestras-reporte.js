// Genera un reporte de asistencia de MUESTRA (PDF y CSV) con datos falsos, sin MySQL, en ./muestras.
// Uso: node scripts/muestras-reporte.js
// Grupo 1°A de 25 alumnos, octubre de 2026, con faltas, retardos y salidas anticipadas variadas.
import fs from 'node:fs/promises';
import path from 'node:path';

process.env.JWT_SECRET ||= 'muestras-sin-uso-0123456789-0123456789';

const { db } = await import('../src/config/db.js');
// Nombre de escuela de muestra (sin MySQL): se fija en la caché de los datos de la escuela.
const { default: EscuelaService } = await import('../src/modules/escuela/escuela.service.js');
EscuelaService.usar({ nombre: 'Telebachillerato Comunitario Núm. 123 "San José"', nombre_corto: 'TBC 123 San José' });
const { buildReport, reportFilename } = await import('../src/modules/asistencias/reporte.service.js');
const { generateAttendancePdf } = await import('../src/modules/asistencias/reporte.pdf.js');
const { generateAttendanceCsv } = await import('../src/modules/asistencias/reporte.csv.js');
const { GRUPOS, simularGrupo, responderReporte } = await import('../test/reporte-simulado.js');

// Ninguna consulta llega a MySQL: db.query responde con los datos simulados.
const grupo = simularGrupo({ total: 25, grado: '1°A', desde: '2026-10-01', hasta: '2026-10-31' });
db.query = responderReporte(grupo);

const OUT = path.resolve('muestras');
await fs.mkdir(OUT, { recursive: true });
const opciones = { today: '2026-11-14', now: new Date(2026, 10, 14, 10, 30) };
const firmante = 'Mtra. Laura Patricia Gómez Ruiz';

// El grupo va por id del catálogo (2026-12-22); en los datos simulados 1°A es el id 1.
const grupal = await buildReport({ desde: '2026-10-01', hasta: '2026-10-31', id_grupo: GRUPOS['1°A'] }, opciones);
const individual = await buildReport({ desde: '2026-10-01', hasta: '2026-10-31', alumnoId: grupal.alumnos.find(a => a.bajo).id }, opciones);

const archivos = [
	[reportFilename(grupal, 'pdf'), await generateAttendancePdf(grupal, { firmante })],
	[reportFilename(grupal, 'csv'), generateAttendanceCsv(grupal)],
	[reportFilename(individual, 'pdf'), await generateAttendancePdf(individual, { firmante })],
];
for (const [nombre, buffer] of archivos) {
	await fs.writeFile(path.join(OUT, nombre), buffer);
	console.log(`muestras/${nombre}`);
}
await db.end();
