import './setup.js';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// Portal del alumno sin MySQL: QR del celular, escaneo con los dos QR, confirmación de salida
// anticipada, reintentos de avisos, códigos de activación y calificaciones solo de parciales cerrados.
process.env.ALUMNO_QR_SECRET = 'secreto-del-qr-solo-para-pruebas-0123456789';
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { default: TelegramService } = await import('../src/modules/notificaciones/telegram.service.js');
const { notifyTutors } = await import('../src/modules/asistencias/asistencias.service.js');
const cola = await import('../src/modules/asistencias/avisos.cola.js');
const qr = await import('../src/modules/portal/qr-dinamico.js');
const logic = await import('../src/modules/portal/cuentas.logic.js');
const { default: PortalService } = await import('../src/modules/portal/portal.service.js');
const { promedio } = await import('../src/modules/calificaciones/calificaciones.service.js');
const { validateQrSecret } = await import('../src/config/env.js');
const { logger } = await import('../src/utils/logger.js');

const esperar = ms => new Promise(resolve => setTimeout(resolve, ms));
afterEach(() => { mock.restoreAll(); cola.reiniciarCola(); qr.olvidarUsados(); });

describe('ALUMNO_QR_SECRET', () => {
	test('vacío desactiva el QR del celular; corto o igual a JWT_SECRET no arranca', () => {
		assert.equal(validateQrSecret('', 'x'.repeat(40)), null);
		assert.throws(() => validateQrSecret('corto', 'x'.repeat(40)), /mínimo 32/);
		assert.throws(() => validateQrSecret('y'.repeat(40), 'y'.repeat(40)), /igual a JWT_SECRET/);
		assert.equal(validateQrSecret(` ${'z'.repeat(40)} `, 'x'.repeat(40)), 'z'.repeat(40));
	});
});

describe('QR del celular (firma y vigencia)', () => {
	const ahora = Date.UTC(2026, 11, 22, 19, 0, 0);
	test('válido: devuelve el alumno y mide menos de 100 caracteres', () => {
		const { token } = qr.createQrDinamico(1234, { ahora });
		assert.ok(token.startsWith('A1.') && token.length < 100, token);
		assert.deepEqual(qr.verifyQrDinamico(token, { ahora: ahora + 29_000 }), { ok: true, idAlumno: 1234, vence: Math.floor(ahora / 1000) + 30 });
	});
	test('vence a los 30 s más 10 s de gracia', () => {
		const { token } = qr.createQrDinamico(7, { ahora });
		assert.equal(qr.verifyQrDinamico(token, { ahora: ahora + 40_000 }).ok, true);
		assert.deepEqual(qr.verifyQrDinamico(token, { ahora: ahora + 41_000 }), { ok: false, motivo: 'vencido' });
	});
	test('firma alterada, id cambiado o vencimiento alargado -> firma', () => {
		const { token } = qr.createQrDinamico(7, { ahora });
		const [p, id, vence, nonce, firma] = token.split('.');
		const otraLetra = firma.at(-1) === 'A' ? 'B' : 'A';
		const otroNonce = `${nonce.slice(0, -1)}${nonce.at(-1) === 'A' ? 'B' : 'A'}`;
		for (const alterado of [`${p}.${id}.${vence}.${nonce}.${firma.slice(0, -1)}${otraLetra}`, `${p}.8.${vence}.${nonce}.${firma}`,
			`${p}.${id}.${(parseInt(vence, 36) + 600).toString(36)}.${nonce}.${firma}`, `${p}.${id}.${vence}.${otroNonce}.${firma}`]) {
			assert.equal(qr.verifyQrDinamico(alterado, { ahora }).motivo, 'firma', alterado);
		}
	});
	test('firmado con otro secreto o mal formado -> rechazado (nunca "vencido")', () => {
		const { token } = qr.createQrDinamico(7, { ahora: ahora - 3_600_000, secreto: 'otro-secreto-de-al-menos-32-caracteres-xx' });
		assert.equal(qr.verifyQrDinamico(token, { ahora }).motivo, 'firma');
		for (const malo of ['A1.', 'A1.7.x', 'A1.7.abc.def', 'A1.7.abc.12345678.ghi.j', 'B1.7.abc.12345678.def', `A1.${'z'.repeat(9)}.abc.12345678.def`]) assert.equal(qr.verifyQrDinamico(malo).ok, false, malo);
	});
	test('dos QR pedidos en el mismo segundo son distintos (cada uno se usa una vez)', () => {
		const a = qr.createQrDinamico(7, { ahora });
		const b = qr.createQrDinamico(7, { ahora });
		assert.notEqual(a.token, b.token);
		assert.equal(a.vence, b.vence);
	});
});

