// Restablece la contraseña de cualquier cuenta desde la terminal (por ejemplo, si la directora la olvida).
// Cierra sus sesiones abiertas y, si estaba desactivada, la vuelve a activar.
// Uso: npm run restablecer-password -- correo@escuela.com   (luego pide la contraseña nueva)
import 'dotenv/config';
import { db } from '../src/config/db.js';
import AuthService from '../src/modules/auth/auth.service.js';
import { resetPasswordSchema } from '../src/modules/auth/auth.schemas.js';
import { leerPassword } from './leer-password.js';

const USO = 'Uso: npm run restablecer-password -- correo@escuela.com';
const args = process.argv.slice(2);

try {
	if (args.length !== 1) {
		console.error(USO);
		console.error('La contraseña nueva se pide después, sin mostrarla (ya no se escribe en el comando).');
		process.exitCode = 1;
	} else {
		const [email] = args;
		const password = await leerPassword();
		const result = resetPasswordSchema({ password });
		if (!result.ok) {
			console.error(USO);
			for (const error of result.errors) console.error(` - ${error.field}: ${error.message}`);
			process.exitCode = 1;
		} else {
			const user = await AuthService.resetPasswordByEmail(email, password);
			console.log(`Contraseña restablecida para ${user.nombre} (${user.email}, ${user.rol})`);
		}
	}
} catch (error) {
	console.error('No se pudo restablecer:', error.message);
	process.exitCode = 1;
} finally {
	await db.end();
}
