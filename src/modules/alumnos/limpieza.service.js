import { db } from '../../config/db.js';
import fs from 'node:fs';
import { describeError, logger } from '../../utils/logger.js';
import { CARPETA_FOTOS, deletePhoto, FOTOS_EN_CLOUDINARY, referenciaFoto } from './fotos.service.js';

// Conservación de datos que promete el aviso de privacidad (frontend: AvisoPrivacidad.jsx):
//  - a los 30 días de la baja (o del egreso): foto, cuenta del portal y vínculo de Telegram de sus tutores;
//  - al año: asistencia, calificaciones (y su historial) y el alumno.
// Nunca toca alumnos activos: el plan solo los lee y, al ejecutar, cada alumno se vuelve a revisar con su fila
// bloqueada (FOR UPDATE) dentro de su propia transacción; si lo reactivaron o la fecha ya no cumple, se omite.
// Un tutor con otros alumnos conserva su registro y su Telegram; uno que se queda sin alumnos se borra.
// Quien lo corre debe haber hecho un respaldo antes (deploy/limpieza-datos.sh).
export const DIAS_DATOS_PERSONALES = 30;
export const DIAS_HISTORIAL = 365;

const BAJA_VENCIDA = 'a.activo = FALSE AND a.baja_en IS NOT NULL AND a.baja_en <= NOW() - INTERVAL ? DAY';

// Solo lectura: qué se borraría hoy. Sin nombres (el log no guarda datos personales).
export const planLimpieza = async () => {
	const [personales] = await db.query(
		`SELECT a.id, DATE_FORMAT(a.baja_en, '%Y-%m-%d') AS baja_en, COALESCE(a.motivo_baja, 'baja') AS motivo,
		        a.foto_url IS NOT NULL AS foto,
		        EXISTS (SELECT 1 FROM alumno_cuentas c WHERE c.id_alumno = a.id) AS cuenta,
		        (SELECT COUNT(*) FROM alumno_tutores t WHERE t.id_alumno = a.id) AS tutores
		 FROM alumnos a
		 WHERE ${BAJA_VENCIDA}
		   AND (a.foto_url IS NOT NULL OR EXISTS (SELECT 1 FROM alumno_cuentas c WHERE c.id_alumno = a.id)
		        OR EXISTS (SELECT 1 FROM alumno_tutores t WHERE t.id_alumno = a.id))
		 ORDER BY a.id`,
		[DIAS_DATOS_PERSONALES],
	);
	const [historial] = await db.query(
		`SELECT a.id, DATE_FORMAT(a.baja_en, '%Y-%m-%d') AS baja_en, COALESCE(a.motivo_baja, 'baja') AS motivo,
		        (SELECT COUNT(*) FROM asistencias s WHERE s.id_alumno = a.id) AS asistencias,
		        (SELECT COUNT(*) FROM calificaciones k WHERE k.id_alumno = a.id) AS calificaciones
		 FROM alumnos a
		 WHERE ${BAJA_VENCIDA}
		 ORDER BY a.id`,
		[DIAS_HISTORIAL],
	);
	// Bajas sin fecha (datos de antes de que se guardara baja_en): no se tocan; se avisan para revisarlas.
	const [[{ sin_fecha: sinFecha }]] = await db.query('SELECT COUNT(*) AS sin_fecha FROM alumnos a WHERE a.activo = FALSE AND a.baja_en IS NULL');
	return { personales, historial, sin_fecha: Number(sinFecha) };
};

// Revisa (con la fila bloqueada) que siga dado de baja hace al menos `dias`. Devuelve la fila o null.
const revisar = async (conn, id, dias) => {
	const [[fila]] = await conn.query(
		'SELECT activo, foto_url, (baja_en IS NOT NULL AND baja_en <= NOW() - INTERVAL ? DAY) AS cumple FROM alumnos WHERE id = ? FOR UPDATE',
		[dias, id],
	);
	return fila && !Number(fila.activo) && Number(fila.cumple) ? fila : null;
};