describe('código de activación y número', () => {
	test('8 caracteres sin 0/O/1/I/L; se normaliza con guion, espacios y minúsculas', () => {
		for (let i = 0; i < 200; i++) assert.match(logic.createCodigo(), /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8}$/);
		assert.equal(logic.normalizeCodigo('abcd-efgh'), 'ABCDEFGH');
		assert.equal(logic.normalizeCodigo(' AB CD EF GH '), 'ABCDEFGH');
		assert.equal(logic.normalizeCodigo('ABCDEFG0'), null);
		assert.equal(logic.normalizeCodigo('ABCDEFG'), null);
		assert.equal(logic.formatCodigo('ABCDEFGH'), 'ABCD-EFGH');
	});
	test('número de 6 dígitos sin cero al inicio', () => {
		for (let i = 0; i < 200; i++) assert.ok(logic.isNumero(logic.createNumero()));
		assert.equal(logic.isNumero('012345'), false);
	});
	test('el hash del código es HMAC (64 hex) y no el SHA-256 simple', async () => {
		const { createHash } = await import('node:crypto');
		assert.match(logic.hashCodigo('ABCDEFGH'), /^[0-9a-f]{64}$/);
		assert.notEqual(logic.hashCodigo('ABCDEFGH'), createHash('sha256').update('ABCDEFGH').digest('hex'));
	});
	test('estado de la cuenta', () => {
		const base = { activo: 1, alumno_activo: 1, activada: 0, codigo_pendiente: 0, codigo_vigente: 0, bloqueo_temporal: 0 };
		assert.equal(logic.estadoCuenta(null), 'sin_codigo');
		assert.equal(logic.estadoCuenta({ ...base, codigo_pendiente: 1, codigo_vigente: 1 }), 'pendiente');
		assert.equal(logic.estadoCuenta({ ...base, codigo_pendiente: 1 }), 'vencido');
		assert.equal(logic.estadoCuenta({ ...base, activada: 1 }), 'activa');
		assert.equal(logic.estadoCuenta({ ...base, activada: 1, activo: 0 }), 'bloqueada');
		assert.equal(logic.estadoCuenta({ ...base, activada: 1, alumno_activo: 0 }), 'bloqueada');
		assert.equal(logic.estadoCuenta({ ...base, activada: 1, bloqueo_temporal: 1 }), 'bloqueada');
	});
});

// ---------- Escaneo con el QR del celular ----------
const REGISTRO = { id: 7, nombre: 'Ana', grado: '1°', foto_url: null, id_asistencia: 900, tipo_registrado: 'entrada', estado: 'puntual', hora_programada: '13:00', fecha_hora: '2026-12-22 12:58:00' };
const alumnoBd = (extra = {}) => ({ id: 7, qr_token: 'qrAna', activo: 1, acceso: 1, ...extra });
const bdEscaneo = ({ alumno = alumnoBd(), sp } = {}) => createBd(async (sql, params) => {
	if (sql.includes('LEFT JOIN alumno_cuentas c ON c.id_alumno = a.id WHERE a.id = ?')) return [alumno ? [alumno] : [], {}];
	if (sql.startsWith('CALL sp_registrar_asistencia')) return sp ? sp(params) : [[[REGISTRO], [], {}]];
	if (sql.includes('WHERE a.qr_token = ?')) return [[{ id: 7, nombre: 'Ana', grado: '1°', foto_url: null, entrada: '13:00', salida: null, salida_permitida_desde: '13:10', hora_salida: '18:00' }], {}];
	throw new Error(`inesperada: ${sql}`);
});
const escanear = body => inject(app, { method: 'POST', url: '/api/asistencias/escanear', remoteAddress: nuevaIp(), headers: auth('escaner'), body });
const llamadasSp = bd => bd.consultas.filter(c => c.sql.startsWith('CALL sp_registrar_asistencia'));

