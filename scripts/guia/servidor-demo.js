// Backend para tomar las capturas de la guía, SIN bot real de Telegram.
// Uso (desde la carpeta del backend): node scripts/guia/servidor-demo.js --bd-de-pruebas
// (normalmente lo arranca capturas.js). Escribe en la BD: mismas protecciones que capturas.js.
//
// - TELEGRAM_BOT_TOKEN vacío y TELEGRAM_POLLING=false: dotenv no sobrescribe variables ya definidas,
//   así que el token del .env NUNCA se usa y no se crea ningún bot que hable con Telegram.
// - En su lugar se pone un bot FALSO en memoria: no hace peticiones de red; cada mensaje que
//   "enviaría" se imprime como una línea  [TELEGRAM-FALSO] {"chatId":...,"text":...}  con el texto
//   real que arma el código. El aviso automático de "no llegó" tampoco arranca.
// - Por la entrada estándar acepta órdenes JSON, una por línea:
//     {"start": {"chatId": "...", "codigo": "..."}}  simula que alguien toca "Iniciar" en el bot
//     {"avisosFalta": true}                         corre una vez el aviso de "no llegó"
process.env.TELEGRAM_BOT_TOKEN = '';
process.env.TELEGRAM_POLLING = 'false';
// Después de fijar esas dos: dotenv llena el resto (BD, JWT_SECRET, SCHOOL_NAME) sin tocarlas.
await import('dotenv/config');
const { verificarEntorno } = await import('./seguridad.js');
verificarEntorno({ escribe: true });

const { default: TelegramService } = await import('../../src/modules/notificaciones/telegram.service.js');
const { handleStart } = await import('../../src/modules/notificaciones/telegram.bot.js');
const { sendAbsenceNotices } = await import('../../src/modules/asistencias/avisos.scheduler.js');

if (TelegramService.enabled) throw new Error('Hay un bot real activo: no se continúa');

const BOT_USERNAME = process.env.GUIA_BOT_USERNAME || 'AsistenciaEscuela_bot';
TelegramService.useBot({
	getMe: async () => ({ username: BOT_USERNAME }),
	sendMessage: async (chatId, text) => {
		console.log(`[TELEGRAM-FALSO] ${JSON.stringify({ chatId: String(chatId), text })}`);
		return { message_id: Date.now() };
	},
	onText: () => {},
	isPolling: () => false,
	stopPolling: async () => {},
});

await import('../../server.js');

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async chunk => {
	buffer += chunk;
	let index;
	while ((index = buffer.indexOf('\n')) >= 0) {
		const line = buffer.slice(0, index).trim();
		buffer = buffer.slice(index + 1);
		if (!line) continue;
		try {
			const order = JSON.parse(line);
			if (order.start) await handleStart(String(order.start.chatId), order.start.codigo);
			if (order.avisosFalta) console.log(`[AVISOS] ${JSON.stringify(await sendAbsenceNotices())}`);
			console.log('[ORDEN-OK]');
		} catch (error) {
			console.log(`[ORDEN-ERROR] ${error.message}`);
		}
	}
});
