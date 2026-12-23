import readline from 'node:readline';

// Pide una contraseña sin mostrarla en pantalla (y la pide dos veces para evitar errores de dedo).
// Sin terminal (por ejemplo `echo ... | npm run ...` o desde otro script) lee la primera línea.
// Así no queda en el historial de bash ni se ve en `ps`, como pasaba al darla como argumento.
const leerOculta = pregunta => new Promise((resolve, reject) => {
	const { stdin, stdout } = process;
	let valor = '';
	const terminar = () => {
		stdin.off('data', alTeclear);
		stdin.setRawMode(false);
		stdin.pause();
		stdout.write('\n');
	};
	const alTeclear = texto => {
		for (const tecla of texto) {
			if (tecla === '\r' || tecla === '\n') { terminar(); resolve(valor); return; }
			if (tecla === '\u0003') { terminar(); reject(new Error('Cancelado')); return; } // Ctrl+C
			if (tecla === '\u007f' || tecla === '\b') valor = valor.slice(0, -1);
			else valor += tecla;
		}
	};
	stdout.write(pregunta);
	stdin.setEncoding('utf8');
	stdin.setRawMode(true);
	stdin.resume();
	stdin.on('data', alTeclear);
});

const primeraLinea = async () => {
	const lineas = readline.createInterface({ input: process.stdin });
	for await (const linea of lineas) {
		lineas.close();
		return linea;
	}
	return '';
};

export const leerPassword = async () => {
	if (!process.stdin.isTTY) return primeraLinea();
	const password = await leerOculta('Contraseña (no se muestra): ');
	if (password !== await leerOculta('Repítela: ')) throw new Error('Las contraseñas no coinciden');
	return password;
};
