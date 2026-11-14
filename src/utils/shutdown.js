import { logger } from './logger.js';

// Apagado ordenado con SIGINT/SIGTERM (pm2 reload/stop, Ctrl+C) (AUDITORIA.md, B10):
// 1. deja de aceptar conexiones y espera las peticiones en curso (server.close);
// 2. detiene el aviso de "no llegó" y el polling del bot;
// 3. espera los avisos de escaneo que aún se están enviando;
// 4. cierra el pool de MySQL y sale con 0.
// Si algo se cuelga, a los timeoutMs corta las conexiones y sale con 1. PM2 espera kill_timeout
// (ecosystem.config.cjs) antes de matar el proceso: debe ser mayor que timeoutMs.
export const createShutdown = ({
	server, db, stopPolling = async () => {}, stopScheduler = () => {}, pending = async () => {},
	log = logger, exit = code => process.exit(code), timeoutMs = 8000,
}) => {
	let started = null;
	return signal => {
		if (started) return started;
		log.info(`${signal}: apagando el servidor...`);
		const timer = setTimeout(() => {
			log.error(`El apagado tardó más de ${timeoutMs} ms; se fuerza la salida`);
			server?.closeAllConnections?.();
			exit(1);
		}, timeoutMs);
		timer.unref?.();
		const step = async (name, fn) => {
			try { await fn(); } catch (error) { log.error(`Apagado: ${name}`, error?.code ?? error?.message ?? String(error)); }
		};
		started = (async () => {
			const closing = new Promise(resolve => (server ? server.close(() => resolve()) : resolve()));
			await step('aviso "no llegó"', stopScheduler);
			await step('bot de Telegram', stopPolling);
			await step('peticiones en curso', () => closing);
			await step('avisos pendientes', pending);
			await step('MySQL', () => db?.end());
			clearTimeout(timer);
			log.info('Servidor detenido');
			exit(0);
		})();
		return started;
	};
};
