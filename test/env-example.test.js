import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// M8: .env.example documenta cada variable que lee el código, con un comentario, y sus valores
// coinciden con la base que crea schema.sql y con lo que escribe deploy/03-backend.sh.
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const leer = archivo => fs.readFileSync(path.join(RAIZ, archivo), 'utf8');
const archivosJs = dir => fs.readdirSync(path.join(RAIZ, dir), { recursive: true })
	.filter(nombre => nombre.endsWith('.js')).map(nombre => path.join(dir, nombre));
// Solo para pruebas (carpeta temporal de fotos); no va en el .env.
const SOLO_PRUEBAS = new Set(['UPLOADS_DIR']);

const ejemplo = leer('.env.example');
const lineas = ejemplo.split('\n');
const variables = new Map(lineas.flatMap(linea => {
	const m = /^([A-Z_]+)=(.*)$/.exec(linea);
	return m ? [[m[1], m[2]]] : [];
}));

test('cada process.env.X del código está en .env.example', () => {
	// scripts/guia/ es una herramienta de desarrollo: sus variables (GUIA_*, PLAYWRIGHT_PATH, CHROME_PATH)
	// se documentan en scripts/guia/README.md y no van en el .env del servidor.
	const scripts = archivosJs('scripts').filter(archivo => !archivo.startsWith(path.join('scripts', 'guia') + path.sep));
	const usadas = new Set([...archivosJs('src'), ...scripts, 'server.js']
		.flatMap(archivo => [...leer(archivo).matchAll(/process\.env\.([A-Z_]+)/g)].map(m => m[1])));
	const faltan = [...usadas].filter(nombre => !variables.has(nombre) && !SOLO_PRUEBAS.has(nombre));
	assert.deepEqual(faltan, []);
});

test('cada variable de .env.example la lee el código (sin sobrantes como SCHOOL_NAME)', () => {
	const codigo = [...archivosJs('src'), ...archivosJs('scripts'), 'server.js'].map(leer).join('\n');
	const sobran = [...variables.keys()].filter(nombre => !codigo.includes(`process.env.${nombre}`));
	assert.deepEqual(sobran, []);
});

test('cada variable lleva un comentario justo arriba', () => {
	const sinComentario = lineas.flatMap((linea, i) => {
		const m = /^([A-Z_]+)=/.exec(linea);
		return m && !lineas[i - 1]?.startsWith('#') ? [m[1]] : [];
	});
	assert.deepEqual(sinComentario, []);
});

test('valores de producción', () => {
	const bd = /CREATE DATABASE IF NOT EXISTS (\w+)/.exec(leer('database/schema.sql'))[1];
	assert.equal(variables.get('DB_NAME'), bd);
	assert.equal(variables.get('DB_NAME'), 'TBC_AQR');
	assert.equal(variables.get('NODE_ENV'), 'production');
	assert.equal(variables.get('HOST'), '127.0.0.1');
	assert.equal(variables.get('PUBLIC_URL'), 'https://tu-dominio');
	assert.equal(variables.get('ALLOWED_ORIGINS'), 'https://tu-dominio');
	assert.equal(variables.get('JWT_SECRET'), '', 'el ejemplo no debe traer un secreto');
	assert.notEqual(variables.get('DB_USER'), 'root');
	assert.match(ejemplo, /openssl rand -base64 48/);
});

test('el default de DB_NAME en env.js es TBC_AQR', () => {
	assert.match(leer('src/config/env.js'), /process\.env\.DB_NAME \|\| 'TBC_AQR'/);
});

test('deploy/03-backend.sh y 02-mysql.sh escriben las variables del servidor', () => {
	const scripts = leer('deploy/03-backend.sh') + leer('deploy/02-mysql.sh');
	const escritas = new Set([...scripts.matchAll(/env_set(?:_si_falta)? ([A-Z_]+)/g)].map(m => m[1]));
	const opcionales = new Set(['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']);
	const faltan = [...variables.keys()].filter(nombre => !escritas.has(nombre) && !opcionales.has(nombre));
	assert.deepEqual(faltan, []);
});
