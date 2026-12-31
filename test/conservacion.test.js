import './setup.js';
import { afterEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inject } from './inject.js';
import { auth, createBd, nuevaIp } from './bd-simulada.js';

// Conservación de datos (aviso de privacidad, 2026-12-30): a los 30 días de la baja se borran foto, cuenta del
// portal y vínculo de Telegram de los tutores; al año, asistencia, calificaciones y el alumno. Nunca toca activos.
// Aquí, sin MySQL: qué consultas manda y en qué orden. Contra MySQL real lo prueba api-tests.sh (sección limpieza).
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const { db } = await import('../src/config/db.js');
const { default: app } = await import('../src/app.js');
const { planLimpieza, ejecutarLimpieza, DIAS_DATOS_PERSONALES, DIAS_HISTORIAL } = await import('../src/modules/alumnos/limpieza.service.js');

afterEach(() => mock.restoreAll());

// Conexión simulada para las transacciones: responde la revisión de cada alumno (FOR UPDATE) con `fila`.
const conexion = (fila, { tutores = [], huerfanos = [] } = {}) => {
	const c = { consultas: [], eventos: [] };
	c.query = async (sql, params = []) => {
		c.consultas.push({ sql, params });
		if (/FOR UPDATE/.test(sql)) return [fila ? [fila] : []];
		if (/SELECT id_padre FROM alumno_tutores/.test(sql)) return [tutores.map(id => ({ id_padre: id }))];
		if (/^DELETE FROM padres/.test(sql)) return [{ affectedRows: huerfanos.includes(params[0]) ? 1 : 0 }];
		if (/^DELETE FROM alumno_tutores/.test(sql)) return [{ affectedRows: tutores.length }];
		return [{ affectedRows: 1 }];
	};
	c.beginTransaction = async () => c.eventos.push('begin');
	c.commit = async () => c.eventos.push('commit');
	c.rollback = async () => c.eventos.push('rollback');
	c.release = () => c.eventos.push('release');
	mock.method(db, 'getConnection', async () => c);
	return c;
};

describe('plan de limpieza', () => {
	test('solo bajas con fecha: 30 días para datos personales y 365 para el historial', async () => {
		const consultas = [];
		mock.method(db, 'query', async (sql, params) => { consultas.push({ sql, params }); return [/COUNT\(\*\) AS sin_fecha/.test(sql) ? [{ sin_fecha: 2 }] : []]; });
		const plan = await planLimpieza();
		assert.equal(DIAS_DATOS_PERSONALES, 30);
		assert.equal(DIAS_HISTORIAL, 365);
		assert.deepEqual(plan, { personales: [], historial: [], sin_fecha: 2 });
		for (const { sql } of consultas) assert.match(sql, /activo = FALSE/, sql);
		assert.ok(consultas.some(c => /INTERVAL \? DAY/.test(c.sql) && c.params.includes(30)));
		assert.ok(consultas.some(c => /INTERVAL \? DAY/.test(c.sql) && c.params.includes(365)));
		assert.ok(consultas.every(c => !/^\s*(DELETE|UPDATE|INSERT)/i.test(c.sql)), 'el plan no escribe nada');
	});
});

