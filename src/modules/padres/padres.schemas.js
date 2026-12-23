import { booleanField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';

export const createPadreSchema = objectSchema({
	nombre: stringField('nombre', { max: 150 }),
	telefono: stringField('telefono', { required: false, max: 20 }),
});

export const notificationSchema = objectSchema({ activo: booleanField('activo') });
// El chat_id de Telegram es un entero (negativo en grupos); cualquier otro texto sería un chat inexistente.
const chatIdField = (value, errors) => {
	const before = errors.length;
	stringField('telegram_chat_id', { max: 50 })(value, errors);
	if (errors.length === before && !/^-?\d{1,20}$/.test(value)) errors.push({ field: 'telegram_chat_id', message: 'Debe ser el número de chat de Telegram' });
};
export const telegramSchema = objectSchema({ telegram_chat_id: chatIdField });
