// Protecciones de los scripts de la guía. Se ejecutan ANTES de tocar la BD o arrancar el backend.
// - Nunca en producción (NODE_ENV=production) ni contra una BD que no sea local.
// - Escribir en la BD exige la bandera explícita --bd-de-pruebas.
// - Antes de escribir se hace un respaldo completo (mysqldump + uploads/) y se imprime cómo restaurarlo.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BANDERA_ESCRITURA = '--bd-de-pruebas';
export const HOSTS_LOCALES = ['127.0.0.1', 'localhost', '::1'];
const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Devuelve la lista de problemas (vacía si se puede seguir). Pura: fácil de probar.
export const problemasDeEntorno = ({ env = process.env, argv = process.argv, escribe = false } = {}) => {
	const problemas = [];
	if (String(env.NODE_ENV || '').trim().toLowerCase() === 'production') problemas.push('NODE_ENV=production: estos scripts no corren en producción.');
	// Sin DB_HOST el backend usa 127.0.0.1 (src/config/env.js).
	const host = String(env.DB_HOST ?? '127.0.0.1').trim().toLowerCase() || '127.0.0.1';
	if (!HOSTS_LOCALES.includes(host)) problemas.push(`DB_HOST=${host}: solo se permite una BD local (${HOSTS_LOCALES.join(', ')}).`);
	if (escribe && !argv.includes(BANDERA_ESCRITURA)) {
		problemas.push(`Este script ESCRIBE datos de ejemplo en la BD ${env.DB_NAME || 'TBC_AQR'}. Si es una BD de pruebas, vuelve a correrlo con ${BANDERA_ESCRITURA}.`);
	}
	return problemas;
};

export const verificarEntorno = opciones => {
	const problemas = problemasDeEntorno(opciones);
	if (!problemas.length) return;
	console.error('No se ejecuta:');
	for (const problema of problemas) console.error(` - ${problema}`);
	process.exit(1);
};

// Respaldo completo de la BD y de uploads/ en GUIA_RESPALDO_DIR (por defecto, una carpeta junto al
// backend: ../respaldo-antes-guia-AAAA-MM-DD_HHMM). La contraseña va en un archivo temporal 600, no
// en la línea de comandos (se vería en `ps`). Devuelve la carpeta.
export const respaldar = async ({ env = process.env } = {}) => {
	const sello = new Date().toLocaleString('sv-SE').replace(' ', '_').replace(/:\d\d$/, '').replace(':', '');
	const carpeta = path.resolve(env.GUIA_RESPALDO_DIR || path.join(BACKEND_DIR, '..', `respaldo-antes-guia-${sello}`));
	const bd = env.DB_NAME || 'TBC_AQR';
	await fs.mkdir(carpeta, { recursive: true, mode: 0o700 });

	const temporal = await fs.mkdtemp(path.join(os.tmpdir(), 'guia-respaldo-'));
	const credenciales = path.join(temporal, 'my.cnf');
	await fs.writeFile(credenciales, [
		'[client]',
		`user=${env.DB_USER || 'root'}`,
		`password=${env.DB_PASSWORD || ''}`,
		`host=${env.DB_HOST || '127.0.0.1'}`,
		`port=${env.DB_PORT || 3306}`,
		'',
	].join('\n'), { mode: 0o600 });
	const sql = path.join(carpeta, `${bd}.sql`);
	try {
		const volcado = execFileSync('mysqldump', [
			`--defaults-extra-file=${credenciales}`,
			'--single-transaction', '--routines', '--triggers', '--events', '--set-gtid-purged=OFF',
			'--databases', bd,
		], { maxBuffer: 1024 * 1024 * 512 });
		await fs.writeFile(sql, volcado, { mode: 0o600 });
	} catch (error) {
		throw new Error(`El respaldo falló; no se escribió nada en la BD. ${error.stderr?.toString().trim() || error.message}`);
	} finally {
		await fs.rm(temporal, { recursive: true, force: true });
	}

	const texto = await fs.readFile(sql, 'utf8');
	if (!/^CREATE TABLE/m.test(texto) || !/^CREATE\b[^\n]*\bPROCEDURE\b/m.test(texto) || !texto.includes('-- Dump completed')) {
		throw new Error(`El respaldo ${sql} está vacío o incompleto (sin tablas, procedimientos o fin del volcado); no se escribió nada en la BD.`);
	}
	const uploads = path.join(BACKEND_DIR, 'uploads');
	await fs.cp(uploads, path.join(carpeta, 'uploads'), { recursive: true }).catch(error => { if (error.code !== 'ENOENT') throw error; });

	console.log(`\nRespaldo listo en ${carpeta}`);
	console.log('Para restaurarlo (borra y vuelve a crear las tablas y procedimientos de la BD):');
	console.log(`  mysql -u ${env.DB_USER || 'root'} -p < "${sql}"`);
	console.log(`  rm -rf "${uploads}" && cp -a "${path.join(carpeta, 'uploads')}" "${uploads}"\n`);
	return carpeta;
};
