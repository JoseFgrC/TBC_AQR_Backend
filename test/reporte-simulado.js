// Datos falsos para el reporte de asistencia: imita lo que devuelven sp_reporte_asistencia,
// sp_historial_asistencias y la consulta de días con clases, sin MySQL. Lo usan las pruebas y
// scripts/muestras-reporte.js. Determinista (misma semilla -> mismos datos).

const NOMBRES = ['Ana Sofía', 'Bruno', 'Carla', 'Diego', 'Elena', 'Fernando', 'Gabriela', 'Héctor', 'Isabel', 'Jorge',
	'Karla', 'Luis Ángel', 'María Guadalupe', 'Néstor', 'Olga', 'Pablo', 'Quetzalli', 'Rodrigo', 'Sofía', 'Tomás',
	'Úrsula', 'Valeria', 'Ximena', 'Yahir', 'Zoé'];
const APELLIDOS = ['López', 'Hernández', 'Méndez', 'Ramírez', 'Castillo', 'Gómez', 'Torres', 'Jiménez', 'Moreno', 'Aguilar',
	'Vázquez', 'Martínez', 'Núñez', 'Ortega', 'Peña', 'Ríos', 'Soto', 'Cruz', 'Díaz', 'Ibarra'];

const random = seed => () => {
	seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
	return seed / 2 ** 31;
};

// Días hábiles: lunes a viernes, menos el último viernes del mes (Consejo Técnico) y los festivos dados.
export const diasHabiles = (desde, hasta, { festivos = [] } = {}) => {
	const dias = [];
	for (let t = Date.parse(`${desde}T00:00:00Z`); t <= Date.parse(`${hasta}T00:00:00Z`); t += 86_400_000) {
		const date = new Date(t);
		const iso = date.toISOString().slice(0, 10);
		const weekday = date.getUTCDay();
		const ultimoViernes = weekday === 5 && new Date(t + 7 * 86_400_000).getUTCMonth() !== date.getUTCMonth();
		if (weekday >= 1 && weekday <= 5 && !ultimoViernes && !festivos.includes(iso)) dias.push(iso);
	}
	return dias;
};

const pad = value => String(value).padStart(2, '0');
const hora = (fecha, minutos) => `${fecha} ${pad(Math.floor(minutos / 60))}:${pad(minutos % 60)}:00`;

// Catálogo de grupos simulado (2026-12-22: el reporte filtra por id_grupo).
export const GRUPOS = { '1°A': 1, '2°B': 2, '3°C': 3 };

// -> { alumnos: filas del SP, registros: Map(id -> filas de sp_historial), dias }
export const simularGrupo = ({ total = 25, grado = '1°A', desde = '2026-10-01', hasta = '2026-10-31', seed = 7, festivos = [] } = {}) => {
	const rand = random(seed);
	const dias = diasHabiles(desde, hasta, { festivos });
	const registros = new Map();
	const alumnos = Array.from({ length: total }, (_, i) => {
		const id = 100 + i;
		const nombre = i === 12 && total >= 13
			? 'María Guadalupe Hernández de la Cruz Ñúñez'
			: `${NOMBRES[i % NOMBRES.length]} ${APELLIDOS[(i * 7) % APELLIDOS.length]} ${APELLIDOS[(i * 3 + 5) % APELLIDOS.length]}`;
		// Perfiles variados: casi perfecto, con retardos, faltista (< 80 %).
		const perfil = i % 9 === 4 ? { falta: 0.35, retardo: 0.15 } : i % 5 === 1 ? { falta: 0.08, retardo: 0.35 } : { falta: 0.04, retardo: 0.06 };
		const filas = [];
		let asistencias = 0;
		let retardos = 0;
		let anticipadas = 0;
		const faltas = [];
		for (const fecha of dias) {
			if (rand() < perfil.falta) { faltas.push(fecha); continue; }
			asistencias++;
			const retardo = rand() < perfil.retardo;
			if (retardo) retardos++;
			const entrada = retardo ? 13 * 60 + 16 + Math.floor(rand() * 30) : 12 * 60 + 40 + Math.floor(rand() * 34);
			filas.push({ id: filas.length + 1, alumno: nombre, grado, tipo: 'entrada', estado: retardo ? 'retardo' : 'puntual', hora_programada: '13:00', fecha_hora: hora(fecha, entrada) });
			if (rand() < 0.93) {
				const anticipada = rand() < 0.05;
				if (anticipada) anticipadas++;
				const salida = anticipada ? 16 * 60 + Math.floor(rand() * 90) : 18 * 60 + Math.floor(rand() * 12);
				filas.push({ id: filas.length + 1, alumno: nombre, grado, tipo: 'salida', estado: anticipada ? 'anticipada' : 'puntual', hora_programada: '18:00', fecha_hora: hora(fecha, salida) });
			}
		}
		registros.set(id, filas.reverse()); // el SP los da del más reciente al más antiguo
		return {
			id, nombre, id_grupo: GRUPOS[grado] ?? null, grado,
			dias_clase: dias.length,
			asistencias,
			puntuales: asistencias - retardos,
			retardos: String(retardos), // los SUM llegan como texto desde MySQL
			faltas: dias.length - asistencias,
			salidas_anticipadas: String(anticipadas),
			fechas_falta: faltas.length ? faltas.join(', ') : null,
		};
	});
	return { alumnos, registros, dias };
};

// Respuestas de db.query para buildReport, con el mismo formato que mysql2.
export const responderReporte = ({ alumnos, registros, dias }) => async (sql, params = []) => {
	if (sql.startsWith('CALL sp_reporte_asistencia')) {
		const id = params[2];
		return [[alumnos.filter(a => !id || a.id === Number(id)), {}]];
	}
	if (sql.includes('WITH RECURSIVE dias')) return [dias.filter(d => d >= params[0] && d <= params[1]).map(fecha => ({ fecha }))];
	if (sql.startsWith('CALL sp_historial_asistencias')) return [[registros.get(Number(params[0])) ?? [], {}]];
	if (sql.startsWith('SELECT nombre FROM grupos')) {
		const nombre = Object.keys(GRUPOS).find(key => GRUPOS[key] === Number(params[0]));
		return [nombre ? [{ nombre }] : []];
	}
	throw new Error(`BD simulada: consulta sin respuesta: ${sql}`);
};
