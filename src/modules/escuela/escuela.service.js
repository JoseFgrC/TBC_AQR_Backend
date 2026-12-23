import { db } from '../../config/db.js';
import { logger } from '../../utils/logger.js';
import { deletePhoto, processPhoto, savePhoto } from '../alumnos/fotos.service.js';

// Datos de la escuela (tabla escuela, una fila). Es la única fuente del nombre: panel, PDF, credenciales,
// correos, Telegram y manifest lo leen de aquí. Se guarda en memoria 60 s (o hasta que la directora
// los cambie) para no consultar la BD en cada aviso o PDF.
export const TURNOS = ['matutino', 'vespertino', 'nocturno', 'mixto'];
// Mientras no se ha podido leer la BD (o en pruebas sin BD): textos neutros, nunca el nombre de una escuela.
export const ESCUELA_SIN_DATOS = Object.freeze({ nombre: 'Escuela', nombre_corto: 'Escuela', cct: null, direccion: null, turno: null, logo_url: null });
const TTL_MS = 60_000;

let cache = null;
let leidoEn = 0;

const COLUMNAS = 'nombre, nombre_corto, cct, direccion, turno, logo_url';

// Guarda en memoria la fila leída de la BD (con los campos que falten en neutro).
const recordar = fila => {
	cache = Object.freeze({ ...ESCUELA_SIN_DATOS, ...fila });
	leidoEn = Date.now();
};

export default class EscuelaService {
	// Lo último que se leyó (síncrono, para los PDF). Llama antes a datos() para tenerlo fresco.
	static actual() {
		return cache ?? ESCUELA_SIN_DATOS;
	}

	// Lee de la BD si no hay copia o ya tiene más de 60 s. Nunca lanza: si la BD falla se usa la última copia.
	static async datos() {
		if (cache && Date.now() - leidoEn < TTL_MS) return cache;
		try {
			const [rows] = await db.query(`SELECT ${COLUMNAS} FROM escuela WHERE id = 1`);
			if (rows?.[0]?.nombre) recordar(rows[0]);
		} catch (error) {
			logger.warn('Datos de la escuela: no se pudieron leer', error.code ?? error.message);
		}
		return this.actual();
	}

	// Lo que se puede ver sin sesión (login, manifest): sin dirección ni CCT.
	static async publicos() {
		const { nombre, nombre_corto, turno, logo_url } = await this.datos();
		return { nombre, nombre_corto, turno, logo_url };
	}

	static olvidar() {
		cache = null;
		leidoEn = 0;
	}

	// Para pruebas y scripts sin BD: fija los datos y ya no consulta la BD (hasta olvidar() o leer()).
	static usar(datos) {
		cache = Object.freeze({ ...ESCUELA_SIN_DATOS, ...datos });
		leidoEn = Infinity;
	}

	static async leer() {
		this.olvidar();
		const [rows] = await db.query(`SELECT ${COLUMNAS}, actualizado_en FROM escuela WHERE id = 1`);
		if (!rows[0]) return { ...ESCUELA_SIN_DATOS, actualizado_en: null };
		recordar(rows[0]);
		return rows[0];
	}

	// Campos vacíos -> NULL (menos nombre y nombre corto, obligatorios). Crea la fila si no existe.
	static async guardar({ nombre, nombre_corto, cct, direccion, turno }) {
		const limpio = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
		await db.query(
			`INSERT INTO escuela (id, nombre, nombre_corto, cct, direccion, turno) VALUES (1, ?, ?, ?, ?, ?)
			 ON DUPLICATE KEY UPDATE nombre = VALUES(nombre), nombre_corto = VALUES(nombre_corto), cct = VALUES(cct),
			                         direccion = VALUES(direccion), turno = VALUES(turno)`,
			[nombre.trim(), nombre_corto.trim(), limpio(cct)?.toUpperCase() ?? null, limpio(direccion), limpio(turno)],
		);
		return this.leer();
	}

	// El logo se valida y recodifica igual que las fotos (JPG o PNG reales, sin EXIF, máx. 600x750).
	// El anterior se borra solo cuando el nuevo ya quedó guardado.
	static async guardarLogo(file) {
		const jpeg = await processPhoto(file.buffer);
		const { logo_url: anterior } = await this.leer();
		const nueva = await savePhoto(jpeg);
		try {
			await db.query('UPDATE escuela SET logo_url = ? WHERE id = 1', [nueva]);
		} catch (error) {
			await deletePhoto(nueva);
			throw error;
		}
		if (anterior && anterior !== nueva) await deletePhoto(anterior);
		return this.leer();
	}

	static async quitarLogo() {
		const { logo_url: anterior } = await this.leer();
		await db.query('UPDATE escuela SET logo_url = NULL WHERE id = 1');
		if (anterior) await deletePhoto(anterior);
		return this.leer();
	}
}
