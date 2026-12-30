import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inject } from './inject.js';
import { auth, createBd, CUENTAS, nuevaIp } from './bd-simulada.js';

// Datos de la escuela, cuentas del personal (contraseña temporal, renombrar, última directora) y la
// cola de Telegram (25/s y 1/s por chat), sin MySQL ni Telegram reales.
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { default: EscuelaService, ESCUELA_SIN_DATOS } = await import('../src/modules/escuela/escuela.service.js');
const { createPasswordTemporal } = await import('../src/modules/auth/auth.service.js');
const { problemaPassword } = await import('../src/utils/password-policy.js');
const { default: TelegramService, reiniciarRitmo, RITMO } = await import('../src/modules/notificaciones/telegram.service.js');
const { createCorreo } = await import('../src/modules/notificaciones/correo.service.js');

afterEach(() => { mock.restoreAll(); EscuelaService.olvidar(); reiniciarRitmo(); });

const ESCUELA_BD = { nombre: 'Telebachillerato de Prueba Núm. 7', nombre_corto: 'TBC 7', cct: '06ETK0007Q', direccion: 'Calle 1', turno: 'vespertino', logo_url: null };
const pedir = (method, url, { rol, body } = {}) => inject(app, { method, url, body, remoteAddress: nuevaIp('10.120'), headers: rol ? auth(rol) : {} });

