import { before, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { inject } from './inject.js';

// Autorización de TODAS las rutas de la API, sin MySQL ni Telegram.
// - db.query se reemplaza por una BD simulada: solo responde la consulta de authenticate
//   (sp_obtener_admin_por_id); cualquier otra consulta lanza un error 418, que significa
//   "la petición pasó la autorización y llegó al controlador". Nada se escribe en tu MySQL.
// - La lista de rutas se lee de los routers de Express: si se agrega una ruta sin declarar aquí
//   quién puede usarla, la prueba falla.

// Antes de importar la app: secreto propio (no el de tu .env ni el valor por defecto) y sin bot.
const SECRETO = 'secreto-solo-para-pruebas-de-autorizacion-0123456789';
process.env.JWT_SECRET = SECRETO;
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TRUST_PROXY;

const { default: app } = await import('../src/app.js');
const { db } = await import('../src/config/db.js');
const { default: RecuperacionService } = await import('../src/modules/auth/recuperacion.service.js');
const routers = {
	'/api/auth': (await import('../src/modules/auth/auth.routes.js')).default,
	'/api/alumnos': (await import('../src/modules/alumnos/alumnos.routes.js')).default,
	'/api/asistencias': (await import('../src/modules/asistencias/asistencias.routes.js')).default,
	'/api/padres': (await import('../src/modules/padres/padres.routes.js')).default,
	'/api/credenciales': (await import('../src/modules/credenciales/credenciales.routes.js')).default,
	'/api/horarios': (await import('../src/modules/horarios/horarios.routes.js')).default,
};

// Quién puede usar cada ruta: 'publico' (sin sesión), 'sesion' (directora y escaner) o 'directora'.
const ACCESO = {
	'POST /api/auth/login': 'publico',
	'POST /api/auth/recuperar/solicitar': 'publico',
	'POST /api/auth/recuperar/confirmar': 'publico',
	'GET /api/auth/me': 'sesion',
	'PATCH /api/auth/password': 'sesion',
	'GET /api/auth/telegram': 'directora',
	'POST /api/auth/telegram/enlace': 'directora',
	'DELETE /api/auth/telegram': 'directora',
	'POST /api/auth/registro': 'directora',
	'GET /api/auth/usuarios': 'directora',
	'PATCH /api/auth/usuarios/:id/estado': 'directora',
	'PATCH /api/auth/usuarios/:id/password': 'directora',

	'GET /api/alumnos': 'directora',
	'GET /api/alumnos/:id': 'directora',
	'POST /api/alumnos': 'directora',
	'PUT /api/alumnos/:id': 'directora',
	'POST /api/alumnos/:id/foto': 'directora',
	'POST /api/alumnos/:id/tutores': 'directora',
	'DELETE /api/alumnos/:id/tutores/:padreId': 'directora',

	'POST /api/asistencias/escanear': 'sesion',
	'GET /api/asistencias/historial': 'directora',
	'GET /api/asistencias/reporte': 'directora',
	'GET /api/asistencias/reporte/pdf': 'directora',
	'GET /api/asistencias/reporte/csv': 'directora',

	'GET /api/padres': 'directora',
	'POST /api/padres': 'directora',
	'GET /api/padres/alumno/:alumnoId': 'directora',
	'GET /api/padres/:id': 'directora',
	'PATCH /api/padres/:id/notificaciones': 'directora',
	'POST /api/padres/:id/telegram/enlace': 'directora',
	'PATCH /api/padres/:id/telegram': 'directora',
	'DELETE /api/padres/:id/telegram': 'directora',

	'GET /api/credenciales/lote/pdf': 'directora',
	'GET /api/credenciales/:alumnoId': 'directora',
	'GET /api/credenciales/:alumnoId/pdf': 'directora',
	'GET /api/credenciales/:alumnoId/historial': 'directora',
	'POST /api/credenciales/:alumnoId/regenerar': 'directora',

	'GET /api/horarios/dia': 'sesion',
	'GET /api/horarios': 'directora',
	'PUT /api/horarios/semana': 'directora',
	'PATCH /api/horarios/configuracion': 'directora',
	'GET /api/horarios/dias-especiales': 'directora',
	'PUT /api/horarios/dias-especiales/:fecha': 'directora',
	'DELETE /api/horarios/dias-especiales/:fecha': 'directora',
};

// Rutas declaradas en los routers -> ['GET /api/alumnos/:id', ...]
const rutasDeclaradas = Object.entries(routers).flatMap(([prefijo, router]) =>
	router.stack.filter(layer => layer.route).flatMap(layer =>
		Object.keys(layer.route.methods).filter(metodo => metodo !== '_all')
			.map(metodo => `${metodo.toUpperCase()} ${prefijo}${layer.route.path === '/' ? '' : layer.route.path}`)));

const AHORA = Math.floor(Date.now() / 1000);
const CUENTAS = new Map([
	[1, { id: 1, nombre: 'Directora', email: 'directora@prueba.test', rol: 'directora', activo: 1, password_cambiado_ts: null }],
	[2, { id: 2, nombre: 'Portero', email: 'portero@prueba.test', rol: 'escaner', activo: 1, password_cambiado_ts: null }],
	[3, { id: 3, nombre: 'Portero inactivo', email: 'inactivo@prueba.test', rol: 'escaner', activo: 0, password_cambiado_ts: null }],
	// Cambió su contraseña hace un minuto: los tokens emitidos antes dejan de servir.
	[4, { id: 4, nombre: 'Directora con contraseña nueva', email: 'nueva@prueba.test', rol: 'directora', activo: 1, password_cambiado_ts: String(AHORA - 60) }],
]);

const LLEGO_AL_CONTROLADOR = 418;
const consultas = [];
const bdSimulada = async (sql, params = []) => {
	if (sql.startsWith('CALL sp_obtener_admin_por_id')) {
		const cuenta = CUENTAS.get(Number(params[0]));
		return [[cuenta ? [{ ...cuenta }] : [], {}]];
	}
	consultas.push(sql);
	throw Object.assign(new Error('BD simulada: la petición llegó al controlador'), { statusCode: LLEGO_AL_CONTROLADOR });
};

const firmar = (payload, opciones = {}, secreto = SECRETO) =>
	jwt.sign({ nombre: 'x', email: 'x@prueba.test', ...payload }, secreto, { issuer: 'asistencia-escolar', expiresIn: '1h', ...opciones });
const b64url = objeto => Buffer.from(JSON.stringify(objeto)).toString('base64url');

const TOKENS_INVALIDOS = {
	'mal formado': 'esto.no.esunjwt',
	'firmado con la clave por defecto del repositorio': firmar({ id: 1, rol: 'directora' }, {}, 'cambia-esta-clave-en-produccion'),
	vencido: jwt.sign({ id: 1, rol: 'directora', iat: AHORA - 7200, exp: AHORA - 3600 }, SECRETO, { issuer: 'asistencia-escolar' }),
	'sin issuer': jwt.sign({ id: 1, rol: 'directora' }, SECRETO, { expiresIn: '1h' }),
	'con alg none': `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ id: 1, rol: 'directora', iss: 'asistencia-escolar', iat: AHORA, exp: AHORA + 3600 })}.`,
	'de una cuenta que no existe': firmar({ id: 99, rol: 'directora' }),
	'de una cuenta desactivada': firmar({ id: 3, rol: 'escaner' }),
	// iat de hace una hora; la cuenta 4 cambió su contraseña hace un minuto.
	'emitido antes del cambio de contraseña': jwt.sign({ id: 4, rol: 'directora', iat: AHORA - 3600 }, SECRETO, { issuer: 'asistencia-escolar', expiresIn: '8h' }),
};

const TOKEN_DIRECTORA = firmar({ id: 1, rol: 'directora' });
const TOKEN_ESCANER = firmar({ id: 2, rol: 'escaner' });
// Firma válida, pero el token dice "directora" y la BD dice "escaner": manda la BD.
const TOKEN_ESCANER_QUE_DICE_DIRECTORA = firmar({ id: 2, rol: 'directora' });

// Cada petición sale de una IP distinta: así ningún rate limit interfiere con las pruebas.
let ip = 0;
const siguienteIp = () => { ip += 1; return `10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}`; };

const urlDe = ruta => ruta.split(' ')[1].replace(':fecha', '2026-11-16').replace(/:[A-Za-z]+/g, '7');
const pedir = (ruta, token) => {
	const [metodo] = ruta.split(' ');
	const conCuerpo = !['GET', 'DELETE'].includes(metodo);
	return inject(app, {
		method: metodo,
		url: urlDe(ruta),
		remoteAddress: siguienteIp(),
		headers: token ? { authorization: `Bearer ${token}` } : {},
		// Correo único: los límites de recuperación también cuentan por correo.
		body: conCuerpo ? { email: `prueba${ip}@prueba.test` } : undefined,
	});
};

// Pasó la autenticación y la autorización: cualquier cosa menos 401, 403 o "ruta no encontrada".
const assertPermitida = (res, contexto) => {
	assert.ok(![401, 403].includes(res.status), `${contexto}: esperaba acceso y respondió ${res.status} ${res.text}`);
	assert.notEqual(res.json?.message, 'Ruta no encontrada', `${contexto}: la ruta no existe`);
};

before(() => {
	mock.method(db, 'query', bdSimulada);
	// /recuperar/solicitar responde y luego trabaja en segundo plano; aquí no hace falta.
	mock.method(RecuperacionService, 'request', async () => {});
});

describe('inventario de rutas', () => {
	test('cada ruta de los routers tiene declarado quién puede usarla, y no sobran entradas', () => {
		const declaradas = new Set(rutasDeclaradas);
		const sinDeclarar = rutasDeclaradas.filter(ruta => !(ruta in ACCESO));
		const sobrantes = Object.keys(ACCESO).filter(ruta => !declaradas.has(ruta));
		assert.deepEqual(sinDeclarar, [], 'Rutas nuevas sin regla de acceso en esta prueba');
		assert.deepEqual(sobrantes, [], 'Reglas de rutas que ya no existen');
		assert.equal(rutasDeclaradas.length, Object.keys(ACCESO).length);
	});

	test('la app monta exactamente estos 6 routers', () => {
		const montados = app.router.stack.filter(layer => Array.isArray(layer.handle?.stack));
		assert.equal(montados.length, Object.keys(routers).length);
		for (const router of Object.values(routers)) {
			assert.ok(montados.some(layer => layer.handle === router), 'Router de módulo sin montar');
		}
	});
});

describe('sin sesión', () => {
	for (const ruta of Object.keys(ACCESO)) {
		test(`${ruta} -> ${ACCESO[ruta] === 'publico' ? 'accesible' : '401'}`, async () => {
			const res = await pedir(ruta);
			if (ACCESO[ruta] === 'publico') assertPermitida(res, ruta);
			else assert.equal(res.status, 401, `${ruta}: ${res.text}`);
		});
	}

	test('/health y /api/health son públicos (sin BD responden 503, nunca 401)', async () => {
		for (const url of ['/health', '/api/health']) {
			const res = await inject(app, { url, remoteAddress: siguienteIp() });
			assert.equal(res.status, 503, `${url}: ${res.text}`);
		}
	});
});

describe('tokens inválidos -> 401 en todas las rutas con sesión', () => {
	const protegidas = Object.keys(ACCESO).filter(ruta => ACCESO[ruta] !== 'publico');
	for (const [nombre, token] of Object.entries(TOKENS_INVALIDOS)) {
		test(`token ${nombre}`, async () => {
			for (const ruta of protegidas) {
				const res = await pedir(ruta, token);
				assert.equal(res.status, 401, `${ruta} con token ${nombre}: ${res.status} ${res.text}`);
			}
		});
	}

	test('cabecera sin "Bearer " -> 401', async () => {
		const res = await inject(app, { url: '/api/auth/me', remoteAddress: siguienteIp(), headers: { authorization: TOKEN_DIRECTORA } });
		assert.equal(res.status, 401);
	});
});

describe('rol escaner', () => {
	for (const ruta of Object.keys(ACCESO).filter(r => ACCESO[r] !== 'publico')) {
		const permitida = ACCESO[ruta] === 'sesion';
		test(`${ruta} -> ${permitida ? 'permitida' : '403 sin tocar la BD'}`, async () => {
			const antes = consultas.length;
			const res = await pedir(ruta, TOKEN_ESCANER);
			if (permitida) {
				assertPermitida(res, ruta);
			} else {
				assert.equal(res.status, 403, `${ruta}: ${res.status} ${res.text}`);
				assert.equal(consultas.length, antes, `${ruta}: el escaner llegó a consultar la BD`);
			}
		});
	}

	test('un token de escaner que dice "rol: directora" sigue siendo escaner (el rol sale de la BD)', async () => {
		for (const ruta of Object.keys(ACCESO).filter(r => ACCESO[r] === 'directora')) {
			const res = await pedir(ruta, TOKEN_ESCANER_QUE_DICE_DIRECTORA);
			assert.equal(res.status, 403, `${ruta}: ${res.status}`);
		}
	});
});

describe('rol directora', () => {
	for (const ruta of Object.keys(ACCESO).filter(r => ACCESO[r] !== 'publico')) {
		test(`${ruta} -> permitida`, async () => {
			assertPermitida(await pedir(ruta, TOKEN_DIRECTORA), ruta);
		});
	}
});

describe('la BD simulada no deja pasar nada por accidente', () => {
	test('una ruta protegida con token válido llega al controlador (418) o a la validación (400)', async () => {
		const res = await pedir('GET /api/alumnos/:id', TOKEN_DIRECTORA);
		assert.equal(res.status, LLEGO_AL_CONTROLADOR);
		const conValidacion = await pedir('POST /api/alumnos', TOKEN_DIRECTORA);
		assert.equal(conValidacion.status, 400);
	});

	test('el secreto de prueba no es el de producción', () => {
		assert.notEqual(SECRETO, 'cambia-esta-clave-en-produccion');
		assert.ok(crypto.timingSafeEqual(Buffer.from(SECRETO), Buffer.from(process.env.JWT_SECRET)));
	});
});
