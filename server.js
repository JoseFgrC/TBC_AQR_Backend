import 'dotenv/config';
import { installProcessHandlers } from './src/utils/process-handlers.js';
import app from './src/app.js';
import { env } from './src/config/env.js';
import './src/modules/notificaciones/telegram.bot.js';
import TelegramService from './src/modules/notificaciones/telegram.service.js';
import { startAbsenceScheduler } from './src/modules/asistencias/avisos.scheduler.js';

installProcessHandlers();

app.listen(env.port, env.host, () => {
	console.log(`[AQR] API ejecutándose en http://${env.host ?? 'localhost'}:${env.port}${env.apiPrefix}`);
	// Solo la instancia que escucha al bot envía los avisos de "no llegó".
	if (TelegramService.enabled && env.telegram.polling) startAbsenceScheduler();
});
