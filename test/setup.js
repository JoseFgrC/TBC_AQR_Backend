// Se importa PRIMERO en cada archivo de prueba que carga src/config/env.js.
// Las pruebas no leen el .env (no cargan dotenv): usan un secreto propio y nunca el de tu máquina,
// y no arrancan el bot de Telegram. src/config/env.js exige JWT_SECRET (AUDITORIA.md, C1).
process.env.JWT_SECRET = 'secreto-solo-para-pruebas-automaticas-0123456789';
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TRUST_PROXY;
