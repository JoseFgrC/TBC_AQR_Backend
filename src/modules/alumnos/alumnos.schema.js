import { booleanField, enumField, intField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';

const parentescoField = name => stringField(name, { required: false, max: 30 });

const tutoresField = (value, errors) => {
	if (value == null) return;
	if (!Array.isArray(value)) return errors.push({ field: 'tutores', message: 'Debe ser una lista' });
	value.forEach((tutor, index) => {
		intField(`tutores[${index}].id_padre`)(tutor?.id_padre, errors);
		parentescoField(`tutores[${index}].parentesco`)(tutor?.parentesco, errors);
	});
};

// Sin foto_url: la foto solo entra por POST /alumnos/:id/foto (AUDITORIA.md, M1).
// El grupo se elige del catálogo (id_grupo de un grupo activo); ya no se escribe como texto.
export const createAlumnoSchema = objectSchema({
	nombre: stringField('nombre', { max: 150 }),
	id_grupo: intField('id_grupo'),
	tutores: tutoresField,
});

// El nombre es opcional al editar, pero si viene no puede quedar vacío.
const nombreOpcional = (value, errors) => {
	if (value !== undefined) stringField('nombre', { max: 150 })(value, errors);
};

// motivo_baja al dar de baja: 'baja' (por defecto) o 'egreso' (terminó el 6° semestre). Los dos siguen los mismos
// plazos de conservación (limpieza.service.js).
export const MOTIVOS_BAJA = ['baja', 'egreso'];

export const updateAlumnoSchema = objectSchema({
	nombre: nombreOpcional,
	id_grupo: intField('id_grupo', { required: false }),
	activo: booleanField('activo', { required: false }),
	motivo_baja: enumField('motivo_baja', MOTIVOS_BAJA, { required: false }),
});

export const tutorSchema = objectSchema({
	id_padre: intField('id_padre'),
	parentesco: parentescoField('parentesco'),
});
