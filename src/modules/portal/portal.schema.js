import { booleanField, intField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';
import { passwordField } from '../../utils/password-policy.js';

// Portal del alumno. Ninguna ruta recibe el id del alumno: sale del token.
export const activarSchema = objectSchema({
	numero: stringField('numero', { max: 12 }),
	codigo: stringField('codigo', { max: 20 }),
	password: passwordField('password'),
});
export const loginSchema = objectSchema({
	numero: stringField('numero', { max: 12 }),
	password: stringField('password', { max: 100 }),
});
export const passwordSchema = objectSchema({
	password_actual: stringField('password_actual', { max: 100 }),
	password_nueva: passwordField('password_nueva'),
});
export const calificacionesSchema = objectSchema({ id_semestre: intField('id_semestre', { required: false }) });
export const asistenciaSchema = objectSchema({
	mes: (value, errors) => {
		if (value != null && value !== '' && !(typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value))) errors.push({ field: 'mes', message: 'Formato YYYY-MM' });
	},
});

// Directora (montadas en /api/alumnos).
const hojasCampos = objectSchema({
	id_alumno: intField('id_alumno', { required: false }),
	id_grupo: intField('id_grupo', { required: false }),
	incluir_activas: booleanField('incluir_activas', { required: false }),
});
// Un alumno (id_alumno) o un grupo (id_grupo), no los dos.
export const hojasSchema = input => {
	const result = hojasCampos(input);
	if (!result.ok) return result;
	const cuantos = [input?.id_alumno, input?.id_grupo].filter(value => value != null && value !== '').length;
	return cuantos === 1 ? result : { ok: false, errors: [{ field: 'id_grupo', message: 'Envía id_alumno o id_grupo (uno de los dos)' }] };
};
export const accesoSchema = objectSchema({ activo: booleanField('activo') });
export const estadosSchema = objectSchema({ id_grupo: intField('id_grupo', { required: false }) });