describe('escáner con el QR del celular', () => {
	test('válido: registra con el qr_token del alumno', async () => {
		const bd = bdEscaneo();
		mock.method(db, 'query', bd.query);
		const res = await escanear({ token: qr.createQrDinamico(7).token });
		assert.equal(res.status, 201, res.text);
		assert.deepEqual(llamadasSp(bd).map(c => c.params), [['qrAna', 2, false]]);
	});
	test('el QR fijo de la credencial impresa sigue funcionando igual', async () => {
		const bd = bdEscaneo();
		mock.method(db, 'query', bd.query);
		assert.equal((await escanear({ token: 'qrAna' })).status, 201);
		assert.deepEqual(llamadasSp(bd).map(c => c.params), [['qrAna', 2, false]]);
	});
	test('firma alterada -> 400 "QR no reconocido" sin llamar al SP', async () => {
		const bd = bdEscaneo();
		mock.method(db, 'query', bd.query);
		const { token } = qr.createQrDinamico(7);
		const res = await escanear({ token: `${token.slice(0, -1)}${token.at(-1) === 'A' ? 'B' : 'A'}` });
		assert.equal(res.status, 400);
		assert.equal(res.json.message, 'QR no reconocido');
		assert.equal(bd.consultas.length, 0);
	});
	test('vencido -> 400 "vencido" sin llamar al SP', async () => {
		const bd = bdEscaneo();
		mock.method(db, 'query', bd.query);
		const res = await escanear({ token: qr.createQrDinamico(7, { ahora: Date.now() - 60_000 }).token });
		assert.equal(res.status, 400);
		assert.match(res.json.message, /vencido/);
		assert.equal(llamadasSp(bd).length, 0);
	});
	test('alumno dado de baja -> 400 "Alumno inactivo" con su nombre', async () => {
		const bd = bdEscaneo({ alumno: alumnoBd({ activo: 0 }) });
		mock.method(db, 'query', bd.query);
		const res = await escanear({ token: qr.createQrDinamico(7).token });
		assert.equal(res.status, 400);
		assert.equal(res.json.message, 'Alumno inactivo');
		assert.equal(res.json.data.alumno.nombre, 'Ana');
		assert.equal(llamadasSp(bd).length, 0);
	});
	test('acceso al portal desactivado -> 400', async () => {
		const bd = bdEscaneo({ alumno: alumnoBd({ acceso: 0 }) });
		mock.method(db, 'query', bd.query);
		const res = await escanear({ token: qr.createQrDinamico(7).token });
		assert.equal(res.status, 400);
		assert.match(res.json.message, /portal está desactivado/);
	});
	test('el mismo QR dos veces seguidas: el segundo se rechaza "ya se usó"', async () => {
		const bd = bdEscaneo();
		mock.method(db, 'query', bd.query);
		const { token } = qr.createQrDinamico(7);
		assert.equal((await escanear({ token })).status, 201);
		const segundo = await escanear({ token });
		assert.equal(segundo.status, 400);
		assert.match(segundo.json.message, /ya se usó/);
		assert.equal(llamadasSp(bd).length, 1);
	});
	test('el mismo QR leído dos veces al mismo tiempo: solo uno llega a registrar', async () => {
		const bd = bdEscaneo();
		const lenta = bd.query;
		bd.query = async (sql, params) => { if (sql.includes('LEFT JOIN alumno_cuentas')) await new Promise(r => setTimeout(r, 20)); return lenta(sql, params); };
		mock.method(db, 'query', bd.query);
		const { token } = qr.createQrDinamico(7);
		const [a, b] = await Promise.all([escanear({ token }), escanear({ token })]);
		assert.deepEqual([a.status, b.status].sort(), [201, 400]);
		assert.match([a, b].find(r => r.status === 400).json.message, /ya se usó/);
		assert.equal(llamadasSp(bd).length, 1);
	});
	test('si el alumno está de baja, el QR no queda gastado', async () => {
		const bd = bdEscaneo({ alumno: alumnoBd({ activo: 0 }) });
		mock.method(db, 'query', bd.query);
		const { token } = qr.createQrDinamico(7);
		await escanear({ token });
		assert.equal(qr.yaUsado(token), false);
	});
	test('si el SP rechaza (p. ej. no hay clases), el QR se puede volver a usar', async () => {
		let intento = 0;
		const bd = bdEscaneo({ sp: () => { intento++; if (intento === 1) throw Object.assign(new Error('x'), { sqlState: '45000', sqlMessage: 'Hoy no hay clases (Nochebuena)' }); return [[[REGISTRO], [], {}]]; } });
		mock.method(db, 'query', bd.query);
		const { token } = qr.createQrDinamico(7);
		assert.equal((await escanear({ token })).status, 400);
		assert.equal((await escanear({ token })).status, 201);
	});
});

