// Entorno de demostración para la guía: backend con bot FALSO, cuentas demo y datos de ejemplo.
// Lo usa capturas.js. Las contraseñas se generan al azar en cada corrida y no se guardan en el repo.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { avatar } from './recursos.js';
import { BANDERA_ESCRITURA } from './seguridad.js';

export const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const API = process.env.GUIA_API || 'http://localhost:3000';
export const DIRECTORA = { nombre: 'Directora Demo', email: 'demo.directora@ejemplo.com' };
export const ESCANER = { nombre: 'Personal de entrada (demo)', email: 'demo.escaner@ejemplo.com' };

export const nuevaPassword = () => `Demo-${crypto.randomBytes(9).toString('base64url')}`;
export const pausa = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- Backend con bot falso ----------
export const arrancarBackend = async () => {
	const child = spawn(process.execPath, ['scripts/guia/servidor-demo.js', BANDERA_ESCRITURA], {
		cwd: BACKEND_DIR,
		env: { ...process.env, TELEGRAM_BOT_TOKEN: '', TELEGRAM_POLLING: 'false', NODE_ENV: 'development' },
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	const mensajes = [];
	const esperando = [];
	let salida = '';
	const leer = chunk => {
		salida += chunk;
		let i;
		while ((i = salida.indexOf('\n')) >= 0) {
			const linea = salida.slice(0, i);
			salida = salida.slice(i + 1);
			if (linea.startsWith('[TELEGRAM-FALSO] ')) mensajes.push({ ...JSON.parse(linea.slice(17)), en: new Date().toISOString() });
			if (process.env.GUIA_DEBUG || /ERROR|Error/.test(linea)) console.log(`  [backend] ${linea}`);
			for (const espera of [...esperando]) if (espera.test(linea)) { esperando.splice(esperando.indexOf(espera), 1); espera.resolve(linea); }
		}
	};
	child.stdout.setEncoding('utf8').on('data', leer);
	child.stderr.setEncoding('utf8').on('data', leer);
	const esperar = (patron, ms = 15000) => new Promise((resolve, reject) => {
		const espera = { test: l => patron.test(l), resolve };
		esperando.push(espera);
		setTimeout(() => reject(new Error(`El backend no respondió: ${patron}`)), ms);
	});
	await esperar(/API ejecutándose/);
	const orden = async objeto => {
		const listo = esperar(/\[ORDEN-(OK|ERROR)\]/);
		child.stdin.write(`${JSON.stringify(objeto)}\n`);
		const linea = await listo;
		if (linea.includes('ERROR')) throw new Error(linea);
	};
	return { child, mensajes, orden, detener: () => new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); }) };
};

