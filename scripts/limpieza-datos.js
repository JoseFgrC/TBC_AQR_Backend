// Conservación de datos (aviso de privacidad): borra lo vencido de los alumnos dados de baja o egresados.
//   npm run limpieza-datos -- --simular [--log archivo]                 solo muestra qué borraría (no toca nada)
//   npm run limpieza-datos -- --respaldo <archivo.sql.gz> [--log archivo] borra; exige un respaldo de menos de 1 hora
//   npm run limpieza-datos -- --comprobar                                 sale con 0 si hay algo vencido y 10 si no
// En el servidor no se corre a mano: deploy/limpieza-datos.sh (cron diario) comprueba, respalda solo si hay algo
// vencido y luego llama a este script. La salida guarda ids y conteos, nunca nombres; las fallas empiezan con "ERROR:".
import fs from 'node:fs';
import zlib from 'node:zlib';

// Código de salida de --comprobar cuando no hay nada vencido (lo revisa deploy/limpieza-datos.sh).
const NADA_VENCIDO = 10;
const USO = 'Uso: npm run limpieza-datos -- --simular   o   npm run limpieza-datos -- --respaldo <archivo.sql.gz>   [--log archivo]';
const RESPALDO_MAX_MS = 60 * 60 * 1000;
const args = process.argv.slice(2);
const valor = nombre => (args.includes(nombre) ? args[args.indexOf(nombre) + 1] : undefined);
const comprobar = args.includes('--comprobar');
const simular = args.includes('--simular') || comprobar;
const respaldo = valor('--respaldo');
const log = valor('--log');

const fallar = mensaje => {
	console.error(`ERROR: ${mensaje}`);
	process.exit(1);
};

// El respaldo debe existir, ser reciente y descomprimirse sin error (antes de conectar a la BD).
const revisarRespaldo = archivo => {
	if (!archivo || !fs.existsSync(archivo)) fallar(`No encuentro el respaldo "${archivo ?? ''}". ${USO}`);
	const { mtimeMs, size } = fs.statSync(archivo);
	if (!size || Date.now() - mtimeMs > RESPALDO_MAX_MS) fallar(`El respaldo ${archivo} está vacío o tiene más de 1 hora. Haz uno nuevo antes de borrar.`);
	try { zlib.gunzipSync(fs.readFileSync(archivo)); } catch { fallar(`El respaldo ${archivo} no se puede descomprimir.`); }
};

if (!simular && !respaldo) fallar(`Falta --simular o --respaldo <archivo>. ${USO}`);
if (!simular) revisarRespaldo(respaldo);

await import('dotenv/config');
const { db } = await import('../src/config/db.js');
const { env } = await import('../src/config/env.js');
const { planLimpieza, ejecutarLimpieza, verificarCarpetaFotos, DIAS_DATOS_PERSONALES, DIAS_HISTORIAL } = await import('../src/modules/alumnos/limpieza.service.js');

const avisoSinFecha = sinFecha => `Aviso: ${sinFecha} baja(s) sin fecha de baja no se tocan; revísalas en el panel.`;

const escribir = lineas => {
	const texto = `${lineas.join('\n')}\n`;
	process.stdout.write(texto);
	if (log) fs.appendFileSync(log, texto, { mode: 0o600 });
};

try {
	const plan = await planLimpieza();
	if (comprobar) {
		verificarCarpetaFotos(plan);
		const vencidos = plan.personales.length + plan.historial.length;
		console.log(`Vencidos: ${vencidos} (30 días: ${plan.personales.length}, 1 año: ${plan.historial.length})`);
		// En el cron diario casi siempre no hay nada vencido: el aviso de bajas sin fecha debe salir aquí también.
		if (plan.sin_fecha) console.log(avisoSinFecha(plan.sin_fecha));
		process.exitCode = vencidos ? 0 : NADA_VENCIDO;
	} else {
		const ahora = new Date().toISOString();
		// El plan se escribe ANTES de borrar: si algo falla a la mitad, el log dice qué se iba a borrar.
		escribir([
			`== ${ahora} limpieza de datos ${simular ? '(SIMULACIÓN: no se borra nada)' : ''} BD ${env.db.database}`,
			`A los ${DIAS_DATOS_PERSONALES} días de la baja (foto, cuenta del portal y tutores): ${plan.personales.length} alumno(s)`,
			...plan.personales.map(a => `  alumno ${a.id} (${a.motivo} ${a.baja_en}): foto=${Number(a.foto) ? 'sí' : 'no'} cuenta=${Number(a.cuenta) ? 'sí' : 'no'} tutores=${a.tutores}`),
			`Al año de la baja (asistencia, calificaciones y el alumno): ${plan.historial.length} alumno(s)`,
			...plan.historial.map(a => `  alumno ${a.id} (${a.motivo} ${a.baja_en}): asistencias=${a.asistencias} calificaciones=${a.calificaciones}`),
			...(plan.sin_fecha ? [avisoSinFecha(plan.sin_fecha)] : []),
		]);
		if (simular) {
			try { verificarCarpetaFotos(plan); } catch (error) { escribir([`ERROR: ${error.message} (al borrar de verdad se detendría aquí).`]); process.exitCode = 1; }
		} else {
			const resumen = await ejecutarLimpieza(plan);
			const lineas = [`Respaldo previo: ${respaldo}`, `Borrado: ${JSON.stringify(resumen)}`];
			if (resumen.fotos_sin_borrar.length) {
				lineas.push(`ERROR: no se pudo borrar la foto de los alumnos ${resumen.fotos_sin_borrar.map(f => `${f.id} (${f.foto})`).join(', ')}; bórrala a mano (carpeta de fotos o Cloudinary).`);
				process.exitCode = 1;
			}
			escribir(lineas);
		}
	}
} catch (error) {
	const parcial = error.resumen ? ` Ya borrado antes de la falla: ${JSON.stringify(error.resumen)}.` : '';
	const mensaje = `ERROR: la limpieza falló: ${error.code ?? ''} ${error.message}.${parcial} Lo borrado de alumnos anteriores se conserva borrado; el respaldo previo es ${respaldo ?? '(simulación)'}.`;
	console.error(mensaje);
	if (log) fs.appendFileSync(log, `${mensaje}\n`, { mode: 0o600 });
	process.exitCode = 1;
} finally {
	await db.end();
}
