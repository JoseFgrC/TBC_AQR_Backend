// Reglas para contraseñas nuevas (2026-12-21): al menos 12 caracteres y que no sean de las más usadas.
// Sin dependencias: una lista corta de las más comunes (en inglés y español) y patrones fáciles.
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 100;

const COMUNES = new Set([
	'password', 'contrasena', 'qwerty', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', 'abc', 'abcdef', 'abcd',
	'admin', 'administrador', 'root', 'user', 'usuario', 'login', 'welcome', 'bienvenido', 'iloveyou', 'teamo',
	'monkey', 'dragon', 'letmein', 'master', 'sunshine', 'princess', 'football', 'futbol', 'baseball', 'superman',
	'batman', 'pokemon', 'starwars', 'shadow', 'michael', 'jordan', 'hola', 'holamundo', 'secreto', 'clave',
	'escuela', 'colegio', 'telebachillerato', 'bachillerato', 'directora', 'director', 'maestra', 'maestro', 'profesor',
	'alumno', 'asistencia', 'mexico', 'colima', 'guasimas', 'lasguasimas', 'tbc', 'tbcaqr', 'aqr', 'escaner',
	'america', 'chivas', 'cruzazul', 'pumas', 'tigres', 'amor', 'familia', 'dios', 'jesus', 'maria', 'mariana',
	'daniela', 'alejandro', 'carlos', 'jose', 'juan', 'luis', 'fernanda', 'gabriela', 'cambiame', 'changeme',
]);

const SECUENCIAS = ['0123456789', '1234567890', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiopasdfghjklzxcvbnm'];

// Minúsculas y sin acentos: "Contraseña" -> "contrasena".
const normalizar = texto => texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// null si sirve; si no, el motivo en español (mismo formato que los demás errores de validación).
export const problemaPassword = value => {
	if (typeof value !== 'string' || !value.trim()) return 'Campo requerido';
	if (value.length < PASSWORD_MIN) return `Mínimo ${PASSWORD_MIN} caracteres`;
	if (value.length > PASSWORD_MAX) return `Máximo ${PASSWORD_MAX} caracteres`;
	const texto = normalizar(value);
	// "Password1234!" -> "password": quitar números y símbolos de las orillas.
	const base = texto.replace(/^[\d\W_]+|[\d\W_]+$/g, '');
	const comun = 'Es una contraseña muy común; elige otra más difícil de adivinar';
	if (COMUNES.has(texto) || COMUNES.has(base)) return comun;
	if (/^(.)\1+$/.test(texto) || /^\d+$/.test(texto)) return 'Es muy fácil de adivinar; mezcla palabras, números o símbolos';
	const esSecuencia = base.length >= 4 && SECUENCIAS.some(secuencia => secuencia.includes(base));
	const empiezaConSecuencia = SECUENCIAS.some(secuencia => texto.startsWith(secuencia.slice(0, 8)));
	if (esSecuencia || empiezaConSecuencia) return comun;
	return null;
};

// Para objectSchema (validate.middlewares.js).
export const passwordField = name => (value, errors) => {
	const problema = problemaPassword(value);
	if (problema) errors.push({ field: name, message: problema });
};
