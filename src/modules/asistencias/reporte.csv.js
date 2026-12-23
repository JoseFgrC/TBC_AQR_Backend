import { nombreConBaja } from './reporte.service.js';

// CSV para Excel: UTF-8 con BOM (sin él, Excel en Windows muestra "MarÃ­a"), separador coma,
// fin de línea CRLF y las mismas columnas que la tabla del PDF.
export const BOM = '﻿';

// Comillas cuando hace falta (coma, comillas, salto de línea). Un nombre que empiece con = + - @
// se antepone con ' para que Excel no lo ejecute como fórmula (inyección CSV).
export const csvCell = value => {
	let text = value === null || value === undefined ? '' : String(value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const row = cells => cells.map(csvCell).join(',');

export const generateAttendanceCsv = report => {
	const conGrupo = !report.grado && !report.alumno;
	const header = ['No.', 'Nombre', ...(conGrupo ? ['Grupo'] : []), 'Asistencias', 'Faltas', 'Retardos', 'Salidas anticipadas', '% de asistencia'];
	const lines = [row(header)];
	report.alumnos.forEach((alumno, index) => {
		lines.push(row([
			index + 1,
			nombreConBaja(alumno),
			...(conGrupo ? [alumno.grado] : []),
			alumno.asistencias,
			alumno.faltas,
			alumno.retardos,
			alumno.salidas_anticipadas,
			// Número (con punto decimal, como en México) para que Excel pueda ordenar y promediar.
			alumno.porcentaje === null ? '' : alumno.porcentaje.toFixed(1),
		]));
	});
	return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
};
