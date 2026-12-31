import { booleanField, dateField, enumField, intField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';

// Un grupo entero (40 alumnos x 12 materias = 480 celdas) cabe en un lote.
export const MAX_LOTE = 1000;
// Materias que se pegan de una vez y asignaciones de una cuadrícula (100 materias x 6 grupos).
export const MAX_MATERIAS_LOTE = 50;
export const MAX_ASIGNACIONES = 600;
export const ESTADOS_SEMESTRE = ['actual', 'proximo', 'terminado'];
// Filtros de Boletas (y de sus descargas).
export const FILTROS_BOLETAS = ['todos', 'reprobadas', 'pendientes', 'aprobado'];

// 0 a 10 con un decimal como máximo (8.5 sí; 8.75 no). null = borrar la calificación.
export const isCalificacion = value => typeof value === 'number' && Number.isFinite(value)
	&& value >= 0 && value <= 10 && Math.abs(value * 10 - Math.round(value * 10)) < 1e-9;

const calificacionesField = (value, errors) => {
	if (!Array.isArray(value) || !value.length) return errors.push({ field: 'calificaciones', message: 'Debe ser una lista con al menos una calificación' });
	if (value.length > MAX_LOTE) return errors.push({ field: 'calificaciones', message: `Máximo ${MAX_LOTE} calificaciones por guardado` });
	const vistas = new Set();
	value.forEach((celda, index) => {
		const campo = name => `calificaciones[${index}].${name}`;
		intField(campo('id_alumno'))(celda?.id_alumno, errors);
		intField(campo('id_materia'))(celda?.id_materia, errors);
		if (!celda || !('calificacion' in celda)) errors.push({ field: campo('calificacion'), message: 'Campo requerido (null para borrarla)' });
		else if (celda.calificacion !== null && !isCalificacion(celda.calificacion)) {
			errors.push({ field: campo('calificacion'), message: 'Debe ser un número de 0 a 10 con un decimal como máximo' });
		}
		const clave = `${celda?.id_alumno}:${celda?.id_materia}`;
		if (vistas.has(clave)) errors.push({ field: campo('id_materia'), message: 'Calificación repetida en el lote' });
		vistas.add(clave);
	});
};

const nombresField = (value, errors) => {
	if (!Array.isArray(value) || !value.length) return errors.push({ field: 'nombres', message: 'Escribe al menos una materia' });
	if (value.length > MAX_MATERIAS_LOTE) return errors.push({ field: 'nombres', message: `Máximo ${MAX_MATERIAS_LOTE} materias a la vez` });
	value.forEach((nombre, index) => stringField(`nombres[${index}]`, { max: 100 })(nombre, errors));
};

const asignacionesField = (value, errors) => {
	if (!Array.isArray(value)) return errors.push({ field: 'asignaciones', message: 'Debe ser una lista' });
	if (value.length > MAX_ASIGNACIONES) return errors.push({ field: 'asignaciones', message: `Máximo ${MAX_ASIGNACIONES} asignaciones` });
	value.forEach((item, index) => {
		intField(`asignaciones[${index}].id_materia`)(item?.id_materia, errors);
		intField(`asignaciones[${index}].id_grupo`)(item?.id_grupo, errors);
	});
};

// En la query llega como texto: "true" o "false".
const queryBoolField = name => (value, errors) => {
	if (value != null && value !== '' && !['true', 'false'].includes(value)) errors.push({ field: name, message: 'Debe ser true o false' });
};

export const semestreSchema = objectSchema({
	nombre: stringField('nombre', { max: 60 }),
	fecha_inicio: dateField('fecha_inicio', { required: true }),
	fecha_fin: dateField('fecha_fin', { required: true }),
	copiar_de: intField('copiar_de', { required: false }),
	actual: booleanField('actual', { required: false }),
});

export const updateSemestreSchema = objectSchema({
	nombre: stringField('nombre', { required: false, max: 60 }),
	fecha_inicio: dateField('fecha_inicio'),
	fecha_fin: dateField('fecha_fin'),
	estado: enumField('estado', ESTADOS_SEMESTRE, { required: false }),
});

export const periodoSchema = objectSchema({ abierto: booleanField('abierto') });

export const materiasQuerySchema = objectSchema({ id_semestre: intField('id_semestre', { required: false }) });
export const materiasLoteSchema = objectSchema({ nombres: nombresField });
export const updateMateriaSchema = objectSchema({
	nombre: stringField('nombre', { required: false, max: 100 }),
	activo: booleanField('activo', { required: false }),
});
export const asignacionesSchema = objectSchema({ asignaciones: asignacionesField });

export const capturaSchema = objectSchema({
	id_grupo: intField('id_grupo'),
	id_periodo: intField('id_periodo'),
});

export const loteSchema = objectSchema({
	id_periodo: intField('id_periodo'),
	calificaciones: calificacionesField,
});

export const boletaSchema = objectSchema({ id_semestre: intField('id_semestre') });
export const historialSchema = objectSchema({ id_alumno: intField('id_alumno') });
export const reporteSchema = objectSchema({
	id_grupo: intField('id_grupo'),
	id_semestre: intField('id_semestre'),
	estado: enumField('estado', FILTROS_BOLETAS, { required: false }),
	q: stringField('q', { required: false, max: 100 }),
	bajas: queryBoolField('bajas'),
});
