// Capturas de pantalla para la guía de uso, con datos de ejemplo y SIN Telegram real.
//
// Requisitos: backend detenido (este script arranca uno propio en el puerto 3000 con un bot falso),
// Vite del frontend en https://localhost:5173 (npm run dev en TBC_AQR_Frontend) y Playwright:
//   npm i --no-save playwright && npx playwright install chromium     (o PLAYWRIGHT_PATH=<ruta a playwright/index.mjs>)
// Uso: node scripts/guia/capturas.js --bd-de-pruebas      (desde la carpeta del backend; ver README.md)
// Salida: GUIA_SALIDA (por defecto ~/Descargas/guia-capturas): PNG, telegram.json y capturas.json.
//
// ESCRIBE EN LA BD del .env: crea demo.directora@ejemplo.com, demo.escaner@ejemplo.com, 12 alumnos,
// 6 tutores, asistencias y días especiales. Se niega a correr en producción o con una BD que no sea
// local, exige --bd-de-pruebas y hace un respaldo automático antes de escribir (seguridad.js).
// Los datos reales que ya existan se ocultan en las capturas (solo en la pantalla, no en la BD).
import 'dotenv/config';
import { respaldar, verificarEntorno } from './seguridad.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
	ALUMNO_UI, borrarDemo, DIRECTORA, ESCANER, arrancarBackend, cargarAsistencias, cargarDatos, conectarBd, crearApi, nuevaPassword, pausa, prepararDirectora,
} from './entorno.js';
import { qrVideo } from './recursos.js';

verificarEntorno({ escribe: true });

const { chromium: pw } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
// Con CHROME_PATH (p. ej. /usr/bin/google-chrome) se usa ese navegador en vez del de Playwright.
const chromium = { launch: (opciones = {}) => pw.launch({ ...opciones, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) }) };
const WEB = process.env.GUIA_WEB || 'https://localhost:5173';
const OUT = process.env.GUIA_SALIDA || path.join(os.homedir(), 'Descargas', 'guia-capturas');
const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'guia-'));
const ESCRITORIO = { viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 };
const CELULAR = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const hoyLocal = () => new Date().toLocaleDateString('sv-SE');
const horaMas = minutos => new Date(Date.now() + minutos * 60_000).toTimeString().slice(0, 5);

await fs.mkdir(OUT, { recursive: true });
const manifiesto = [];
const log = texto => console.log(`· ${texto}`);

// ---------- Ocultar datos reales en las capturas ----------
let reales = [];
const ocultarReales = page => page.evaluate(textos => {
	const cubre = el => textos.some(t => el.textContent.toLowerCase().includes(t));
	let ocultos = 0;
	for (const el of document.querySelectorAll('li, tr, option, .row, .card.list > *')) {
		if (cubre(el) && !el.querySelector('li, tr') && el.style.display !== 'none') { el.style.display = 'none'; if (el.tagName === 'LI') ocultos++; }
	}
	// Los contadores ("12 alumnos") tampoco cuentan los registros ocultos.
	if (ocultos) {
		for (const el of document.querySelectorAll('p, span')) {
			const m = /^(\d+) (alumnos|tutores|cuentas)$/.exec(el.textContent.trim());
			if (m && !el.children.length) el.textContent = `${Number(m[1]) - ocultos} ${m[2]}`;
		}
	}
	// Sin el recuadro de foco que la app pone en el título al cambiar de página.
	if (document.activeElement?.tagName === 'H1') document.activeElement.blur();
}, reales);