describe('ejecutar', () => {
	test('a los 30 días: borra la cuenta, desvincula a los tutores, borra al tutor sin más alumnos y quita la foto', async () => {
		const c = conexion({ activo: 0, cumple: 1, foto_url: 'http://x/uploads/alumnos/a.jpg' }, { tutores: [3, 4], huerfanos: [4] });
		const borradas = [];
		const resumen = await ejecutarLimpieza({ personales: [{ id: 9 }], historial: [] }, { borrarFoto: async url => borradas.push(url) });
		const sql = c.consultas.map(x => x.sql);
		assert.ok(sql.some(s => /^DELETE FROM alumno_cuentas WHERE id_alumno = \?/.test(s)));
		assert.ok(sql.some(s => /^DELETE FROM alumno_tutores WHERE id_alumno = \?/.test(s)));
		assert.ok(sql.some(s => /^UPDATE alumnos SET foto_url = NULL WHERE id = \? AND activo = FALSE/.test(s)));
		assert.deepEqual(c.consultas.filter(x => /^DELETE FROM padres/.test(x.sql)).map(x => x.params[0]), [3, 4]);
		assert.deepEqual(c.eventos, ['begin', 'commit', 'release']);
		assert.deepEqual(borradas, ['http://x/uploads/alumnos/a.jpg'], 'la foto se borra después del commit');
		assert.deepEqual(resumen, { fotos: 1, fotos_sin_borrar: [], cuentas: 1, vinculos: 2, tutores_borrados: 1, asistencias: 0, calificaciones: 0, alumnos_borrados: 0, omitidos: 0 });
	});

	test('una foto que no se pudo borrar (deletePhoto -> false) no cuenta como borrada y se reporta con el id', async () => {
		conexion({ activo: 0, cumple: 1, foto_url: 'https://res.cloudinary.com/x/image/upload/v1/tbc_aqr/alumnos/a.jpg' });
		const resumen = await ejecutarLimpieza({ personales: [{ id: 9 }], historial: [] }, { borrarFoto: async () => false });
		assert.equal(resumen.fotos, 0);
		// Con qué encontrarla a mano (la URL ya no está en la BD): el public_id de Cloudinary (un UUID, no un dato personal).
		assert.deepEqual(resumen.fotos_sin_borrar, [{ id: 9, foto: 'cloudinary:tbc_aqr/alumnos/a' }]);
	});

	test('al año: borra asistencia, calificaciones, su historial y al alumno', async () => {
		const c = conexion({ activo: 0, cumple: 1, foto_url: null });
		const resumen = await ejecutarLimpieza({ personales: [], historial: [{ id: 9 }] }, { borrarFoto: async () => {} });
		const sql = c.consultas.map(x => x.sql);
		for (const tabla of ['asistencias', 'calificaciones', 'calificaciones_historial', 'avisos_falta', 'credenciales_historial', 'alumno_cuentas', 'alumno_tutores']) {
			assert.ok(sql.some(s => s.startsWith(`DELETE FROM ${tabla} WHERE id_alumno = ?`)), tabla);
		}
		assert.match(sql.at(-1), /^DELETE FROM alumnos WHERE id = \? AND activo = FALSE/);
		assert.equal(resumen.alumnos_borrados, 1);
	});

	test('si al revisarlo ya está activo (lo reactivaron) o la fecha no cumple, no se toca', async () => {
		for (const fila of [{ activo: 1, cumple: 1, foto_url: 'f' }, { activo: 0, cumple: 0, foto_url: 'f' }, null]) {
			const c = conexion(fila);
			const borradas = [];
			const resumen = await ejecutarLimpieza({ personales: [{ id: 9 }], historial: [{ id: 9 }] }, { borrarFoto: async url => borradas.push(url) });
			assert.ok(c.consultas.every(x => !/^(DELETE|UPDATE)/.test(x.sql)), JSON.stringify(fila));
			assert.equal(resumen.omitidos, 2);
			assert.deepEqual(borradas, []);
			mock.restoreAll();
		}
	});

	test('si falla un alumno, la foto de los anteriores (ya sin URL en la BD) sí se borró y el error trae el resumen', async () => {
		const c = conexion({ activo: 0, cumple: 1, foto_url: 'f1' });
		const original = c.query;
		let revisiones = 0;
		c.query = async (sql, params) => {
			if (/FOR UPDATE/.test(sql) && ++revisiones === 2) throw new Error('lock wait timeout');
			return original(sql, params);
		};
		const borradas = [];
		const error = await ejecutarLimpieza({ personales: [{ id: 1 }, { id: 2 }], historial: [] }, { borrarFoto: async url => borradas.push(url) })
			.then(() => null, e => e);
		assert.match(error?.message ?? '', /lock wait timeout/);
		assert.deepEqual(borradas, ['f1']);
		assert.equal(error.resumen.fotos, 1);
	});

	test('si la carpeta de fotos no existe (UPLOADS_DIR mal configurado), falla antes de borrar nada', async () => {
		const c = conexion({ activo: 0, cumple: 1, foto_url: 'http://x/uploads/alumnos/a.jpg' });
		const borradas = [];
		await assert.rejects(
			ejecutarLimpieza({ personales: [{ id: 9, foto: 1 }], historial: [] }, { borrarFoto: async url => borradas.push(url), carpetaFotos: path.join(os.tmpdir(), 'no-existe-aqr-fotos') }),
			/carpeta de fotos/);
		assert.equal(c.consultas.length, 0, 'no toca la BD');
		assert.deepEqual(borradas, []);
	});

	test('sin fotos en el plan no exige la carpeta', async () => {
		conexion({ activo: 0, cumple: 1, foto_url: null });
		const resumen = await ejecutarLimpieza({ personales: [{ id: 9, foto: 0 }], historial: [] }, { borrarFoto: async () => true, carpetaFotos: '/no/existe' });
		assert.equal(resumen.cuentas, 1);
	});

	test('si el rollback también falla, se conserva el error original', async () => {
		const c = conexion({ activo: 0, cumple: 1, foto_url: null });
		const original = c.query;
		c.query = async (sql, params) => { if (/^DELETE FROM alumno_cuentas/.test(sql)) throw new Error('causa real'); return original(sql, params); };
		c.rollback = async () => { throw new Error('connection closed'); };
		await assert.rejects(ejecutarLimpieza({ personales: [{ id: 9 }], historial: [] }, { borrarFoto: async () => true }), /causa real/);
	});

	test('si algo falla a la mitad se deshace todo ese alumno (rollback) y no se borra la foto', async () => {
		const c = conexion({ activo: 0, cumple: 1, foto_url: 'f' });
		const original = c.query;
		c.query = async (sql, params) => { if (/^DELETE FROM alumno_tutores/.test(sql)) throw new Error('falla'); return original(sql, params); };
		const borradas = [];
		await assert.rejects(ejecutarLimpieza({ personales: [{ id: 9 }], historial: [] }, { borrarFoto: async url => borradas.push(url) }), /falla/);
		assert.deepEqual(c.eventos, ['begin', 'rollback', 'release']);
		assert.deepEqual(borradas, []);
	});
});

