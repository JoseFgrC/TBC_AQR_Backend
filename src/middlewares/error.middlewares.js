import { failure } from '../utils/responses.js';
import { describeError, logger } from '../utils/logger.js';

export class AppError extends Error {
	// details: errores de validación (se ocultan en producción).
	// data: contexto para la interfaz (p. ej. el alumno del QR); se envía siempre.
	constructor(message, statusCode = 500, details = undefined, data = undefined) {
		super(message);
		this.statusCode = statusCode;
		this.details = details;
		this.data = data;
		this.isOperational = true;
	}
}

export const BD_DESACTUALIZADA = 'El sistema necesita una actualización de la base de datos. Avisa a quien administra el sistema.';

// Traduce errores de MySQL conocidos (SIGNAL de los procedimientos, duplicados, FKs) a respuestas 4xx.
const fromDatabase = error => {
	if (error.sqlState === '45000') return new AppError(error.sqlMessage, 400);
	if (error.code === 'ER_DUP_ENTRY') return new AppError('El registro ya existe (valor duplicado)', 409);
	if (error.code === 'ER_NO_REFERENCED_ROW_2') return new AppError('Referencia inválida a otro registro', 400);
	if (error.code === 'ER_ROW_IS_REFERENCED_2') return new AppError('El registro está en uso por otros datos', 409);
	// Errores de express.json (body-parser).
	if (error.type === 'entity.too.large') return new AppError('El cuerpo de la petición es demasiado grande', 413);
	if (error.type === 'encoding.unsupported') return new AppError('No se aceptan cuerpos comprimidos', 415);
	if (error.type === 'entity.parse.failed') return new AppError('El cuerpo no es JSON válido', 400);
	// La BD no tiene un procedimiento, tabla o columna que el código usa: falta aplicar una migración.
	if (['ER_SP_DOES_NOT_EXIST', 'ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
		logger.error(`Falta aplicar migraciones de database/migraciones/ (MySQL ${error.code}). Corre deploy/actualizar.sh o aplica la migración pendiente.`);
		return new AppError(BD_DESACTUALIZADA, 503);
	}
	if (error.name === 'MulterError') return new AppError(error.code === 'LIMIT_FILE_SIZE' ? 'La imagen supera 5 MB' : error.message, 400);
	return error;
};

export const notFound = (_req, _res, next) => next(new AppError('Ruta no encontrada', 404));

export const errorHandler = (rawError, _req, res, _next) => {
	const error = fromDatabase(rawError);
	const status = error.statusCode || 500;
	// Sin error.sql ni valores de la consulta (B4).
	if (status >= 500) logger.error(describeError(error));
	return failure(res, status === 500 ? 'Error interno del servidor' : error.message, status,
		process.env.NODE_ENV === 'production' ? undefined : error.details,
		status === 500 ? undefined : error.data);
};