describe('salida anticipada: el escáner confirma', () => {
	const sinConfirmar = params => {
		if (!params[2]) throw Object.assign(new Error('x'), { sqlState: '45000', sqlMessage: 'SALIDA_ANTICIPADA_SIN_CONFIRMAR' });
		return [[[{ ...REGISTRO, tipo_registrado: 'salida', estado: 'anticipada' }], [], {}]];
	};
	test('sin confirmar -> 409 con el nombre, la entrada y la hora de salida; con confirmar -> 201', async () => {
		const bd = bdEscaneo({ sp: sinConfirmar });
		mock.method(db, 'query', bd.query);
		const res = await escanear({ token: 'qrAna' });
		assert.equal(res.status, 409, res.text);
		assert.equal(res.json.message, '¿Registrar SALIDA anticipada de Ana?');
		assert.equal(res.json.data.confirmar_salida, true);
		assert.equal(res.json.data.hora_salida, '18:00');
		assert.equal(res.json.data.token_confirmacion, undefined, 'con la credencial impresa se reenvía el mismo QR');
		const ok = await escanear({ token: 'qrAna', confirmar_salida: true });
		assert.equal(ok.status, 201);
		assert.equal(ok.json.data.asistencia.estado, 'anticipada');
	});
	test('con el QR del celular: el 409 trae un QR de confirmación válido 2 min y no gasta el original', async () => {
		const bd = bdEscaneo({ sp: sinConfirmar });
		mock.method(db, 'query', bd.query);
		const { token } = qr.createQrDinamico(7);
		const res = await escanear({ token });
		assert.equal(res.status, 409);
		const confirmacion = res.json.data.token_confirmacion;
		const verificado = qr.verifyQrDinamico(confirmacion);
		assert.equal(verificado.idAlumno, 7);
		assert.ok(verificado.vence - Date.now() / 1000 > 100);
		assert.equal(qr.yaUsado(token), false);
		assert.equal((await escanear({ token: confirmacion, confirmar_salida: true })).status, 201);
	});
	test('confirmar_salida debe ser booleano', async () => {
		mock.method(db, 'query', bdEscaneo().query);
		assert.equal((await escanear({ token: 'qrAna', confirmar_salida: 'si' })).status, 400);
	});
});

