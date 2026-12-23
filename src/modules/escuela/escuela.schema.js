import { enumField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';
import { TURNOS } from './escuela.service.js';

// CCT de la SEP: 2 dígitos de entidad, 3 letras, 4 dígitos y 1 letra (p. ej. 06ETK0001Q). Opcional.
export const CCT = /^\d{2}[A-Z]{3}\d{4}[A-Z]$/;

export const escuelaSchema = objectSchema({
	nombre: stringField('nombre', { max: 150 }),
	nombre_corto: stringField('nombre_corto', { max: 40 }),
	cct: (value, errors) => {
		if (value == null || value === '') return;
		if (typeof value !== 'string' || !CCT.test(value.trim().toUpperCase())) errors.push({ field: 'cct', message: 'CCT inválida (10 caracteres, p. ej. 06ETK0001Q)' });
	},
	direccion: stringField('direccion', { required: false, max: 255 }),
	turno: enumField('turno', TURNOS, { required: false }),
});