describe('scripts/limpieza-datos.js', () => {
	const correr = (args, env = {}) => spawnSync(process.execPath, [path.join(RAIZ, 'scripts/limpieza-datos.js'), ...args], {
		cwd: os.tmpdir(), encoding: 'utf8', env: { PATH: process.env.PATH, JWT_SECRET: process.env.JWT_SECRET, DB_HOST: '127.0.0.1', DB_PORT: '1', ...env },
	});

	test('sin --simular exige un respaldo reciente y no conecta a la BD sin él', () => {
		const sin = correr([]);
		assert.equal(sin.status, 1);
		assert.match(sin.stderr, /--simular.*--respaldo|--respaldo.*--simular/s);
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-limpieza-'));
		const viejo = path.join(dir, 'viejo.sql.gz');
		fs.writeFileSync(viejo, 'x');
		fs.utimesSync(viejo, new Date(Date.now() - 2 * 3600e3), new Date(Date.now() - 2 * 3600e3));
		const r = correr(['--respaldo', viejo]);
		assert.equal(r.status, 1);
		assert.match(r.stderr, /respaldo/i);
		assert.match(correr(['--respaldo', path.join(dir, 'no-existe.sql.gz')]).stderr, /respaldo/i);
		fs.rmSync(dir, { recursive: true, force: true });
	});
});