describe('datos de la escuela', () => {
	test('GET /api/escuela/publica sin sesión: nombre, nombre corto, turno y logo (sin CCT ni dirección)', async () => {
		mock.method(db, 'query', createBd(async sql => (sql.includes('FROM escuela') ? [[ESCUELA_BD], {}] : [[], {}])).query);
		const res = await pedir('GET', '/api/escuela/publica');
		assert.equal(res.status, 200);
		assert.deepEqual(res.json.data, { nombre: ESCUELA_BD.nombre, nombre_corto: 'TBC 7', turno: 'vespertino', logo_url: null });
	});

	test('si la BD falla, textos neutros (nunca el nombre de otra escuela) y no truena', async () => {
		mock.method(db, 'query', async () => { throw new Error('BD caída'); });
		const res = await pedir('GET', '/api/escuela/publica');
		assert.equal(res.status, 200);
		assert.equal(res.json.data.nombre, ESCUELA_SIN_DATOS.nombre);
	});

	test('el manifest de la PWA usa el nombre de la BD', async () => {
		mock.method(db, 'query', createBd(async () => [[ESCUELA_BD], {}]).query);
		const res = await pedir('GET', '/api/escuela/manifest.webmanifest');
		assert.equal(res.status, 200);
		assert.match(res.headers['content-type'], /manifest\+json/);
		const manifest = JSON.parse(res.text);
		assert.equal(manifest.name, ESCUELA_BD.nombre);
		assert.equal(manifest.short_name, 'TBC 7');
		assert.equal(manifest.start_url, '/');
		// Íconos fijos de la app (public/ del frontend); el logo subido en "Datos de la escuela" no se usa aquí.
		assert.deepEqual(manifest.icons, [
			{ src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
			{ src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
			{ src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
		]);
	});

	test('PUT /api/escuela valida nombre, nombre corto, CCT y turno', async () => {
		const bd = createBd(async () => [[ESCUELA_BD], {}]);
		mock.method(db, 'query', bd.query);
		for (const body of [{ nombre: '', nombre_corto: 'X' }, { nombre: 'X', nombre_corto: 'Y'.repeat(41) }, { nombre: 'X', nombre_corto: 'Y', cct: '123' }, { nombre: 'X', nombre_corto: 'Y', turno: 'tarde' }]) {
			assert.equal((await pedir('PUT', '/api/escuela', { rol: 'directora', body })).status, 400, JSON.stringify(body));
		}
		assert.equal(bd.consultas.length, 0);
	});

	test('PUT /api/escuela guarda (CCT en mayúsculas, vacíos a NULL) y la caché toma el nombre nuevo', async () => {
		let guardado = null;
		const bd = createBd(async (sql, params) => {
			if (sql.startsWith('INSERT INTO escuela')) { guardado = params; return [{ affectedRows: 1 }]; }
			return [[guardado ? { ...ESCUELA_BD, nombre: guardado[0], nombre_corto: guardado[1], cct: guardado[2] } : ESCUELA_BD], {}];
		});
		mock.method(db, 'query', bd.query);
		const res = await pedir('PUT', '/api/escuela', { rol: 'directora', body: { nombre: ' Escuela Nueva ', nombre_corto: 'EN', cct: '06etk0001q', direccion: '  ', turno: 'matutino' } });
		assert.equal(res.status, 200, res.text);
		assert.deepEqual(guardado, ['Escuela Nueva', 'EN', '06ETK0001Q', null, 'matutino']);
		assert.equal(EscuelaService.actual().nombre, 'Escuela Nueva');
	});

	test('el escáner no puede ver ni cambiar los datos de la escuela', async () => {
		const bd = createBd();
		mock.method(db, 'query', bd.query);
		for (const [m, u] of [['GET', '/api/escuela'], ['PUT', '/api/escuela'], ['POST', '/api/escuela/logo'], ['DELETE', '/api/escuela/logo']]) {
			assert.equal((await pedir(m, u, { rol: 'escaner', body: m === 'PUT' ? { nombre: 'X', nombre_corto: 'Y' } : undefined })).status, 403, `${m} ${u}`);
		}
		assert.equal(bd.consultas.length, 0);
	});

	test('el aviso de Telegram y el correo llevan el nombre de la tabla escuela', async () => {
		EscuelaService.usar(ESCUELA_BD);
		const enviados = [];
		TelegramService.useBot({ sendMessage: async (chat, text) => { enviados.push(text); return {}; } });
		try {
			await TelegramService.notifyAttendance('900', 'Ana', { tipo: 'entrada', estado: 'puntual', fecha_hora: '2026-12-22 13:00:00' });
			await TelegramService.notifyAbsence('901', 'Beto', { fecha: '2026-12-22', hora_entrada: '13:00' });
		} finally { TelegramService.useBot(null); }
		assert.ok(enviados.every(text => text.includes(`🏫 ${ESCUELA_BD.nombre}`)), enviados.join('\n---\n'));
		const correos = [];
		await createCorreo({ transport: { sendMail: async m => correos.push(m) }, from: 'x@escuela.test' }).send({ to: 'a@b.test', subject: 'S', text: 'T', html: '<p>T</p>' });
		assert.match(correos[0].text, /Telebachillerato de Prueba Núm\. 7$/);
	});

	test('ningún archivo del código trae escrito el nombre de una escuela', async () => {
		const raiz = path.resolve('src');
		const archivos = [];
		const recorrer = async dir => {
			for (const entrada of await fs.readdir(dir, { withFileTypes: true })) {
				const ruta = path.join(dir, entrada.name);
				if (entrada.isDirectory()) await recorrer(ruta); else if (ruta.endsWith('.js')) archivos.push(ruta);
			}
		};
		await recorrer(raiz);
		for (const archivo of archivos) {
			const texto = await fs.readFile(archivo, 'utf8');
			assert.doesNotMatch(texto, /Guásimas|Telebachillerato Comunitario No\.|SCHOOL_NAME/, archivo);
		}
	});
});

describe('cuentas del personal', () => {
	test('la contraseña temporal: 3 grupos de 4 sin letras confusas y cumple la política', () => {
		for (let i = 0; i < 100; i++) {
			const temporal = createPasswordTemporal();
			assert.match(temporal, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
			assert.equal(problemaPassword(temporal), null);
		}
	});

	test('no se restablece la contraseña de otra directora (se apoderaría de su cuenta)', async () => {
		const otraDirectora = { id: 9, nombre: 'Otra directora', email: 'otra@prueba.test', rol: 'directora', activo: 1, password_cambiado_ts: null };
		const bd = createBd(async (sql, params) => (sql.startsWith('CALL sp_obtener_admin_por_id') && Number(params[0]) === 9 ? [[[otraDirectora], {}]] : [[], {}]));
		bd.query = (orig => async (sql, params) => (sql.startsWith('CALL sp_obtener_admin_por_id') && Number(params[0]) === 9 ? [[[otraDirectora], {}]] : orig(sql, params)))(bd.query);
		mock.method(db, 'query', bd.query);
		const res = await pedir('PATCH', '/api/auth/usuarios/9/password', { rol: 'directora' });
		assert.equal(res.status, 400);
		assert.ok(!bd.consultas.some(c => /UPDATE admins/.test(c.sql)));
	});

	test('restablecer sin contraseña genera una temporal (solo en la respuesta, sin caché) y obliga a cambiarla', async () => {
		const bd = createBd(async sql => {
			if (sql.startsWith('CALL sp_obtener_admin_por_id')) return [[[CUENTAS.escaner], {}]];
			return [[{ actualizados: 1 }], {}];
		});
		mock.method(db, 'query', bd.query);
		const res = await pedir('PATCH', '/api/auth/usuarios/2/password', { rol: 'directora' });
		assert.equal(res.status, 200, res.text);
		assert.match(res.json.data.password_temporal, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
		assert.equal(res.headers['cache-control'], 'no-store');
		assert.ok(bd.consultas.some(c => /debe_cambiar_password = TRUE/.test(c.sql) && /token_version = token_version \+ 1/.test(c.sql) && Number(c.params[1]) === 2), 'contraseña, sesiones y marca en una sola sentencia');
		assert.ok(!bd.consultas.some(c => JSON.stringify(c.params).includes(res.json.data.password_temporal)), 'la temporal no se guarda en claro');
	});

	test('con contraseña temporal solo puede ver su sesión, cambiarla o salir (403 en lo demás)', async () => {
		const temporal = { ...CUENTAS.escaner, debe_cambiar_password: 1 };
		mock.method(db, 'query', async (sql, params) => {
			if (sql.startsWith('CALL sp_obtener_admin_por_id')) return [[[Number(params[0]) === 2 ? temporal : CUENTAS.directora], {}]];
			if (sql.startsWith('CALL sp_revocar_sesiones_admin')) return [[]];
			return [[{ id: 1, dia_semana: 1 }], {}];
		});
		const escanear = await pedir('POST', '/api/asistencias/escanear', { rol: 'escaner', body: { token: 'qr' } });
		assert.equal(escanear.status, 403);
		assert.equal(escanear.json.data.debe_cambiar_password, true);
		assert.equal((await pedir('GET', '/api/horarios/dia', { rol: 'escaner' })).status, 403);
		assert.equal((await pedir('GET', '/api/auth/me', { rol: 'escaner' })).status, 200);
		assert.equal((await pedir('POST', '/api/auth/logout', { rol: 'escaner' })).status, 200);
		const cambiar = await pedir('PATCH', '/api/auth/password', { rol: 'escaner', body: { password_actual: 'x', password_nueva: 'corta' } });
		assert.equal(cambiar.status, 400, 'llega a la validación del cambio, no al 403');
	});

	test('el login avisa que debe cambiar la contraseña', async () => {
		const { DUMMY_PASSWORD_HASH } = await import('../src/modules/auth/auth.service.js');
		const bcrypt = (await import('bcrypt')).default;
		const hash = await bcrypt.hash('K7PQ-M3XA-9RTW', 4);
		mock.method(db, 'query', async sql => {
			if (sql.startsWith('CALL sp_obtener_admin_por_email')) return [[[{ ...CUENTAS.escaner, password_hash: hash, token_version: 0, debe_cambiar_password: 1 }], {}]];
			return [[]];
		});
		assert.ok(DUMMY_PASSWORD_HASH);
		const res = await pedir('POST', '/api/auth/login', { body: { email: CUENTAS.escaner.email, password: 'K7PQ-M3XA-9RTW' } });
		assert.equal(res.status, 200, res.text);
		assert.equal(res.json.data.user.debe_cambiar_password, true);
	});

	test('editar el nombre de una cuenta de escáner (y solo de escáner)', async () => {
		let nombre = CUENTAS.escaner.nombre;
		const bd = createBd(async (sql, params) => {
			if (sql.startsWith('UPDATE admins SET nombre')) { nombre = params[0]; return [{ affectedRows: 1 }]; }
			return [[{ actualizados: 1 }], {}];
		});
		bd.query = (orig => async (sql, params) => {
			if (sql.startsWith('CALL sp_obtener_admin_por_id') && Number(params[0]) === 2) return [[[{ ...CUENTAS.escaner, nombre }], {}]];
			return orig(sql, params);
		})(bd.query);
		mock.method(db, 'query', bd.query);
		const res = await pedir('PATCH', '/api/auth/usuarios/2', { rol: 'directora', body: { nombre: '  Portero Mañana ' } });
		assert.equal(res.status, 200, res.text);
		assert.equal(res.json.data.nombre, 'Portero Mañana');
		assert.equal((await pedir('PATCH', '/api/auth/usuarios/1', { rol: 'directora', body: { nombre: 'Otra' } })).status, 400);
		assert.equal((await pedir('PATCH', '/api/auth/usuarios/2', { rol: 'escaner', body: { nombre: 'X' } })).status, 403);
		assert.equal((await pedir('PATCH', '/api/auth/usuarios/2', { rol: 'directora', body: { nombre: '   ' } })).status, 400);
	});

	test('no se puede desactivar a la última directora activa (ni a sí misma)', async () => {
		const otraDirectora = { id: 9, nombre: 'Otra directora', email: 'otra@prueba.test', rol: 'directora', activo: 1, password_cambiado_ts: null };
		let otrasActivas = 0;
		const responder = async (sql, params) => {
			if (sql.startsWith('CALL sp_obtener_admin_por_id')) return [[[Number(params[0]) === 9 ? otraDirectora : CUENTAS.directora], {}]];
			if (sql.includes('FOR UPDATE')) return [Array.from({ length: otrasActivas }, (_, i) => ({ id: 20 + i })), {}];
			return [[]];
		};
		mock.method(db, 'query', responder);
		// La revisión y el cambio van en una transacción (conexión propia).
		mock.method(db, 'getConnection', async () => ({ query: responder, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} }));
		assert.equal((await pedir('PATCH', '/api/auth/usuarios/1/estado', { rol: 'directora', body: { activo: false } })).status, 400);
		const sola = await pedir('PATCH', '/api/auth/usuarios/9/estado', { rol: 'directora', body: { activo: false } });
		assert.equal(sola.status, 400);
		assert.match(sola.json.message, /sin una cuenta de directora/);
		otrasActivas = 1;
		assert.equal((await pedir('PATCH', '/api/auth/usuarios/9/estado', { rol: 'directora', body: { activo: false } })).status, 200);
	});
});

describe('cola de Telegram', () => {
	test('150 avisos con 2 tutores: nunca más de 25 por segundo ni 2 por segundo al mismo chat', async () => {
		const horas = [];
		mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
		try {
			TelegramService.useBot({ sendMessage: async chat => { horas.push([chat, Date.now()]); return {}; } });
			const envios = [];
			for (let i = 0; i < 150; i++) for (const t of [1, 2]) envios.push(TelegramService.deliver(`chat-${i}-${t}`, 'aviso'));
			// Además, 3 seguidos a un mismo chat.
			for (let i = 0; i < 3; i++) envios.push(TelegramService.deliver('chat-repetido', 'aviso'));
			await new Promise(setImmediate); // salen los que no esperan turno, antes de avanzar el reloj
			for (let t = 0; t < 20_000; t += 20) { mock.timers.tick(20); await new Promise(setImmediate); }
			await Promise.all(envios);
		} finally {
			mock.timers.reset();
			TelegramService.useBot(null);
		}
		assert.equal(horas.length, 303);
		const tiempos = horas.map(([, t]) => t).sort((a, b) => a - b);
		for (let i = RITMO.porSegundo; i < tiempos.length; i++) assert.ok(tiempos[i] - tiempos[i - RITMO.porSegundo] >= 1000, `más de 25 mensajes en 1 s cerca de ${tiempos[i]}`);
		const repetido = horas.filter(([chat]) => chat === 'chat-repetido').map(([, t]) => t);
		assert.ok(repetido[1] - repetido[0] >= 1000 && repetido[2] - repetido[1] >= 1000, repetido.join(','));
		// 300 distintos en ~12 s (25/s); los dos repetidos al mismo chat esperan su segundo y van al final.
		assert.ok(tiempos.at(-1) - tiempos[0] <= 15_000, `tardó ${tiempos.at(-1) - tiempos[0]} ms`);
	});
});
