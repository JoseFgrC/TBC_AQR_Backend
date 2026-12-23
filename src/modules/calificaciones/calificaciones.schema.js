import { booleanField, intField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';

// Un grupo entero (40 alumnos x 12 materias = 480 celdas) cabe en un lote.
export const MAX_LOTE = 1000;
export const MAX_GRUPOS = 100;

// 0 a 10 con un decimal como máximo (8.5 sí; 8.75 no). null = borrar la calificación.
export const isCalificacion = value => typeof value === 'number' && Number.isFinite(value)
	&& value >= 0 && value <= 10 && Math.abs(value * 10 - Math.round(value * 10)) < 1e-9;

const gruposField = (value, errors) => {
	if (value == null) return;
	if (!Array.isArray(value)) return errors.push({ field: 'grupos', message: 'Debe ser una lista' });
	if (value.length > MAX_GRUPOS) return errors.push({ field: 'grupos', message: `Máximo ${MAX_GRUPOS} grupos` });
	// ids de grupos del catálogo (activos; el SP lo comprueba).
	value.forEach((id, index) => intField(`grupos[${index}]`)(id, errors));
};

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

export const createMateriaSchema = objectSchema({
	nombre: stringField('nombre', { max: 100 }),
	grupos: gruposField,
});

export const updateMateriaSchema = objectSchema({
	nombre: stringField('nombre', { required: false, max: 100 }),
	activo: booleanField('activo', { required: false }),
	grupos: gruposField,
});

export const cicloSchema = objectSchema({ nombre: stringField('nombre', { max: 60 }) });
export const periodoSchema = objectSchema({ abierto: booleanField('abierto') });

export const capturaSchema = objectSchema({
	id_grupo: intField('id_grupo'),
	id_periodo: intField('id_periodo'),
});

export const loteSchema = objectSchema({
	id_periodo: intField('id_periodo'),
	calificaciones: calificacionesField,
});

export const boletaSchema = objectSchema({ id_ciclo: intField('id_ciclo') });
export const historialSchema = objectSchema({ id_alumno: intField('id_alumno') });
export const reporteSchema = objectSchema({
	id_grupo: intField('id_grupo'),
	id_ciclo: intField('id_ciclo'),
});