// ---------- Avisos: ritmo y reintentos ----------
describe('avisos del escaneo: reintentos y 1 mensaje por segundo por chat', () => {
	beforeEach(() => mock.method(logger, 'warn', () => {}));

	test('falla temporal -> se reintenta y, al salir, se marca la asistencia', async () => {
		const marcas = [];
		mock.method(db, 'query', async (sql, params) => { marcas.push([sql, params]); return [[]]; });
		let llamadas = 0;
		mock.method(TelegramService, 'notifyAttendance', async () => { llamadas++; return llamadas < 3 ? { ok: false, permanent: false } : { ok: true, permanent: false }; });
		mock.timers.enable({ apis: ['setTimeout', 'Date'] });
		try {
			const enviados = await notifyTutors({ id: 41 }, 'Ana', [{ telegram_chat_id: '500' }], { timeoutMs: 1000 });
			assert.equal(enviados, 0);
			assert.equal(cola.reintentosPendientes(), 1);
			mock.timers.tick(cola.REINTENTOS_MS[0]);
			await new Promise(setImmediate); await new Promise(setImmediate);
			assert.equal(llamadas, 2);
			mock.timers.tick(cola.REINTENTOS_MS[1]);
			await new Promise(setImmediate); await new Promise(setImmediate);
			assert.equal(llamadas, 3);
		} finally { mock.timers.reset(); }
		await esperar(5);
		assert.deepEqual(marcas.map(([, p]) => p), [[41]]);
		assert.equal(cola.reintentosPendientes(), 0);
	});

	test('máximo 3 reintentos, todos dentro de 10 minutos', async () => {
		assert.equal(cola.REINTENTOS_MS.length, 3);
		assert.ok(cola.REINTENTOS_MS.reduce((a, b) => a + b, 0) <= 10 * 60_000);
		let llamadas = 0;
		const enviar = async () => { llamadas++; return { ok: false, permanent: false }; };
		mock.timers.enable({ apis: ['setTimeout', 'Date'] });
		try {
			cola.programarReintentos(enviar, { alSalir: () => assert.fail('no debió salir') });
			for (const ms of cola.REINTENTOS_MS) { mock.timers.tick(ms); await new Promise(setImmediate); await new Promise(setImmediate); }
			mock.timers.tick(60 * 60_000);
		} finally { mock.timers.reset(); }
		assert.equal(llamadas, 3);
		assert.equal(cola.reintentosPendientes(), 0);
	});

	test('error permanente (bloqueó el bot) -> no se reintenta', async () => {
		mock.method(db, 'query', async () => [[]]);
		mock.method(TelegramService, 'notifyAttendance', async () => ({ ok: false, permanent: true }));
		assert.equal(await notifyTutors({ id: 42 }, 'Ana', [{ telegram_chat_id: '501' }], { timeoutMs: 1000 }), 0);
		assert.equal(cola.reintentosPendientes(), 0);
	});

	test('ritmo de Telegram: 1 s entre mensajes al mismo chat; otros chats salen de inmediato (hasta 25/s)', async () => {
		const { reservarTurno, reiniciarRitmo, RITMO } = await import('../src/modules/notificaciones/telegram.service.js');
		reiniciarRitmo();
		const t0 = 1_000_000;
		const a1 = reservarTurno('600', { ahora: t0 });
		const a2 = reservarTurno('600', { ahora: t0 });
		const b = reservarTurno('601', { ahora: t0 });
		assert.equal(a1, t0);
		assert.equal(a2 - a1, RITMO.porChatMs);
		assert.equal(b, t0, 'otro chat no espera al chat ocupado');
		for (let i = 0; i < 30; i++) reservarTurno(`otro-${i}`, { ahora: t0 });
		assert.equal(reservarTurno('ultimo', { ahora: t0 }), t0 + 1000, 'el 26.º del mismo segundo espera al siguiente');
		reiniciarRitmo();
	});

	test('el escaneo responde sin esperar los reintentos', async () => {
		const bd = createBd(async sql => {
			if (sql.startsWith('CALL sp_registrar_asistencia')) return [[[REGISTRO], [{ telegram_chat_id: '700' }], {}]];
			return [[]];
		});
		mock.method(db, 'query', bd.query);
		mock.method(TelegramService, 'notifyAttendance', async () => ({ ok: false, permanent: false }));
		const inicio = Date.now();
		assert.equal((await escanear({ token: 'qrAna' })).status, 201);
		assert.ok(Date.now() - inicio < 1000);
	});
});