// Cuenta del portal, vínculos con sus tutores (y los tutores que se quedan sin alumnos) y la foto.
const borrarDatosPersonales = async (conn, id, resumen) => {
	const [cuentas] = await conn.query('DELETE FROM alumno_cuentas WHERE id_alumno = ?', [id]);
	resumen.cuentas += cuentas.affectedRows;
	const [tutores] = await conn.query('SELECT id_padre FROM alumno_tutores WHERE id_alumno = ?', [id]);
	const [vinculos] = await conn.query('DELETE FROM alumno_tutores WHERE id_alumno = ?', [id]);
	resumen.vinculos += vinculos.affectedRows;
	for (const { id_padre: idPadre } of tutores) {
		const [borrado] = await conn.query('DELETE FROM padres WHERE id = ? AND NOT EXISTS (SELECT 1 FROM alumno_tutores t WHERE t.id_padre = padres.id)', [idPadre]);
		resumen.tutores_borrados += borrado.affectedRows;
	}
	await conn.query('UPDATE alumnos SET foto_url = NULL WHERE id = ? AND activo = FALSE', [id]);
};

const HISTORIAL = ['asistencias', 'calificaciones', 'calificaciones_historial', 'avisos_falta', 'credenciales_historial'];

const conTransaccion = async trabajo => {
	const conn = await db.getConnection();
	try {
		await conn.beginTransaction();
		const resultado = await trabajo(conn);
		await conn.commit();
		return resultado;
	} catch (error) {
		// Si la conexión se cayó, el rollback también falla: se lanza la causa original, no la del rollback.
		await conn.rollback().catch(fallo => logger.warn('Limpieza: el rollback también falló', describeError(fallo)));
		throw error;
	} finally {
		conn.release();
	}
};

// Ejecuta el plan. Cada alumno va en su transacción: si algo falla se deshace ese alumno y se detiene; el error lleva
// `resumen` con lo ya hecho. La foto (archivo o Cloudinary) se borra justo después del commit de su alumno: si la BD
// falla, la foto sigue ahí, y si falla un alumno posterior, las de los anteriores ya se borraron.
// Si una foto no se puede borrar (deletePhoto devuelve false), su alumno queda en fotos_sin_borrar para revisarla a mano:
// su URL ya no está en la BD y la siguiente corrida no la volvería a intentar.
// Si hay fotos que borrar y la carpeta de fotos no existe, UPLOADS_DIR está mal o se corrió desde otra carpeta: cada
// borrado daría "no estaba" y las fotos seguirían en disco sin URL en la BD. Se detiene antes de tocar nada.
export const verificarCarpetaFotos = (plan, { carpetaFotos = CARPETA_FOTOS, enNube = FOTOS_EN_CLOUDINARY } = {}) => {
	if (enNube || !plan.personales.some(alumno => Number(alumno.foto))) return;
	if (!fs.existsSync(carpetaFotos)) {
		throw new Error(`no existe la carpeta de fotos ${carpetaFotos} (¿UPLOADS_DIR mal configurado o se corrió fuera de la carpeta del backend?); no se borró nada`);
	}
};

export const ejecutarLimpieza = async (plan, { borrarFoto = deletePhoto, carpetaFotos } = {}) => {
	verificarCarpetaFotos(plan, { carpetaFotos });
	const resumen = { fotos: 0, fotos_sin_borrar: [], cuentas: 0, vinculos: 0, tutores_borrados: 0, asistencias: 0, calificaciones: 0, alumnos_borrados: 0, omitidos: 0 };
	const porAlumno = async (id, dias, borrar) => {
		const foto = await conTransaccion(async conn => {
			const fila = await revisar(conn, id, dias);
			if (!fila) { resumen.omitidos++; return null; }
			await borrar(conn);
			return fila.foto_url;
		});
		if (!foto) return;
		if (await borrarFoto(foto)) resumen.fotos++;
		else resumen.fotos_sin_borrar.push({ id, foto: referenciaFoto(foto) });
	};
	try {
		for (const { id } of plan.personales) {
			await porAlumno(id, DIAS_DATOS_PERSONALES, conn => borrarDatosPersonales(conn, id, resumen));
		}
		for (const { id } of plan.historial) {
			await porAlumno(id, DIAS_HISTORIAL, async conn => {
				for (const tabla of HISTORIAL) {
					const [borradas] = await conn.query(`DELETE FROM ${tabla} WHERE id_alumno = ?`, [id]);
					if (tabla === 'asistencias') resumen.asistencias += borradas.affectedRows;
					if (tabla === 'calificaciones') resumen.calificaciones += borradas.affectedRows;
				}
				await borrarDatosPersonales(conn, id, resumen);
				const [alumno] = await conn.query('DELETE FROM alumnos WHERE id = ? AND activo = FALSE', [id]);
				resumen.alumnos_borrados += alumno.affectedRows;
			});
		}
	} catch (error) {
		error.resumen = resumen;
		throw error;
	}
	return resumen;
};
