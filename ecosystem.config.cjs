// Configuración de PM2 para producción: pm2 startOrReload ecosystem.config.cjs --update-env
// No lleva secretos: el backend los lee del .env (chmod 600) de esta misma carpeta.
module.exports = {
	apps: [{
		// Una escuela por proceso: otra instalación en el mismo servidor usa otro nombre (PM2_APP, que
		// deploy/03-backend.sh toma de instancia.env).
		name: process.env.PM2_APP || 'aqr-api',
		script: 'server.js',
		// cwd fijo: dotenv busca .env y las fotos se guardan en ./uploads relativo a esta carpeta,
		// aunque PM2 se arranque desde otro directorio o al reiniciar el servidor.
		cwd: __dirname,
		// Un solo proceso: el bot de Telegram (polling) y el aviso de "no llegó" no admiten copias,
		// y los límites de peticiones viven en memoria.
		exec_mode: 'fork',
		instances: 1,
		autorestart: true,
		// En la prueba de capacidad (2026-12-23) el backend llegó a ~340 MB con el panel generando PDF a la
		// vez que los escaneos: con 300M PM2 lo habría reiniciado a media jornada.
		max_memory_restart: '500M',
		// Tiempo que PM2 espera el apagado ordenado (SIGINT) antes de matar el proceso; el backend
		// se fuerza a salir a los 8 s (src/utils/shutdown.js).
		kill_timeout: 10000,
		// Reinicios rápidos seguidos: espera creciente en lugar de reiniciar en bucle.
		exp_backoff_restart_delay: 200,
		time: true,
		env: {
			NODE_ENV: 'production',
			// Mismo "hoy" que MySQL (AUDITORIA.md, A2).
			TZ: 'America/Mexico_City',
		},
	}],
};