const shot = async (page, nombre, titulo, { locator, fullPage = false, espera } = {}) => {
	if (espera) await page.locator(espera).first().waitFor({ timeout: 15000 });
	await page.waitForLoadState('networkidle').catch(() => {});
	await page.waitForFunction(() => !/Cargando…|Consultando…/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
	await page.mouse.move(2, 2).catch(() => {});
	await ocultarReales(page);
	await pausa(350);
	const archivo = path.join(OUT, `${nombre}.png`);
	if (locator) await page.locator(locator).first().screenshot({ path: archivo });
	else await page.screenshot({ path: archivo, fullPage });
	manifiesto.push({ archivo: `${nombre}.png`, titulo });
	log(`${nombre} — ${titulo}`);
};

const ir = async (page, hash) => { await page.goto(`${WEB}/${hash}`); await page.waitForLoadState('networkidle').catch(() => {}); };
const boton = (page, texto) => page.getByRole('button', { name: texto, exact: true });

const loginUi = async (page, email, password, { capturar } = {}) => {
	await page.goto(WEB);
	await page.getByLabel('Correo').fill(email);
	await page.getByLabel('Contraseña', { exact: true }).fill(password);
	if (capturar) await shot(page, capturar.nombre, capturar.titulo);
	await page.getByRole('button', { name: 'Entrar' }).click();
	await page.waitForFunction(() => !document.querySelector('.login'), null, { timeout: 15000 }).catch(() => {});
	await page.waitForLoadState('networkidle').catch(() => {});
};

// ---------- 1. Entorno ----------
// Respaldo ANTES de cualquier escritura; si falla, no se sigue.
await respaldar();
const bd = await conectarBd();
const [[{ inicioCorrida }]] = await bd.query('SELECT NOW() AS inicioCorrida');
await borrarDemo(bd);
const [realesAlumnos] = await bd.query("SELECT nombre FROM alumnos");
const [realesPadres] = await bd.query('SELECT nombre FROM padres');
const [realesAdmins] = await bd.query('SELECT nombre, email FROM admins WHERE email NOT LIKE ?', ['demo.%@ejemplo.com']);
reales = [...realesAlumnos.map(r => r.nombre), ...realesPadres.map(r => r.nombre), ...realesAdmins.flatMap(r => [r.email])].map(t => t.toLowerCase());

log('Arrancando backend de demo (bot falso)…');
const backend = await arrancarBackend();
// Si algo falla antes del finally, el backend de demo no se queda corriendo.
process.on('exit', () => backend.child.kill('SIGTERM'));
const api = crearApi();
const pass = { directora: await prepararDirectora(bd), escaner: nuevaPassword() };
await fs.writeFile(path.join(TMP, 'pass.json'), JSON.stringify(pass), { mode: 0o600 });
await api.login(DIRECTORA.email, pass.directora);

const browser = await chromium.launch();
const escritorio = await browser.newContext({ ...ESCRITORIO, ignoreHTTPSErrors: true, locale: 'es-MX' });
const page = await escritorio.newPage();

try {
	// ---------- 2. Inicio de sesión y panel ----------
	await loginUi(page, DIRECTORA.email, pass.directora, { capturar: { nombre: '01-login', titulo: 'Pantalla de inicio de sesión' } });
	await shot(page, '02-panel-inicio', 'Inicio del panel de la directora', { espera: 'text=Alumnos' });
	// En el celular el menú se abre con un botón (en computadora está siempre a la izquierda).
	{
		const ctx = await browser.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX', storageState: await escritorio.storageState() });
		const p = await ctx.newPage();
		await p.goto(WEB);
		await p.getByRole('button', { name: 'Abrir menú' }).click();
		await shot(p, '03-panel-menu', 'Menú del panel en el celular');
		await ctx.close();
	}

	// ---------- 3. Cuentas: crear el personal de entrada ----------
	await ir(page, '#/cuentas/nueva');
	await page.getByLabel('Nombre').fill(ESCANER.nombre);
	await page.getByLabel('Correo').fill(ESCANER.email);
	await page.getByLabel('Contraseña', { exact: true }).fill(pass.escaner);
	await shot(page, '40-cuentas-nueva', 'Nueva cuenta de personal de entrada');
	await boton(page, 'Crear').click();
	await shot(page, '41-cuentas-creada', 'Cuenta creada', { espera: 'text=Restablecer contraseña' });
	const escanerId = Number(new URL(page.url()).hash.split('/').pop());

	// ---------- 4. Datos de ejemplo ----------
	log('Cargando datos de ejemplo…');
	const hoy = hoyLocal();
	const { tutores, alumnos } = await cargarDatos({ api, bd, backend, hoy });
	log(`${await cargarAsistencias(bd, alumnos, escanerId, hoy)} registros de asistencia`);
	await api('PUT', '/horarios/dias-especiales/2026-11-16', { body: { tipo: 'sin_clases', descripcion: 'Día de la Revolución Mexicana' } });
	await api('PUT', '/horarios/dias-especiales/2026-11-27', { body: { tipo: 'horario_especial', hora_entrada: '12:00', hora_salida: '16:00', descripcion: 'Festival de fin de mes' } });

	await ir(page, '#/cuentas');
	await shot(page, '42-cuentas-lista', 'Cuentas: personal de entrada');
	await ir(page, `#/cuentas/${escanerId}`);
	await page.locator('.switch, [role="switch"], input[type="checkbox"]').first().click();
	await shot(page, '43-cuentas-desactivar', 'Confirmación para desactivar una cuenta', { espera: '.dialog' });
	await boton(page, 'Cancelar').click();
	await page.getByLabel('Contraseña nueva', { exact: true }).fill(pass.escaner);
	await shot(page, '44-cuentas-restablecer', 'Restablecer la contraseña del personal de entrada');
	await boton(page, 'Restablecer').click();
	await pausa(800);

	// ---------- 5. Alumnos ----------
	await ir(page, '#/alumnos');
	await shot(page, '10-alumnos-lista', 'Lista de alumnos');
	await ir(page, '#/alumnos/nuevo');
	await page.getByLabel('Nombre completo').fill(ALUMNO_UI.nombre);
	await page.getByLabel('Grupo', { exact: true }).selectOption({ label: ALUMNO_UI.grado });
	await shot(page, '11-alumnos-alta', 'Alta de un alumno');
	await boton(page, 'Guardar').click().catch(async () => page.getByRole('button', { name: /Guardar|Crear|Dar de alta/ }).first().click());
	await page.waitForURL(/#\/alumnos\/\d+/, { timeout: 15000 });
	const nuevoId = Number(new URL(page.url()).hash.split('/').pop());
	await shot(page, '12-alumnos-ficha-sin-foto', 'Ficha del alumno recién creado', { fullPage: true });
	const { avatar } = await import('./recursos.js');
	await fs.writeFile(path.join(TMP, 'foto.jpg'), await avatar(11));
	await page.locator('input[type="file"]').setInputFiles(path.join(TMP, 'foto.jpg'));
	await page.getByText('Foto actualizada').first().waitFor({ timeout: 15000 });
	await shot(page, '13-alumnos-foto', 'Foto subida', { locator: '.card' });
	// Asignar tutor
	const selectTutor = page.getByLabel('Tutor', { exact: true });
	await selectTutor.selectOption(await selectTutor.locator('option', { hasText: 'Ricardo Corona' }).first().getAttribute('value'));
	await page.getByLabel('Parentesco (opcional)').fill('Padre');
	await shot(page, '14-alumnos-asignar-tutor', 'Asignar un tutor al alumno', { fullPage: true });
	await boton(page, 'Asignar tutor').click().catch(() => page.getByRole('button', { name: /Asignar/ }).last().click());
	await pausa(1000);
	await shot(page, '15-alumnos-ficha', 'Ficha completa del alumno', { fullPage: true });

	// ---------- 6. Tutores ----------
	await ir(page, '#/tutores');
	await shot(page, '20-tutores-lista', 'Lista de tutores y su estado en Telegram');
	await ir(page, '#/tutores/nuevo');
	await page.getByLabel('Nombre completo').fill('Tutor de ejemplo');
	await page.getByLabel('Teléfono (opcional)').fill('5500000199');
	await shot(page, '21-tutores-alta', 'Alta de un tutor');
	const patricia = tutores.find(t => t.nombre.startsWith('Patricia'));
	await ir(page, `#/tutores/${patricia.id}`);
	await shot(page, '22-tutores-sin-vincular', 'Tutor sin Telegram vinculado', { fullPage: true });
	await boton(page, 'Generar enlace').click();
	await shot(page, '23-tutores-enlace-qr', 'Enlace y QR para que el tutor se vincule', { fullPage: true, espera: '.qr-card__image' });
	// El tutor abre el enlace y toca "Iniciar" (simulado con el bot falso).
	const enlace = await page.getByLabel('Enlace de vinculación').inputValue();
	await backend.orden({ start: { chatId: '990000103', codigo: new URL(enlace).searchParams.get('start') } });
	await page.reload();
	await shot(page, '24-tutores-vinculado', 'Tutor vinculado: recibe avisos', { fullPage: true });
	const martin = tutores.find(t => t.nombre.startsWith('Martín'));
	await ir(page, `#/tutores/${martin.id}`);
	await shot(page, '25-tutores-avisos-pausados', 'Tutor con avisos en pausa', { fullPage: true });

	// ---------- 7. Credenciales ----------
	await ir(page, '#/credenciales');
	await shot(page, '30-credenciales', 'Credenciales: imprimir un grupo o buscar un alumno');
	const ana = alumnos[0];
	await ir(page, `#/credenciales/${ana.id}`);
	await shot(page, '31-credencial-alumno', 'Credencial de un alumno: QR actual e historial', { fullPage: true });
	await boton(page, 'Regenerar QR').click();
	await page.locator('#confirm-input').fill('Credencial extraviada');
	await shot(page, '32-credencial-regenerar', 'Regenerar el QR con motivo', { espera: '.dialog' });
	await page.locator('.dialog').getByRole('button', { name: 'Regenerar QR' }).click();
	await page.getByText('QR nuevo listo').first().waitFor({ timeout: 15000 });
	await shot(page, '33-credencial-historial', 'Historial después de regenerar', { fullPage: true });

	// PDF reales: individual y por grupo (se convierten a PNG con pdftoppm).
	const pdfAPng = async (buffer, nombre, titulo, { x, y, w, h, dpi = 150 } = {}) => {
		const pdf = path.join(TMP, `${nombre}.pdf`);
		await fs.writeFile(pdf, buffer);
		const recorte = x === undefined ? [] : ['-x', String(x), '-y', String(y), '-W', String(w), '-H', String(h)];
		execFileSync('pdftoppm', ['-r', String(dpi), '-png', '-f', '1', '-l', '1', '-singlefile', ...recorte, pdf, path.join(OUT, nombre)]);
		manifiesto.push({ archivo: `${nombre}.png`, titulo });
		log(`${nombre} — ${titulo}`);
	};
	const individual = await api('GET', `/credenciales/${ana.id}/pdf`);
	await pdfAPng(individual.buffer, '34-credencial-pdf-recorte', 'Credencial impresa (recorte del PDF)', { x: 215, y: 267, w: 1060, h: 680, dpi: 300 });
	const id1A = (await api('GET', '/grupos')).find(grupo => grupo.nombre === '1°A').id;
	const lote = await api('GET', `/credenciales/lote/pdf?id_grupo=${id1A}`);
	await pdfAPng(lote.buffer, '35-credenciales-pdf-grupo', 'PDF por grupo: 8 credenciales por hoja con marcas de corte', { dpi: 80 });
	await fs.writeFile(path.join(OUT, 'credenciales-1A.pdf'), lote.buffer);

	// ---------- 8. Horarios ----------
	await ir(page, '#/horarios');
	await shot(page, '50-horarios', 'Horario de la semana y reglas', { fullPage: true });
	await ir(page, '#/horarios/dias');
	await shot(page, '51-horarios-dias', 'Calendario de días especiales', { fullPage: true });
	await ir(page, '#/horarios/dias/2026-11-16');
	await shot(page, '52-horarios-dia-especial', 'Editar un día especial', { fullPage: true });

	// ---------- 9. Asistencias ----------
	await ir(page, '#/asistencias/historial');
	await page.getByLabel('Grupo', { exact: true }).selectOption({ label: '1°A' });
	await boton(page, 'Consultar').click();
	await shot(page, '60-asistencias-historial', 'Historial de entradas y salidas');
	await ir(page, '#/asistencias');
	const desde = (await bd.query('SELECT DATE_FORMAT(CURDATE() - INTERVAL 14 DAY, "%Y-%m-%d") d'))[0][0].d;
	await page.getByLabel('Desde').fill(desde);
	await page.getByLabel('Grupo', { exact: true }).selectOption({ label: '1°A' });
	await boton(page, 'Consultar').click();
	await shot(page, '61-asistencias-reporte', 'Reporte de retardos y faltas con botones de descarga');
	await shot(page, '62-asistencias-botones', 'Botones para descargar el reporte', { locator: '.report-downloads' });
	const reporte = await api('GET', `/asistencias/reporte/pdf?desde=${desde}&hasta=${hoy}&id_grupo=${id1A}`);
	await pdfAPng(reporte.buffer, '63-reporte-pdf', 'Reporte de asistencia en PDF', { x: 40, y: 30, w: 855, h: 520, dpi: 110 });
	await fs.writeFile(path.join(OUT, 'reporte-1A.pdf'), reporte.buffer);
	const csv = await api('GET', `/asistencias/reporte/csv?desde=${desde}&hasta=${hoy}&id_grupo=${id1A}`);
	await fs.writeFile(path.join(OUT, 'reporte-1A.csv'), csv.buffer);

	// ---------- 10. Mi cuenta: vincular Telegram y cambiar contraseña ----------
	await ir(page, '#/cuentas');
	await shot(page, '45-mi-cuenta', 'Mi cuenta: Telegram para recuperar la contraseña', { fullPage: true });
	await page.getByRole('button', { name: 'Vincular' }).first().click();
	await page.getByLabel('Confirma tu contraseña', { exact: true }).fill(pass.directora);
	await boton(page, 'Generar enlace').click();
	await page.locator('img[src^="data:image"]').first().waitFor({ timeout: 15000 });
	await shot(page, '46-mi-cuenta-enlace', 'Enlace y QR para vincular el Telegram de la directora', { fullPage: true });
	const enlaceAdm = await page.locator('a[href*="t.me/"]').first().getAttribute('href');
	await backend.orden({ start: { chatId: '990000001', codigo: new URL(enlaceAdm).searchParams.get('start') } });
	await page.getByText('Listo, tu Telegram quedó vinculado').first().waitFor({ timeout: 20000 });
	await shot(page, '47-mi-cuenta-vinculada', 'Telegram de la directora vinculado', { fullPage: true });
	await ir(page, '#/cuentas/mi-cuenta');
	const nueva = nuevaPassword();
	await page.getByLabel('Contraseña actual', { exact: true }).fill(pass.directora);
	await page.getByLabel('Contraseña nueva', { exact: true }).fill(nueva);
	await page.getByLabel('Repite la contraseña nueva', { exact: true }).fill(nueva);
	await shot(page, '48-cambiar-password', 'Cambiar mi contraseña');
	await page.getByRole('button', { name: /Cambiar contraseña|Guardar/ }).first().click();
	await pausa(1500);
	pass.directora = nueva;
	await fs.writeFile(path.join(TMP, 'pass.json'), JSON.stringify(pass), { mode: 0o600 });

	// ---------- 11. ¿Olvidaste tu contraseña? (código por el bot falso) ----------
	const anonimo = await browser.newContext({ ...ESCRITORIO, ignoreHTTPSErrors: true, locale: 'es-MX' });
	const rec = await anonimo.newPage();
	await rec.goto(WEB);
	await rec.getByText('¿Olvidaste tu contraseña?').click();
	await rec.getByLabel('Correo').fill(DIRECTORA.email);
	await shot(rec, '70-recuperar-correo', 'Recuperar contraseña: escribir el correo');
	const antes = backend.mensajes.length;
	await rec.getByRole('button', { name: 'Enviar código' }).click();
	await rec.getByLabel('Código de 6 dígitos').waitFor({ timeout: 15000 });
	for (let i = 0; i < 30 && backend.mensajes.length === antes; i++) await pausa(200);
	const codigo = backend.mensajes.slice(antes).map(m => m.text.match(/\b(\d{6})\b/)?.[1]).find(Boolean);
	await shot(rec, '71-recuperar-codigo', 'Recuperar contraseña: escribir el código que llegó por Telegram');
	const otra = nuevaPassword();
	await rec.getByLabel('Código de 6 dígitos').fill(codigo);
	await rec.getByLabel('Contraseña nueva', { exact: true }).fill(otra);
	await rec.getByLabel('Repite la contraseña nueva', { exact: true }).fill(otra);
	await shot(rec, '72-recuperar-nueva', 'Recuperar contraseña: elegir la contraseña nueva');
	await rec.getByRole('button', { name: 'Cambiar contraseña' }).click();
	await rec.getByLabel('Contraseña', { exact: true }).waitFor({ timeout: 15000 });
	await shot(rec, '73-recuperar-listo', 'Contraseña cambiada: ya puede iniciar sesión');
	pass.directora = otra;
	await fs.writeFile(path.join(TMP, 'pass.json'), JSON.stringify(pass), { mode: 0o600 });
	await anonimo.close();
	// Cambiar la contraseña cierra las sesiones abiertas: el script vuelve a entrar.
	await api.login(DIRECTORA.email, pass.directora);
	await loginUi(page, DIRECTORA.email, pass.directora);

	// ---------- 12. Escáner (celular, cámara falsa con el QR de cada credencial) ----------
	const loginEscaner = await browser.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX' });
	const lp = await loginEscaner.newPage();
	await loginUi(lp, ESCANER.email, pass.escaner, { capturar: { nombre: '80-escaner-login', titulo: 'Inicio de sesión en el celular' } });
	const sesion = await loginEscaner.storageState();
	await lp.waitForLoadState('networkidle');

	const hayClases = (await api('GET', '/horarios/dia')).hay_clases;
	if (!hayClases) await shot(lp, '81-escaner-sin-clases', 'Día sin clases: el escáner no registra');
	await loginEscaner.close();

	// Hoy pasa a ser día con horario especial para poder escanear (si ya era día de clases, se respeta).
	const especial = async (entrada, salida) => api('PUT', `/horarios/dias-especiales/${hoy}`, { body: { tipo: 'horario_especial', hora_entrada: entrada, hora_salida: salida, descripcion: 'Día de demostración' } });

	const escanear = async (token, nombre, titulo, { antes: preparar } = {}) => {
		if (preparar) await preparar();
		const video = await qrVideo(token, path.join(TMP, `${nombre}.y4m`));
		const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
		const ctx = await b.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX', storageState: sesion, permissions: ['camera'] });
		const p = await ctx.newPage();
		await p.goto(WEB);
		await p.locator('.sheet-layer').waitFor({ timeout: 25000 });
		await pausa(700);
		await shot(p, nombre, titulo);
		await b.close();
	};

	const [, bruno, camila, , , fabian, , helena] = alumnos;
	await especial(horaMas(5), horaMas(240));
	// Pantalla del escáner esperando (cámara con una imagen sin QR).
	{
		const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
		const ctx = await b.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX', storageState: sesion, permissions: ['camera'] });
		const p = await ctx.newPage();
		await p.goto(WEB);
		await p.locator('video').first().waitFor({ timeout: 15000 });
		await pausa(1500);
		await shot(p, '82-escaner-listo', 'Escáner listo: acercar la credencial');
		await b.close();
	}
	const tokenDe = async id => (await api('GET', `/credenciales/${id}`)).token;
	await escanear(await tokenDe(ana.id), '83-escaneo-entrada', 'Entrada a tiempo');
	await escanear(await tokenDe(ana.id), '84-escaneo-ya-registrada', 'Entrada ya registrada (hay que esperar para la salida)');
	await especial(horaMas(-40), horaMas(240));
	await escanear(await tokenDe(bruno.id), '85-escaneo-retardo', 'Entrada con retardo');
	// Aviso de "no llegó" a los tutores de quienes no han entrado (con el bot falso).
	// Camila y Helena entraron hace rato (para capturar sus salidas); los demás reciben el "no llegó".
	for (const [alumno, minutos] of [[camila, 60], [helena, 110]]) {
		await bd.query("INSERT INTO asistencias (id_alumno, tipo, estado, hora_programada, fecha_hora, registrado_por) VALUES (?, 'entrada', 'puntual', ?, NOW() - INTERVAL ? MINUTE, ?)", [alumno.id, `${horaMas(-40)}:00`, minutos, escanerId]);
	}
	await backend.orden({ avisosFalta: true });
	// Ese aviso recorre a todos los alumnos (con el bot falso no sale nada); se borra lo que haya
	// reservado para alumnos que no son de la demo.
	await bd.query('DELETE FROM avisos_falta WHERE fecha = CURDATE() AND creado_en >= ? AND id_alumno NOT IN (?)', [inicioCorrida, [...alumnos.map(a => a.id), nuevoId]]);
	await escanear(await tokenDe(camila.id), '86-escaneo-salida-anticipada', 'Salida antes de la hora');
	await escanear(await tokenDe(camila.id), '87-escaneo-ya-salio', 'Ya registró entrada y salida hoy');
	await especial(horaMas(-120), horaMas(-1));
	await escanear(await tokenDe(helena.id), '88-escaneo-salida', 'Salida normal');
	await escanear('QR-QUE-NO-ES-DE-LA-ESCUELA-0000000000', '89-escaneo-no-reconocido', 'QR que no es una credencial');
	// Alumno dado de baja: su credencial ya no sirve.
	await api('PUT', `/alumnos/${fabian.id}`, { body: { activo: false } });
	await escanear(await tokenDe(fabian.id), '90-escaneo-inactivo', 'Credencial de un alumno dado de baja');
	await api('PUT', `/alumnos/${fabian.id}`, { body: { activo: true } });
	// Día sin clases visto por la directora en el panel (puede habilitarlas).
	await api('PUT', `/horarios/dias-especiales/${hoy}`, { body: { tipo: 'sin_clases', descripcion: 'Suspensión de clases (demo)' } });
	{
		const ctx = await browser.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX', storageState: await escritorio.storageState() });
		const p = await ctx.newPage();
		await p.goto(`${WEB}/#/escanear`);
		await shot(p, '91-escaner-sin-clases-directora', 'Día sin clases visto por la directora', { espera: 'text=Habilitar clases hoy' });
		await ctx.close();
	}
	await api('DELETE', `/horarios/dias-especiales/${hoy}`);
	{
		const ctx = await browser.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX', storageState: sesion });
		const p = await ctx.newPage();
		await p.goto(WEB);
		await shot(p, '81-escaner-sin-clases', 'Día sin clases: el escáner no registra', { espera: 'text=Volver a revisar' });
		await ctx.close();
	}
	// Panel en el celular (instalable como app).
	{
		const ctx = await browser.newContext({ ...CELULAR, ignoreHTTPSErrors: true, locale: 'es-MX' });
		const p = await ctx.newPage();
		await p.goto(WEB);
		await shot(p, '92-celular-login', 'La app en el celular');
		await ctx.close();
	}

	// ---------- 13. Mensajes de Telegram (texto real generado por el código) ----------
	// Solo los chats inventados de la demo (990000xxx).
	await fs.writeFile(path.join(OUT, 'telegram.json'), `${JSON.stringify(backend.mensajes.filter(m => m.chatId.startsWith('990000')), null, 2)}\n`);
	log(`${backend.mensajes.length} mensajes de Telegram simulados guardados`);
} catch (error) {
	let n = 0;
	for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.screenshot({ path: path.join(OUT, `ERROR-${++n}.png`) }).catch(() => {});
	throw error;
} finally {
	manifiesto.sort((a, b) => a.archivo.localeCompare(b.archivo));
	await fs.writeFile(path.join(OUT, 'capturas.json'), `${JSON.stringify(manifiesto, null, 2)}\n`);
	await browser.close();
	await backend.detener();
	await bd.end();
	console.log(`Contraseñas de esta corrida (temporal): ${path.join(TMP, 'pass.json')}`);
}
