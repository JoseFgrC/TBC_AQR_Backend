import jwt from 'jsonwebtoken';

// BD simulada para pruebas de rutas: responde la consulta de authenticate (sp_obtener_admin_por_id)
// con estas cuentas y pasa cualquier otra consulta a `responder(sql, params)`. Guarda todas las
// consultas en `consultas`. Nada llega a MySQL. Usar con mock.method(db, 'query', bd.query).
export const CUENTAS = {
	directora: { id: 1, nombre: 'Directora de Prueba', email: 'directora@prueba.test', rol: 'directora', activo: 1, password_cambiado_ts: null },
	escaner: { id: 2, nombre: 'Portero de Prueba', email: 'portero@prueba.test', rol: 'escaner', activo: 1, password_cambiado_ts: null },
	escaner2: { id: 5, nombre: 'Segundo Portero', email: 'portero2@prueba.test', rol: 'escaner', activo: 1, password_cambiado_ts: null },
};

export const createBd = (responder = async sql => { throw new Error(`BD simulada: consulta sin respuesta: ${sql}`); }) => {
	const bd = {
		consultas: [],
		responder,
		query: async (sql, params = []) => {
			if (sql.startsWith('CALL sp_obtener_admin_por_id')) {
				const cuenta = Object.values(CUENTAS).find(c => c.id === Number(params[0]));
				return [[cuenta ? [{ ...cuenta }] : [], {}]];
			}
			bd.consultas.push({ sql, params });
			return bd.responder(sql, params);
		},
	};
	return bd;
};

// Token válido para una de las CUENTAS; firma con el JWT_SECRET de test/setup.js.
export const tokenDe = rol => jwt.sign({ id: CUENTAS[rol].id, rol: CUENTAS[rol].rol }, process.env.JWT_SECRET, { issuer: 'asistencia-escolar', expiresIn: '1h' });
export const auth = rol => ({ authorization: `Bearer ${tokenDe(rol)}` });

let ip = 0;
// IP única por petición (para que los límites por IP no interfieran entre pruebas).
export const nuevaIp = (prefijo = '10.200') => { ip += 1; return `${prefijo}.${(ip >> 8) & 255}.${ip & 255}`; };
