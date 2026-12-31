import { BOM, csvCell } from '../asistencias/reporte.csv.js';

// Una fila por alumno y materia (fácil de filtrar en Excel). Mismo formato que el de asistencias:
// UTF-8 con BOM, comas, CRLF y celdas que empiezan con = + - @ escapadas con ' (inyección de fórmulas).
const decimal = value => (value === null ? '' : value.toFixed(1));
const row = cells => cells.map(csvCell).join(',');

export const generateGradesCsv = report => {
	const lines = [row(['No.', 'Alumno', 'Grupo', 'Semestre', 'Materia', 'Parcial 1', 'Parcial 2', 'Parcial 3', 'Suma', 'Estado'])];
	report.alumnos.forEach((alumno, index) => {
		for (const materia of alumno.materias) {
			lines.push(row([
				index + 1, `${alumno.nombre}${alumno.baja ? ' (baja)' : ''}`, report.grado, report.semestre.nombre, materia.nombre,
				...materia.parciales.map(decimal), decimal(materia.suma), materia.estado,
			]));
		}
	});
	return Buffer.from(`${BOM}${lines.join('\r\n')}\r\n`, 'utf8');
};
