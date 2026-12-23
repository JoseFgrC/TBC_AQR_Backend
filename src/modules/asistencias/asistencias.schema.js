import { booleanField, dateField, intField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';

// confirmar_salida: el escáner confirmó la salida anticipada (si no, el SP responde 409 para preguntar).
export const scanSchema = objectSchema({ token: stringField('token', { max: 100 }), confirmar_salida: booleanField('confirmar_salida', { required: false }) });
export const summarySchema = objectSchema({ fecha: dateField('fecha') });
export const historySchema = objectSchema({
	desde: dateField('desde'),
	hasta: dateField('hasta'),
	alumnoId: intField('alumnoId', { required: false }),
});
// Reporte descargable: los filtros de /reporte más el grupo (id_grupo del catálogo).
export const reportFileSchema = objectSchema({
	desde: dateField('desde'),
	hasta: dateField('hasta'),
	alumnoId: intField('alumnoId', { required: false }),
	id_grupo: intField('id_grupo', { required: false }),
});