// ---------- API ----------
export const crearApi = () => {
	let token = null;
	const api = async (method, ruta, { body, form, auth = true } = {}) => {
		const headers = {};
		if (auth && token) headers.Authorization = `Bearer ${token}`;
		if (body !== undefined) headers['Content-Type'] = 'application/json';
		const res = await fetch(`${API}/api${ruta}`, { method, headers, body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
		const tipo = res.headers.get('content-type') || '';
		if (!tipo.includes('json')) {
			if (!res.ok) throw new Error(`${method} ${ruta} -> ${res.status}`);
			return { buffer: Buffer.from(await res.arrayBuffer()), headers: res.headers };
		}
		const json = await res.json();
		if (!res.ok) throw new Error(`${method} ${ruta} -> ${res.status} ${json.message} ${JSON.stringify(json.details ?? '')}`);
		return json.data;
	};
	api.login = async (email, password) => { token = (await api('POST', '/auth/login', { body: { email, password }, auth: false })).accessToken; return token; };
	return api;
};

// ---------- BD (credenciales del .env del backend) ----------
export const conectarBd = () => mysql.createConnection({
	host: process.env.DB_HOST || '127.0.0.1',
	port: Number(process.env.DB_PORT || 3306),
	user: process.env.DB_USER,
	password: process.env.DB_PASSWORD,
	database: process.env.DB_NAME || 'TBC_AQR',
	dateStrings: true,
	timezone: 'Z',
});

// Crea la directora demo con el script oficial (o le pone contraseña nueva si ya existe).
export const prepararDirectora = async bd => {
	const password = nuevaPassword();
	const [[existe]] = await bd.query('SELECT id FROM admins WHERE email = ?', [DIRECTORA.email]);
	const script = existe ? ['scripts/restablecer-password.js', DIRECTORA.email] : ['scripts/crear-admin.js', DIRECTORA.nombre, DIRECTORA.email];
	if (existe) {
		// Cada corrida empieza con la directora demo sin Telegram, para capturar la vinculación.
		await bd.query('UPDATE admins SET telegram_chat_id = NULL, telegram_vinculado_en = NULL WHERE id = ?', [existe.id]);
		await bd.query('DELETE FROM admin_codigos WHERE id_admin = ?', [existe.id]);
	}
	// La contraseña va por la entrada estándar (los scripts ya no la aceptan como argumento).
	execFileSync(process.execPath, script, { cwd: BACKEND_DIR, input: `${password}\n`, stdio: 'pipe', env: { ...process.env, TELEGRAM_BOT_TOKEN: '' } });
	return password;
};

// ---------- Datos de ejemplo (nombres inventados) ----------
export const GRUPOS = { '1°A': [
	'Ana Sofía Robles Medina', 'Bruno Esquivel Tapia', 'Camila Ortega Rangel', 'Daniel Fuentes Arreola', 'Elisa Navarro Quiroz', 'Fabián Salinas Cuevas',
], '2°B': [
	'Gael Pacheco Lozano', 'Helena Ibáñez Corona', 'Iván Cárdenas Valdez', 'Julieta Miranda Peralta', 'Kevin Zamora Becerra',
	// El alumno 12 (Lucía Ávila Montoya) se da de alta desde el panel durante las capturas.
] };
export const ALUMNO_UI = { nombre: 'Lucía Ávila Montoya', grado: '2°B' };

// vinculo: 'enlace' (abre el enlace y toca Iniciar), 'pausado' (vinculado con avisos en pausa) o null.
export const TUTORES = [
	{ nombre: 'Rosa Medina Treviño', telefono: '5500000101', vinculo: 'enlace', chatId: '990000101', hijos: [['Ana Sofía Robles Medina', 'Madre'], ['Gael Pacheco Lozano', 'Tía']] },
	{ nombre: 'Jorge Esquivel Duarte', telefono: '5500000102', vinculo: 'enlace', chatId: '990000102', hijos: [['Bruno Esquivel Tapia', 'Padre']] },
	{ nombre: 'Patricia Rangel Solís', telefono: '5500000103', vinculo: null, hijos: [['Camila Ortega Rangel', 'Madre']] },
	{ nombre: 'Martín Navarro Gil', telefono: '5500000104', vinculo: 'pausado', chatId: '990000104', hijos: [['Elisa Navarro Quiroz', 'Padre']] },
	{ nombre: 'Laura Lozano Pineda', telefono: '5500000105', vinculo: 'enlace', chatId: '990000105', hijos: [['Helena Ibáñez Corona', 'Madre'], ['Iván Cárdenas Valdez', 'Abuela']] },
	{ nombre: 'Ricardo Corona Beltrán', telefono: null, vinculo: null, hijos: [] }, // se le asigna un alumno desde el panel
];

const DIA_MS = 86_400_000;
const iso = t => new Date(t).toISOString().slice(0, 10);
const hhmm = minutos => `${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}:00`;

// Días de clase (lunes a viernes) de las 2 semanas anteriores a hoy.
export const diasDemo = hoy => {
	const dias = [];
	for (let t = Date.parse(`${hoy}T00:00:00Z`) - 14 * DIA_MS; t < Date.parse(`${hoy}T00:00:00Z`); t += DIA_MS) {
		const d = new Date(t).getUTCDay();
		if (d >= 1 && d <= 5) dias.push(iso(t));
	}
	return dias;
};

// Asistencias de ejemplo con puntuales, retardos, faltas y salidas anticipadas (deterministas).
export const cargarAsistencias = async (bd, alumnos, escanerId, hoy) => {
	let semilla = 11;
	const azar = () => { semilla = (semilla * 1_103_515_245 + 12_345) % 2 ** 31; return semilla / 2 ** 31; };
	const filas = [];
	for (const [i, alumno] of alumnos.entries()) {
		// Perfiles: casi siempre puntual, con retardos frecuentes, con varias faltas.
		const perfil = i === 2 || i === 9 ? { falta: 0.3, retardo: 0.2 } : i % 4 === 1 ? { falta: 0.05, retardo: 0.4 } : { falta: 0.04, retardo: 0.08 };
		for (const fecha of diasDemo(hoy)) {
			if (azar() < perfil.falta) continue;
			const retardo = azar() < perfil.retardo;
			const entrada = retardo ? 13 * 60 + 16 + Math.floor(azar() * 25) : 12 * 60 + 42 + Math.floor(azar() * 30);
			filas.push([alumno.id, 'entrada', retardo ? 'retardo' : 'puntual', '13:00:00', `${fecha} ${hhmm(entrada)}`, escanerId]);
			if (azar() < 0.95) {
				const anticipada = azar() < 0.07;
				const salida = anticipada ? 16 * 60 + Math.floor(azar() * 80) : 18 * 60 + Math.floor(azar() * 10);
				filas.push([alumno.id, 'salida', anticipada ? 'anticipada' : 'puntual', '18:00:00', `${fecha} ${hhmm(salida)}`, escanerId]);
			}
		}
	}
	await bd.query('INSERT INTO asistencias (id_alumno, tipo, estado, hora_programada, fecha_hora, registrado_por) VALUES ?', [filas]);
	return filas.length;
};

// "1°A" -> id del grupo en el catálogo (lo crea si no existe; si ya existe, lo reutiliza).
export const asegurarGrupo = async (api, nombre) => {
	const existente = (await api('GET', '/grupos')).find(grupo => grupo.nombre === nombre);
	if (existente) return existente.id;
	const [, grado, letra] = nombre.match(/^(\d)°([A-Z]?)$/);
	return (await api('POST', '/grupos', { body: { grado: Number(grado), letra } })).id;
};

export const cargarDatos = async ({ api, bd, backend, hoy }) => {
	const tutores = [];
	for (const tutor of TUTORES) tutores.push({ ...tutor, ...(await api('POST', '/padres', { body: { nombre: tutor.nombre, telefono: tutor.telefono ?? undefined } })) });

	const alumnos = [];
	let n = 0;
	for (const [grado, nombres] of Object.entries(GRUPOS)) {
		const idGrupo = await asegurarGrupo(api, grado);
		for (const nombre of nombres) {
			const tutoresDe = tutores.flatMap(t => t.hijos.filter(([hijo]) => hijo === nombre).map(([, parentesco]) => ({ id_padre: t.id, parentesco })));
			const creado = await api('POST', '/alumnos', { body: { nombre, id_grupo: idGrupo, tutores: tutoresDe } });
			// Una foto genérica (silueta) a 10 de los 11; uno se queda sin foto a propósito.
			if (nombre !== 'Kevin Zamora Becerra') {
				const form = new FormData();
				form.append('foto', new Blob([await avatar(n)], { type: 'image/jpeg' }), 'avatar.jpg');
				await api('POST', `/alumnos/${creado.id}/foto`, { form });
			}
			alumnos.push({ ...creado, nombre, grado });
			n++;
		}
	}
	// Dados de alta hace un mes, para que los reportes cuenten las 2 semanas completas.
	await bd.query('UPDATE alumnos SET creado_en = ? WHERE id IN (?)', [`${iso(Date.parse(`${hoy}T00:00:00Z`) - 30 * DIA_MS)} 08:00:00`, alumnos.map(a => a.id)]);

	// Vinculación a Telegram: como si el tutor abriera el enlace y tocara "Iniciar" (bot falso).
	for (const tutor of tutores.filter(t => t.vinculo)) {
		const { url } = await api('POST', `/padres/${tutor.id}/telegram/enlace`);
		await backend.orden({ start: { chatId: tutor.chatId, codigo: new URL(url).searchParams.get('start') } });
		if (tutor.vinculo === 'pausado') await api('PATCH', `/padres/${tutor.id}/notificaciones`, { body: { activo: false } });
	}
	return { tutores, alumnos };
};

// Borra SOLO lo creado por estas capturas (nombres y correos exactos de arriba), para poder repetir
// la corrida sin duplicar. No toca datos reales.
const DESCRIPCIONES_DEMO = ['Día de la Revolución Mexicana', 'Festival de fin de mes', 'Día de demostración', 'Suspensión de clases (demo)'];
export const borrarDemo = async bd => {
	const nombres = [...Object.values(GRUPOS).flat(), ALUMNO_UI.nombre];
	const padres = [...TUTORES.map(t => t.nombre), 'Tutor de ejemplo'];
	const [alumnos] = await bd.query('SELECT id FROM alumnos WHERE nombre IN (?)', [nombres]);
	const ids = alumnos.map(a => a.id);
	await bd.beginTransaction();
	try {
		if (ids.length) {
			for (const tabla of ['asistencias', 'avisos_falta', 'credenciales_historial', 'alumno_tutores']) await bd.query(`DELETE FROM ${tabla} WHERE id_alumno IN (?)`, [ids]);
			await bd.query('DELETE FROM alumnos WHERE id IN (?)', [ids]);
		}
		const [tutores] = await bd.query('SELECT id FROM padres WHERE nombre IN (?)', [padres]);
		if (tutores.length) {
			await bd.query('DELETE FROM alumno_tutores WHERE id_padre IN (?)', [tutores.map(t => t.id)]);
			await bd.query('DELETE FROM padres WHERE id IN (?)', [tutores.map(t => t.id)]);
		}
		const [escaner] = await bd.query('SELECT id FROM admins WHERE email = ?', [ESCANER.email]);
		if (escaner.length) {
			await bd.query('UPDATE asistencias SET registrado_por = NULL WHERE registrado_por = ?', [escaner[0].id]);
			await bd.query('DELETE FROM admin_codigos WHERE id_admin = ?', [escaner[0].id]);
			await bd.query('DELETE FROM admins WHERE id = ?', [escaner[0].id]);
		}
		await bd.query('DELETE FROM dias_especiales WHERE descripcion IN (?)', [DESCRIPCIONES_DEMO]);
		await bd.commit();
	} catch (error) {
		await bd.rollback();
		throw error;
	}
};