// ---------- Calificaciones del portal ----------
describe('calificaciones del alumno: solo parciales cerrados', () => {
	// Lo que devuelve sp_semestres_alumno: el actual y los terminados con calificaciones (nunca los próximos).
	const SEMESTRES = [[
		{ id: 2, nombre: 'Semestre 2026-B', estado: 'actual' }, { id: 1, nombre: 'Semestre 2026-A', estado: 'terminado' },
	], [
		{ id: 21, id_ciclo: 2, numero: 1, nombre: 'Parcial 1', abierto: 0 },
		{ id: 22, id_ciclo: 2, numero: 2, nombre: 'Parcial 2', abierto: 0 },
		{ id: 23, id_ciclo: 2, numero: 3, nombre: 'Parcial 3', abierto: 1 },
		{ id: 11, id_ciclo: 1, numero: 1, nombre: 'Parcial 1', abierto: 0 },
		{ id: 12, id_ciclo: 1, numero: 2, nombre: 'Parcial 2', abierto: 0 },
		{ id: 13, id_ciclo: 1, numero: 3, nombre: 'Parcial 3', abierto: 0 },
	]];
	const BOLETA = [[{ id: 7 }], [{ id: 2 }], [
		{ id: 1, nombre: 'Español', p1: '8.0', p2: '8.0', p3: '9.5' },
		{ id: 2, nombre: 'Matemáticas', p1: '6.0', p2: null, p3: null },
	]];
	const bd = () => createBd(async (sql, params) => {
		if (sql.startsWith('CALL sp_semestres_alumno')) { assert.equal(params[0], 7, 'el id sale del token'); return [SEMESTRES]; }
		if (sql.startsWith('CALL sp_boleta_calificaciones')) { assert.equal(params[0], 7, 'el id sale del token'); return [BOLETA]; }
		throw new Error(`inesperada: ${sql}`);
	});

	test('el parcial abierto no se ve ni cuenta: queda Pendiente aunque esté capturado', async () => {
		mock.method(db, 'query', bd().query);
		const data = await PortalService.calificaciones({ id: 7 });
		assert.deepEqual(data.semestre, { id: 2, nombre: 'Semestre 2026-B', estado: 'actual' }, 'por defecto el semestre actual');
		assert.deepEqual(data.semestres.map(s => s.id), [2, 1]);
		assert.deepEqual(data.parciales.map(p => p.cerrado), [true, true, false]);
		const espanol = data.materias.find(m => m.nombre === 'Español');
		assert.deepEqual(espanol.parciales, [8, 8, null]);
		assert.equal(espanol.estado, 'Pendiente');
		assert.equal(espanol.suma, 16);
		assert.deepEqual({ ...data.resumen, promedio: undefined }, { promedio: undefined, aprobadas: 0, reprobadas: 0, pendientes: 2 });
		assert.equal(data.resumen.promedio, 7.3); // (8 + 8 + 6) / 3 = 7.33 -> 7.3 sin redondear hacia arriba
	});

	test('con los 3 cerrados aplica la regla del panel (suma >= 24)', async () => {
		mock.method(db, 'query', bd().query);
		const data = await PortalService.calificaciones({ id: 7 }, { id_semestre: 1 });
		assert.equal(data.materias.find(m => m.nombre === 'Español').estado, 'Aprobada');
	});

	test('semestre terminado: las materias de su grupo de ESE semestre, también las no capturadas (Pendiente)', async () => {
		mock.method(db, 'query', async sql => {
			if (sql.startsWith('CALL sp_semestres_alumno')) return [SEMESTRES];
			return [[[{ id: 7 }], [{ id: 1 }], [
				{ id: 1, nombre: 'Español', p1: '8.0', p2: '8.0', p3: '9.5' },
				{ id: 5, nombre: 'Inglés', p1: null, p2: null, p3: null },
			]]];
		});
		const data = await PortalService.calificaciones({ id: 7 }, { id_semestre: 1 });
		assert.deepEqual(data.materias.map(m => m.nombre), ['Español', 'Inglés']);
		assert.equal(data.resumen.pendientes, 1);
	});

	test('devuelve el grupo de ESE semestre (inscripciones, vía sp_boleta_calificaciones) para el encabezado de su boleta', async () => {
		mock.method(db, 'query', async sql => {
			if (sql.startsWith('CALL sp_semestres_alumno')) return [SEMESTRES];
			return [[[{ id: 7, grado: '1°' }], [{ id: 1 }], BOLETA[2]]];
		});
		const data = await PortalService.calificaciones({ id: 7, grupo: '2°' }, { id_semestre: 1 });
		assert.equal(data.grupo, '1°');
	});

	test('promedio sin redondear', () => {
		assert.equal(promedio([{ parciales: [7.9, 8, null] }]), 7.9);
		assert.equal(promedio([{ parciales: [null] }]), null);
	});

	test('un semestre que no está en su lista (próximo o sin calificaciones) -> 404, sin consultar su boleta', async () => {
		const consultas = bd();
		mock.method(db, 'query', consultas.query);
		await assert.rejects(PortalService.calificaciones({ id: 7 }, { id_semestre: 99 }), { statusCode: 404, message: 'Semestre no encontrado' });
		assert.ok(!consultas.consultas.some(c => c.sql.startsWith('CALL sp_boleta_calificaciones')));
	});

	test('sin semestres visibles: lista vacía y sin semestre', async () => {
		mock.method(db, 'query', async () => [[[], []]]);
		const data = await PortalService.calificaciones({ id: 7 });
		assert.deepEqual({ semestres: data.semestres, semestre: data.semestre, materias: data.materias }, { semestres: [], semestre: null, materias: [] });
	});

	test('GET /api/alumno/calificaciones con id_semestre inválido -> 400 (con sesión de alumno)', async () => {
		const { signAlumnoToken } = await import('../src/middlewares/alumno-auth.middlewares.js');
		mock.method(db, 'query', async sql => {
			if (/FROM alumno_cuentas c JOIN alumnos a/.test(sql)) return [[{ id_alumno: 7, numero: '123456', token_version: 0, activo: 1, activada: 1, nombre: 'Ana', alumno_activo: 1 }], {}];
			throw new Error(`inesperada: ${sql}`);
		});
		const res = await inject(app, { url: '/api/alumno/calificaciones?id_semestre=abc', remoteAddress: nuevaIp(), headers: { authorization: `Bearer ${signAlumnoToken({ id_alumno: 7, token_version: 0 })}` } });
		assert.equal(res.status, 400);
		assert.equal(res.headers['cache-control'], 'no-store');
	});
});

