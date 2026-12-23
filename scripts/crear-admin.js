// Crea una cuenta de DIRECTORA (control total) desde la terminal. Es la única forma de crear una;
// desde el panel la directora solo crea cuentas de personal de entrada.
// Uso: npm run crear-admin -- "Nombre Completo" correo@escuela.com   (luego pide la contraseña)
import 'dotenv/config';
import { db } from '../src/config/db.js';
import AuthService from '../src/modules/auth/auth.service.js';
import { registerSchema } from '../src/modules/auth/auth.schemas.js';
import { leerPassword } from './leer-password.js';

const USO = 'Uso: npm run crear-admin -- "Nombre Completo" correo@escuela.com';
const args = process.argv.slice(2);

try {
	if (args.length !== 2) {
		console.error(USO);
		console.error('La contraseña se pide después, sin mostrarla (ya no se escribe en el comando).');
		process.exitCode = 1;
	} else {
		const [nombre, email] = args;
		const result = registerSchema({ nombre, email, password: await leerPassword() });
		if (!result.ok) {
			console.error(USO);
			for (const error of result.errors) console.error(` - ${error.field}: ${error.message}`);
			process.exitCode = 1;
		} else {
			const { id } = await AuthService.register(result.value, 'directora');
			console.log(`Directora creada con id ${id} (${email})`);
		}
	}
} catch (error) {
	console.error('No se pudo crear:', error.message);
	process.exitCode = 1;
} finally {
	await db.end();
}
