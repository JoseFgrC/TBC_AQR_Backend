import { booleanField, intField, objectSchema } from '../../middlewares/validate.middlewares.js';

// Un grupo por grado (1 a 6, semestre o grado); sin letra.
const gradoField = (value, errors) => {
	if (!Number.isInteger(value) || value < 1 || value > 6) errors.push({ field: 'grado', message: 'Debe ser un entero entre 1 y 6' });
};

export const grupoSchema = objectSchema({ grado: gradoField });
export const estadoSchema = objectSchema({ activo: booleanField('activo') });

// Mover alumnos: lista de 1 a 500 ids y el grupo destino.
export const MAX_MOVER = 500;
const alumnosField = (value, errors) => {
	if (!Array.isArray(value) || !value.length) return errors.push({ field: 'alumnos', message: 'Elige al menos un alumno' });
	if (value.length > MAX_MOVER) return errors.push({ field: 'alumnos', message: `Máximo ${MAX_MOVER} alumnos a la vez` });
	value.forEach((id, index) => intField(`alumnos[${index}]`)(id, errors));
};
export const moverSchema = objectSchema({ alumnos: alumnosField, id_grupo: intField('id_grupo') });
export const promoverSchema = objectSchema({ id_grupo: intField('id_grupo') });
