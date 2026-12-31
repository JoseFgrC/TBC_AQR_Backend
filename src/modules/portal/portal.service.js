import QRCode from 'qrcode';
import { db } from '../../config/db.js';
import EscuelaService from '../escuela/escuela.service.js';
import { AppError } from '../../middlewares/error.middlewares.js';
import { estadoMateria, parcialesDe, resumenDe, semestresConPeriodos, semestrePorDefecto } from '../calificaciones/calificaciones.service.js';
import { createQrDinamico, enabled as qrEnabled, VIGENCIA_S } from './qr-dinamico.js';

// Motivo de fn_motivo_sin_clases para un día de la semana sin horario.
const SIN_HORARIO = 'Sin clases este día';

export const QR_NO_DISPONIBLE = 'La credencial del celular no está disponible. Usa tu credencial impresa.';

const toNumber = value => (value === null || value === undefined ? null : Number(value));

export default class PortalService {
	// QR firmado que vence en 30 s. Nunca se guarda: cada vez se genera uno nuevo.
	static async credencial(alumno) {
		if (!qrEnabled()) throw new AppError(QR_NO_DISPONIBLE, 503);
		const { token } = createQrDinamico(alumno.id);
		// Corrección M y margen de 4 módulos (la zona blanca que pide la norma) para leerlo de una pantalla.
		// SVG y no PNG: cada celular abierto pide uno cada 30 s y el PNG costaba ~16 ms de CPU contra ~0.5 ms
		// (prueba de capacidad del 2026-12-23); además se ve nítido a cualquier tamaño.
		const svg = await QRCode.toString(token, { type: 'svg', errorCorrectionLevel: 'M', margin: 4, width: 480 });
		const qrDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
		return {
			alumno: { nombre: alumno.nombre, grupo: alumno.grupo ?? null, numero: alumno.numero, foto_url: alumno.foto_url ?? null },
			escuela: await EscuelaService.publicos(),
			qr: { qrDataUrl, vigencia_s: VIGENCIA_S },
		};
	}

	// Calificaciones de un semestre: por defecto el actual; se puede elegir uno anterior en el que tenga
	// calificaciones (sp_semestres_alumno; nunca los próximos). Solo los parciales CERRADOS: los abiertos salen
	// como "en captura" (null) y no cuentan para el estado ni el promedio. El alumno sale del token.
	static async calificaciones(alumno, { id_semestre } = {}) {
		const [lista] = await db.query('CALL sp_semestres_alumno(?)', [alumno.id]);
		const semestres = semestresConPeriodos(lista);
		if (!semestres.length) return { semestres: [], semestre: null, grupo: alumno.grupo ?? null, parciales: [], materias: [], resumen: resumenDe([]) };
		const semestre = id_semestre ? semestres.find(item => item.id === Number(id_semestre)) : semestrePorDefecto(semestres);
		if (!semestre) throw new AppError('Semestre no encontrado', 404);
		const parciales = parcialesDe(semestre);
		const [result] = await db.query('CALL sp_boleta_calificaciones(?, ?)', [alumno.id, semestre.id]);
		const materias = result[2].map(row => {
			const visibles = [row.p1, row.p2, row.p3].map((value, i) => (parciales[i].cerrado ? toNumber(value) : null));
			return { id: row.id, nombre: row.nombre, ...estadoMateria(visibles) };
		});
		return {
			semestres: semestres.map(({ id, nombre, estado }) => ({ id, nombre, estado })),
			semestre: { id: semestre.id, nombre: semestre.nombre, estado: semestre.estado },
			// Grupo en el que estuvo en ESE semestre (inscripciones): el de su boleta, no necesariamente el de hoy.
			grupo: result[0][0]?.grado ?? null,
			parciales,
			materias,
			resumen: resumenDe(materias),
		};
	}

	// Asistencia de un mes ('YYYY-MM'; por defecto el actual). Días de clase desde que se inscribió hasta
	// hoy (o su baja); los días sin clases no cuentan como falta, y hoy solo cuenta pasada la tolerancia
	// (mismo criterio que sp_reporte_asistencia).
	static async asistencia(alumno, { mes } = {}) {
		const [[{ actual }]] = await db.query("SELECT DATE_FORMAT(CURDATE(), '%Y-%m') AS actual");
		const elegido = mes || actual;
		const desde = `${elegido}-01`;
		const [dias] = await db.query(
			`WITH RECURSIVE dias AS (
			   SELECT CAST(? AS DATE) AS fecha
			   UNION ALL SELECT fecha + INTERVAL 1 DAY FROM dias WHERE fecha < LEAST(LAST_DAY(CAST(? AS DATE)), CURDATE())
			 )
			 SELECT DATE_FORMAT(d.fecha, '%Y-%m-%d') AS fecha, fn_motivo_sin_clases(d.fecha) AS motivo,
			        d.fecha < CURDATE() OR NOW() >= TIMESTAMP(d.fecha, fn_hora_entrada(d.fecha))
			          + INTERVAL (SELECT tolerancia_minutos FROM configuracion WHERE id = 1) MINUTE AS cuenta_falta
			 FROM dias d JOIN alumnos a ON a.id = ?
			 WHERE d.fecha <= CURDATE() AND d.fecha >= DATE(a.creado_en) AND (a.baja_en IS NULL OR d.fecha <= DATE(a.baja_en))
			 ORDER BY d.fecha DESC`,
			[desde, desde, alumno.id],
		);
		const [registros] = await db.query(
			`SELECT tipo, estado, DATE_FORMAT(fecha_hora, '%Y-%m-%d') AS fecha, DATE_FORMAT(fecha_hora, '%H:%i') AS hora
			 FROM asistencias WHERE id_alumno = ? AND fecha_hora >= ? AND fecha_hora < LAST_DAY(?) + INTERVAL 1 DAY`,
			[alumno.id, desde, desde],
		);
		const de = (fecha, tipo) => {
			const registro = registros.find(r => r.fecha === fecha && r.tipo === tipo);
			return registro ? { hora: registro.hora, estado: registro.estado } : null;
		};
		// Los días que nunca tienen clases (sin horario, p. ej. sábado y domingo) no se listan: solo ensucian la
		// lista. Sí se listan los días especiales sin clases (Nochebuena, Consejo Técnico) y cualquier día con registro.
		const visibles = dias.filter(dia => dia.motivo !== SIN_HORARIO || registros.some(r => r.fecha === dia.fecha));
		const lista = visibles.map(dia => {
			const entrada = de(dia.fecha, 'entrada');
			const salida = de(dia.fecha, 'salida');
			const sinClases = !entrada && dia.motivo ? dia.motivo : null;
			return { fecha: dia.fecha, sin_clases: sinClases, entrada, salida, falta: !entrada && !dia.motivo && Boolean(Number(dia.cuenta_falta)) };
		});
		const entradas = lista.filter(dia => dia.entrada);
		return {
			mes: elegido,
			mes_actual: actual,
			resumen: {
				asistidos: entradas.length,
				retardos: entradas.filter(dia => dia.entrada.estado === 'retardo').length,
				faltas: lista.filter(dia => dia.falta).length,
				anticipadas: lista.filter(dia => dia.salida?.estado === 'anticipada').length,
			},
			dias: lista,
		};
	}
}
