import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Hallazgo del 2026-12-21: una BD creada antes de Calificaciones y sin schema_migraciones registraba
// 2026-12-20_calificaciones.sql como "incluida_en_schema" (schema.sql ya la declara) y nunca la
// ejecutaba: Calificaciones daba 500 (ER_SP_DOES_NOT_EXIST). Solo se da por incluida si su tabla existe.
const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy', 'lib.sh');

// mysql_root simulado: responde a las consultas de lib.sh con las tablas que "existen" y anota los INSERT.
const correr = (tablas, funcion) => execFileSync('bash', ['-c', `
	source "$LIB"
	trap - ERR
	TABLAS=" $TABLAS "
	mysql_root() {
		local sql="\${*: -1}"
		if [[ $sql == *"TABLE_NAME = 'schema_migraciones'"* ]]; then echo 0
		elif [[ $sql =~ TABLE_NAME\\ =\\ \\'([a-z_]+)\\' ]]; then [[ $TABLAS == *" \${BASH_REMATCH[1]} "* ]] && echo 1 || echo 0
		elif [[ $sql == INSERT* ]]; then echo "SQL: $sql"
		fi
		return 0
	}
	${funcion}
`], { env: { ...process.env, LIB: lib, TABLAS: tablas.join(' ') }, encoding: 'utf8' });

test('BD vieja sin las tablas de Calificaciones: la migración queda pendiente', () => {
	const salida = correr(['admins', 'admin_codigos'], 'asegurar_tabla_migraciones');
	assert.match(salida, /INSERT IGNORE INTO schema_migraciones \(archivo, origen\) VALUES \('2026-10-26_recuperacion_telegram\.sql'/);
	assert.doesNotMatch(salida, /VALUES \('2026-12-20_calificaciones\.sql'/);
});

test('BD creada con el schema.sql actual: las dos quedan como incluidas', () => {
	const salida = correr(['admins', 'admin_codigos', 'ciclos'], 'asegurar_tabla_migraciones');
	assert.match(salida, /VALUES \('2026-10-26_recuperacion_telegram\.sql'/);
	assert.match(salida, /VALUES \('2026-12-20_calificaciones\.sql'/);
});

// Revisión del 2026-12-23: una migración sin CREATE TABLE (p. ej. 2026-12-21_sesiones_y_bajas.sql) quedaba
// pendiente siempre y, al ejecutarse sobre un schema.sql más nuevo, reinstalaba procedimientos viejos.
test('migración sin tabla propia: incluida si existe la tabla de una migración posterior', () => {
	const salida = correr(['admins', 'admin_codigos', 'ciclos', 'grupos', 'alumno_cuentas', 'escuela'], 'asegurar_tabla_migraciones');
	assert.match(salida, /VALUES \('2026-12-21_sesiones_y_bajas\.sql'/);
	assert.match(salida, /VALUES \('2026-12-23_escuela_y_cuentas\.sql'/);
});

test('BD recién creada por 02-mysql.sh: todas las migraciones de schema.sql quedan incluidas', () => {
	const salida = correr([], 'BD_RECIEN_CREADA=1; asegurar_tabla_migraciones');
	for (const archivo of ['2026-12-20_calificaciones', '2026-12-21_sesiones_y_bajas', '2026-12-22_grupos', '2026-12-22_portal_alumno', '2026-12-23_escuela_y_cuentas']) {
		assert.match(salida, new RegExp(`VALUES \\('${archivo}\\.sql'`), archivo);
	}
});

test('BD vieja sin las tablas posteriores: la migración sin tabla sigue pendiente', () => {
	const salida = correr(['admins', 'admin_codigos', 'ciclos'], 'asegurar_tabla_migraciones');
	assert.doesNotMatch(salida, /VALUES \('2026-12-21_sesiones_y_bajas\.sql'/);
});