describe('perfil del personal', () => {
	test('PATCH /api/auth/perfil cambia solo el nombre y devuelve un token nuevo', async () => {
		const bd = createBd(async sql => {
			if (sql.startsWith('UPDATE admins SET nombre')) return [{ affectedRows: 1 }];
			throw new Error(`inesperada: ${sql}`);
		});
		mock.method(db, 'query', bd.query);
		const res = await inject(app, { method: 'PATCH', url: '/api/auth/perfil', remoteAddress: nuevaIp(), headers: auth('escaner'), body: { nombre: '  Portero Nuevo  ', email: 'otro@x.test', rol: 'directora' } });
		assert.equal(res.status, 200, res.text);
		assert.ok(res.json.data.accessToken);
		const update = bd.consultas.find(c => c.sql.startsWith('UPDATE admins'));
		assert.deepEqual(update.params, ['Portero Nuevo', 2]);
		assert.doesNotMatch(update.sql, /email|rol/);
	});
	test('nombre vacío -> 400', async () => {
		mock.method(db, 'query', createBd().query);
		const res = await inject(app, { method: 'PATCH', url: '/api/auth/perfil', remoteAddress: nuevaIp(), headers: auth('escaner'), body: { nombre: '   ' } });
		assert.equal(res.status, 400);
	});
});

describe('límite por IP y la credencial del celular', () => {
	test('GET /api/alumno/credencial no cuenta en el límite por IP; lo demás sí', async () => {
		const { esCredencialDelAlumno } = await import('../src/middlewares/rateLimiter.middlewares.js');
		assert.equal(esCredencialDelAlumno({ method: 'GET', path: '/api/alumno/credencial' }), true);
		assert.equal(esCredencialDelAlumno({ method: 'POST', path: '/api/alumno/credencial' }), false);
		assert.equal(esCredencialDelAlumno({ method: 'GET', path: '/api/alumno/calificaciones' }), false);
		assert.equal(esCredencialDelAlumno({ method: 'POST', path: '/api/asistencias/escanear' }), false);
	});
	test('el escaneo tampoco cuenta en el límite por IP (tiene su límite por cuenta)', async () => {
		const { esEscaneo } = await import('../src/middlewares/rateLimiter.middlewares.js');
		assert.equal(esEscaneo({ method: 'POST', path: '/api/asistencias/escanear' }), true);
		assert.equal(esEscaneo({ method: 'GET', path: '/api/asistencias/historial' }), false);
		assert.equal(esEscaneo({ method: 'POST', path: '/api/auth/login' }), false);
	});
	test('un código con 10 fallos se ve como vencido para la directora', () => {
		const base = { activo: 1, alumno_activo: 1, activada: 0, codigo_pendiente: 1, codigo_vigente: 1, bloqueo_temporal: 0 };
		assert.equal(logic.estadoCuenta({ ...base, codigo_agotado: 1 }), 'vencido');
		assert.equal(logic.estadoCuenta({ ...base, codigo_agotado: 0 }), 'pendiente');
	});
});
