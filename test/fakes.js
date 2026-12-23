// Repositorio en memoria con las mismas reglas que recuperacion.repository.js (vencimiento con el reloj,
// intento gastado antes de comparar, borrado que solo gana uno) y un Telegram que guarda lo enviado.
export const createClock = (start = Date.UTC(2026, 9, 26, 15, 0)) => ({ now: start, advance(minutes) { this.now += minutes * 60_000; } });

export const createFakeRepo = clock => {
	const cuentas = [
		{ id: 1, nombre: 'Directora de Prueba', email: 'directora@escuela.test', rol: 'directora', activo: 1, telegram_chat_id: '900111' },
		{ id: 2, nombre: 'Directora Sin Telegram', email: 'sintelegram@escuela.test', rol: 'directora', activo: 1, telegram_chat_id: null },
		{ id: 3, nombre: 'Portero', email: 'entrada@escuela.test', rol: 'escaner', activo: 1, telegram_chat_id: '900333' },
		{ id: 4, nombre: 'Directora anterior', email: 'inactiva@escuela.test', rol: 'directora', activo: 0, telegram_chat_id: '900444' },
	].map(cuenta => ({ ...cuenta, password_hash: 'original', vinculado_en: cuenta.telegram_chat_id ? 'antes' : null }));
	const codigos = new Map();
	const key = (id, tipo) => `${id}:${tipo}`;
	const byId = id => cuentas.find(cuenta => cuenta.id === id) ?? null;
	const tick = () => new Promise(resolve => setImmediate(resolve));

	return {
		cuentas,
		codigos,
		async findActiveByEmail(email) {
			await tick();
			return cuentas.find(c => c.email === email.toLowerCase() && c.activo) ?? null;
		},
		async findDirectoraByEmail(email) {
			await tick();
			return cuentas.find(c => c.email === email.toLowerCase() && c.rol === 'directora' && c.activo) ?? null;
		},
		async passwordHash(id) { return byId(id)?.password_hash ?? null; },
		async findAdminById(id) { const cuenta = byId(id); return cuenta && { ...cuenta }; },
		async telegramStatus(id) {
			const cuenta = byId(id);
			return cuenta && { vinculado: cuenta.telegram_chat_id ? 1 : 0, telegram_vinculado_en: cuenta.vinculado_en };
		},
		async saveCode(id, tipo, codigoHash, minutes) {
			codigos.set(key(id, tipo), { id_admin: id, tipo, codigo_hash: codigoHash, intentos: 0, expira: clock.now + minutes * 60_000 });
			return new Date(clock.now + minutes * 60_000).toISOString();
		},
		async takeAttempt(id, tipo, max) {
			await tick();
			const row = codigos.get(key(id, tipo));
			if (!row || row.intentos >= max || row.expira <= clock.now) return null;
			row.intentos += 1;
			return { codigo_hash: row.codigo_hash, intentos: row.intentos, vencido: 0 };
		},
		async deleteCode(id, tipo, codigoHash) {
			await tick();
			const row = codigos.get(key(id, tipo));
			if (!row || row.codigo_hash !== codigoHash) return false;
			codigos.delete(key(id, tipo));
			return true;
		},
		async deleteCodes(id, tipo = null) {
			for (const [k, row] of codigos) if (row.id_admin === id && (!tipo || row.tipo === tipo)) codigos.delete(k);
		},
		async findLinkCode(codigoHash) {
			for (const row of codigos.values()) {
				const cuenta = byId(row.id_admin);
				if (row.tipo === 'vincular_telegram' && row.codigo_hash === codigoHash && row.expira > clock.now && cuenta.rol === 'directora' && cuenta.activo) {
					return { id_admin: cuenta.id, nombre: cuenta.nombre };
				}
			}
			return null;
		},
		async linkTelegram(id, chatId) {
			if (cuentas.some(c => c.id !== id && c.telegram_chat_id === chatId)) throw Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
			Object.assign(byId(id), { telegram_chat_id: chatId, vinculado_en: 'ahora' });
		},
		async unlinkTelegram(id) { Object.assign(byId(id), { telegram_chat_id: null, vinculado_en: null }); },
		async changePassword(id, passwordHash) { byId(id).password_hash = passwordHash; },
	};
};

export const createFakeTelegram = () => ({
	enabled: true,
	sent: [],
	fail: false,
	async username() { return 'aqr_prueba_bot'; },
	async notify(chatId, text) {
		if (this.fail) throw new Error('ETELEGRAM: 502 Bad Gateway');
		this.sent.push({ chatId, text });
		return true;
	},
});

export const lastCode = telegram => telegram.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? null;

// Correo falso: guarda lo "enviado" (to, subject, text, html). enabled = SMTP configurado.
export const createFakeCorreo = () => ({
	enabled: true,
	sent: [],
	async send(mensaje) {
		this.sent.push(mensaje);
		return true;
	},
});

export const lastMailCode = correo => correo.sent.at(-1)?.text.match(/\b(\d{6})\b/)?.[1] ?? null;
