import mysql from 'mysql2/promise';
import { env } from './env.js';
import { logger } from '../utils/logger.js';

// Zona de cada sesión de MySQL: hora de México (CST). México no tiene horario de verano desde 2022,
// así que un desfase fijo funciona sin cargar las tablas de zonas horarias. Así NOW(), CURDATE() y
// UNIX_TIMESTAMP() no dependen de la zona con que arrancó mysqld en la VM (AUDITORIA.md, A2).
export const DB_TIME_ZONE = '-06:00';
export const SESSION_TIME_ZONE_SQL = `SET time_zone = '${DB_TIME_ZONE}'`;

// Se ejecuta en cada conexión nueva del pool, antes de cualquier consulta (mysql2 encola los comandos
// de una conexión en orden). `connection` es la conexión base de mysql2 (API de callbacks).
export const configureSession = connection => {
	connection.query(SESSION_TIME_ZONE_SQL, error => {
		if (error) logger.error('No se pudo fijar la zona horaria de la sesión de MySQL', error.code ?? error.message);
	});
};

export const db = mysql.createPool({
	...env.db,
	waitForConnections: true,
	connectionLimit: Number(process.env.DB_POOL_SIZE || 10),
	charset: 'utf8mb4',
	timezone: 'Z',
	// Devuelve DATETIME tal cual está en la BD ('2026-10-02 08:15:00') sin conversiones de zona horaria.
	dateStrings: true,
});
db.on('connection', configureSession);
