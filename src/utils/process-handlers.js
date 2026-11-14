import { logger } from './logger.js';

// Texto para el log: el stack si es un Error (sin error.sql ni los valores de la consulta), o el valor.
const describe = error => (error instanceof Error ? error.stack ?? `${error.name}: ${error.message}` : String(error));

// Red de seguridad del proceso (AUDITORIA.md, A1):
// - unhandledRejection: se registra y el servidor sigue (desde Node 15 terminaría el proceso).
// - uncaughtException: el estado ya no es confiable; se registra y se sale con código 1 para que PM2
//   lo reinicie limpio.
export const installProcessHandlers = ({ log = logger, exit = code => process.exit(code) } = {}) => {
	process.on('unhandledRejection', reason => {
		log.error('Promesa rechazada sin manejar (el servidor sigue):', describe(reason));
	});
	process.on('uncaughtException', error => {
		log.error('Excepción no capturada; el proceso se reinicia:', describe(error));
		exit(1);
	});
};