describe('deploy/limpieza-datos.sh', () => {
	const script = path.join(RAIZ, 'deploy/limpieza-datos.sh');
	// Carga el script sin ejecutarlo (main solo corre si se llama directo) y reemplaza el respaldo y la limpieza.
	const correr = cuerpo => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-limpieza-sh-'));
		try {
			return execFileSync('bash', ['-c', `source "$SCRIPT"; trap - ERR; ${cuerpo}`], { env: { PATH: process.env.PATH, HOME: home, SCRIPT: script }, encoding: 'utf8', stdio: 'pipe' });
		} catch (error) {
			return `SALIO ${error.status}\n${error.stdout}${error.stderr}`;
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	};

	test('respalda ANTES de borrar y le pasa el respaldo a la limpieza', () => {
		const salida = correr('comprobar() { :; }; respaldar() { echo "1:respaldo"; RESPALDO=/tmp/r.sql.gz; }; limpiar() { echo "2:limpiar $1"; }; main');
		assert.match(salida, /1:respaldo[\s\S]*2:limpiar \/tmp\/r\.sql\.gz/);
	});

	test('corre a diario: si no hay nada vencido no respalda ni borra (sin un respaldo extra cada día)', () => {
		const salida = correr('comprobar() { return 10; }; respaldar() { echo "NO RESPALDA"; }; limpiar() { echo "NO LIMPIA"; }; main');
		assert.doesNotMatch(salida, /SALIO|NO RESPALDA|NO LIMPIA/);
		assert.match(salida, /Nada vencido/);
	});

	test('si la comprobación falla (BD caída), termina con error y no borra', () => {
		const salida = correr('comprobar() { return 1; }; respaldar() { echo "NO RESPALDA"; }; limpiar() { echo "NO LIMPIA"; }; main');
		assert.match(salida, /SALIO [1-9]/);
		assert.doesNotMatch(salida, /NO RESPALDA|NO LIMPIA/);
	});

	test('si el respaldo falla no se borra nada', () => {
		const salida = correr('comprobar() { :; }; respaldar() { echo "1:respaldo"; return 1; }; limpiar() { echo "NO DEBE CORRER"; }; main');
		assert.match(salida, /SALIO [1-9]/);
		assert.doesNotMatch(salida, /NO DEBE CORRER/);
	});

	test('--simular no respalda ni borra: solo muestra el plan', () => {
		const salida = correr('respaldar() { echo "NO RESPALDA"; }; limpiar() { echo "NO LIMPIA"; }; simular() { echo "plan"; }; main --simular');
		assert.match(salida, /plan/);
		assert.doesNotMatch(salida, /NO RESPALDA|NO LIMPIA/);
	});

	test('05-respaldo.sh --instalar-cron programa la limpieza DIARIA (con una mensual, una baja del día 2 esperaría ~60 días)', () => {
		const respaldo = fs.readFileSync(path.join(RAIZ, 'deploy/05-respaldo.sh'), 'utf8');
		assert.match(respaldo, /0 4 \* \* \* \$DEPLOY_DIR\/limpieza-datos\.sh >> \$RESPALDOS_DIR\/limpieza\.log 2>&1/);
	});

	test('si 05-respaldo.sh falla DESPUÉS de dejar el .sql.gz (p. ej. el tar de las fotos), no se borra nada', () => {
		const falso = fs.mkdtempSync(path.join(os.tmpdir(), 'aqr-deploy-falso-'));
		try {
			fs.writeFileSync(path.join(falso, '05-respaldo.sh'),
				'#!/usr/bin/env bash\ntouch "$RESPALDOS_DIR/aqr-bd-2026-12-30_0400-antes-de-limpieza.sql.gz"\nexit 1\n', { mode: 0o755 });
			const salida = correr(`DEPLOY_DIR="${falso}"; export RESPALDOS_DIR="$HOME/respaldos"; comprobar() { :; }; limpiar() { echo "NO DEBE CORRER"; }; main`);
			assert.match(salida, /SALIO [1-9]/);
			assert.doesNotMatch(salida, /NO DEBE CORRER/);
		} finally {
			fs.rmSync(falso, { recursive: true, force: true });
		}
	});

	test('el script de node no escribe el log por su cuenta (cron ya lo redirige: cada línea saldría dos veces)', () => {
		const funciones = correr('declare -f limpiar simular');
		assert.match(funciones, /limpieza-datos\.js --respaldo/);
		assert.doesNotMatch(funciones, /--log/);
	});
});

describe('baja con motivo (egreso)', () => {
	const ALUMNO = { id: 5, nombre: 'Ana', id_grupo: 1, grado: '6°', foto_url: null, activo: 0, baja_en: '2026-12-30 10:00:00', motivo_baja: 'egreso' };
	const responder = async sql => {
		if (sql.startsWith('CALL sp_obtener_alumno')) return [[[ALUMNO], []]];
		return [{ affectedRows: 1 }];
	};
	const pedir = body => inject(app, { method: 'PUT', url: '/api/alumnos/5', body, headers: auth('directora'), remoteAddress: nuevaIp() });

	test('dar de baja como "egreso" guarda el motivo; sin motivo, "baja"; reactivar lo borra', async () => {
		for (const [body, motivo] of [[{ activo: false, motivo_baja: 'egreso' }, 'egreso'], [{ activo: false }, 'baja'], [{ activo: true }, null]]) {
			const bd = createBd(responder);
			mock.method(db, 'query', bd.query);
			const res = await pedir(body);
			assert.equal(res.status, 200, res.text);
			const update = bd.consultas.find(c => c.sql.startsWith('UPDATE alumnos SET activo'));
			assert.match(update.sql, /motivo_baja/);
			assert.ok(update.params.includes(motivo) || (motivo === null && update.params[0] === true), JSON.stringify(update.params));
			mock.restoreAll();
		}
	});

	test('reactivar vuelve a inscribirlo en el semestre actual con su grupo (después de cambiar activo)', async () => {
		const bd = createBd(responder);
		mock.method(db, 'query', bd.query);
		assert.equal((await pedir({ activo: true })).status, 200);
		const orden = bd.consultas.map(c => c.sql);
		const activo = orden.findIndex(q => q.startsWith('UPDATE alumnos SET activo'));
		const sincroniza = orden.findLastIndex(q => q.startsWith('CALL sp_inscribir_alumnos'));
		assert.ok(activo >= 0 && sincroniza > activo, JSON.stringify(orden));
	});

	test('motivo desconocido -> 400 sin tocar la BD', async () => {
		const bd = createBd(responder);
		mock.method(db, 'query', bd.query);
		assert.equal((await pedir({ activo: false, motivo_baja: 'expulsado' })).status, 400);
		assert.equal(bd.consultas.length, 0);
	});
});
