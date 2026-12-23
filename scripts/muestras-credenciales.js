// Genera PDFs de credenciales de MUESTRA con datos falsos, sin MySQL, en ./muestras (está en .gitignore).
// Uso: node scripts/muestras-credenciales.js
// Llama directo a generateCredentialsPdf; las fotos son imágenes sintéticas en una carpeta temporal.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'muestras-credenciales-'));
process.env.UPLOADS_DIR = tmp;
// pdf.service carga src/config/env.js, que exige JWT_SECRET; aquí no se firma nada.
process.env.JWT_SECRET ||= 'muestras-sin-uso-0123456789-0123456789';

const { default: sharp } = await import('sharp');
// Nombre de escuela de muestra (sin MySQL): se fija en la caché de los datos de la escuela.
const { default: EscuelaService } = await import('../src/modules/escuela/escuela.service.js');
EscuelaService.usar({ nombre: 'Telebachillerato Comunitario Núm. 123 "San José"', nombre_corto: 'TBC 123 San José' });
const { generateCredentialsPdf } = await import('../src/modules/credenciales/pdf.service.js');
const { createQrToken } = await import('../src/utils/qr-token.js');

const OUT = path.resolve('muestras');
await fs.mkdir(path.join(tmp, 'alumnos'), { recursive: true });
await fs.mkdir(OUT, { recursive: true });

// Retrato sintético: fondo, "cabeza" y "hombros". Con una foto horizontal se ve si se deforma.
const fakePhoto = async (name, width, height, color) => {
	const r = Math.min(width, height);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
		<rect width="100%" height="100%" fill="${color}"/>
		<circle cx="${width / 2}" cy="${height * 0.4}" r="${r * 0.2}" fill="#f1c27d"/>
		<ellipse cx="${width / 2}" cy="${height * 0.95}" rx="${r * 0.38}" ry="${r * 0.3}" fill="#1f2937"/>
		<rect x="2" y="2" width="${width - 4}" height="${height - 4}" fill="none" stroke="#ef4444" stroke-width="4"/>
	</svg>`;
	await fs.writeFile(path.join(tmp, 'alumnos', name), await sharp(Buffer.from(svg)).jpeg().toBuffer());
	return `/uploads/alumnos/${name}`;
};

const vertical = await fakePhoto('vertical.jpg', 600, 750, '#93c5fd');
const horizontal = await fakePhoto('horizontal.jpg', 800, 450, '#86efac');

const NOMBRES = [
	'Ana Sofía López Pérez', 'Bruno Hernández Ruiz', 'Carla Méndez Ortega', 'Diego Ramírez Soto',
	'Elena Castillo Núñez', 'Fernando Gómez Díaz', 'Gabriela Torres Vega', 'Héctor Jiménez Luna',
	'Isabel Moreno Cruz', 'Jorge Aguilar Ríos', 'Karla Vázquez Peña', 'Luis Ángel Martínez Ibarra',
	'María Guadalupe Hernández de la Cruz Ñúñez',
];

export const muestras = {
	'credencial-con-foto.pdf': [{ id: 7, nombre: 'Ana Sofía López Pérez', grado: '1°A', foto_url: vertical, qr_token: createQrToken() }],
	'credencial-sin-foto.pdf': [{ id: 8, nombre: 'Bruno Hernández Ruiz', grado: '2°B', foto_url: null, qr_token: createQrToken() }],
	'credencial-nombre-largo.pdf': [{ id: 12345, nombre: 'María Guadalupe Hernández de la Cruz Ñúñez', grado: '3°C', foto_url: horizontal, qr_token: createQrToken() }],
	'credenciales-grupo-1A.pdf': NOMBRES.map((nombre, index) => ({
		id: index + 1, nombre, grado: '1°A', foto_url: index % 3 === 2 ? null : index % 2 ? horizontal : vertical, qr_token: createQrToken(),
	})),
};

const tokens = {};
for (const [archivo, alumnos] of Object.entries(muestras)) {
	await fs.writeFile(path.join(OUT, archivo), await generateCredentialsPdf(alumnos));
	tokens[archivo] = alumnos.map(alumno => alumno.qr_token);
	console.log(`muestras/${archivo} (${alumnos.length} ${alumnos.length === 1 ? 'credencial' : 'credenciales'})`);
}
// Para comprobar que el QR impreso trae el token correcto.
await fs.writeFile(path.join(OUT, 'credenciales-tokens.json'), `${JSON.stringify(tokens, null, 2)}\n`);
await fs.rm(tmp, { recursive: true, force: true });
