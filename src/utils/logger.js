export const logger = {
	info: (...args) => console.log('[INFO]', ...args),
	warn: (...args) => console.warn('[WARN]', ...args),
	error: (...args) => console.error('[ERROR]', ...args),
};

// Texto de un error para el log (AUDITORIA.md, B4). Los errores de mysql2 traen error.sql con los
// valores ya interpolados (p. ej. un hash bcrypt) y su mensaje puede repetir valores de la consulta
// ("Incorrect integer value: 'x'"): de esos solo se registran el código, el errno, el sqlState y
// dónde ocurrió, nunca la consulta ni el mensaje. Del resto, el stack normal.
export const describeError = error => {
	if (!(error instanceof Error)) return String(error);
	const fromDatabase = 'sql' in error || 'sqlState' in error || 'sqlMessage' in error;
	if (!fromDatabase) return error.stack ?? `${error.name}: ${error.message}`;
	const frames = String(error.stack ?? '').split('\n').filter(line => /^\s+at /.test(line)).join('\n');
	return `Error de MySQL ${error.code ?? 'desconocido'} (errno ${error.errno ?? '?'}, sqlState ${error.sqlState ?? '?'})${frames ? `\n${frames}` : ''}`;
};
