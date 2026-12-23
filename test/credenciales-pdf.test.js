import './setup.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import jsQR from 'jsqr';
import sharp from 'sharp';

// El PDF de credenciales, sin MySQL: datos falsos directo a generateCredentialsPdf.
// La lectura del QR rasteriza el PDF con pdftoppm (poppler-utils) como lo haría una impresora y
// lo decodifica con jsQR; si pdftoppm no está instalado, esas pruebas se omiten.
const pdf = await import('../src/modules/credenciales/pdf.service.js');
const { createQrToken } = await import('../src/utils/qr-token.js');
// El nombre de la escuela sale de la tabla escuela; aquí se fija sin MySQL.
const { default: EscuelaService } = await import('../src/modules/escuela/escuela.service.js');
EscuelaService.usar({ nombre: 'Telebachillerato Comunitario Núm. 123 "San José"', nombre_corto: 'TBC 123' });
const { generateCredentialsPdf, CARD_W, CARD_H, ORIGIN_X, ORIGIN_Y, COLS, ROWS, QR_SIZE, QR_QUIET } = pdf;

const hasTool = name => { try { execFileSync(name, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } };
const POPPLER = hasTool('pdftoppm') && hasTool('pdftotext');
const MM = 72 / 25.4;
const GAP = 14;

const alumno = (id, extra = {}) => ({ id, nombre: `Alumno ${id}`, grado: '1°A', foto_url: null, qr_token: createQrToken(), ...extra });
const pageCount = buffer => (buffer.toString('latin1').match(/\/Type \/Page\b/g) || []).length;

const withTmp = async fn => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'credenciales-pdf-'));
	try { return await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); }
};

// Rasteriza la página y decodifica el QR de cada ranura con alumno.
const readQrs = (buffer, count, dpi = 150) => withTmp(async dir => {
	const file = path.join(dir, 'c.pdf');
	await fs.writeFile(file, buffer);
	const tokens = [];
	const pages = Math.ceil(count / (COLS * ROWS));
	for (let page = 1; page <= pages; page++) {
		execFileSync('pdftoppm', ['-r', String(dpi), '-png', '-gray', '-f', String(page), '-l', String(page), '-singlefile', file, path.join(dir, 'p')]);
		const png = path.join(dir, 'p.png');
		const scale = dpi / 72;
		for (let slot = 0; slot < COLS * ROWS && tokens.length < count; slot++) {
			const x = ORIGIN_X + (slot % COLS) * (CARD_W + GAP);
			const y = ORIGIN_Y + Math.floor(slot / COLS) * (CARD_H + GAP);
			const region = { left: Math.round(x * scale), top: Math.round(y * scale), width: Math.round(CARD_W * scale), height: Math.round(CARD_H * scale) };
			const { data, info } = await sharp(png).extract(region).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
			tokens.push(jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data ?? null);
		}
	}
	return tokens;
});

const pdfText = buffer => withTmp(async dir => {
	const file = path.join(dir, 'c.pdf');
	await fs.writeFile(file, buffer);
	return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' });
});

describe('credenciales PDF: medidas', () => {
	test('cada credencial mide 85.6 x 54 mm (CR80) y 8 caben en carta con margen', () => {
		assert.equal(Math.round((CARD_W / MM) * 10) / 10, 85.6);
		assert.equal(Math.round((CARD_H / MM) * 10) / 10, 54);
		assert.ok(ORIGIN_X > 36 && ORIGIN_Y > 36, 'margen de al menos media pulgada para la impresora');
	});

	test('el QR mide >= 25 mm y tiene zona blanca de 4 módulos', async () => {
		const QRCode = (await import('qrcode')).default;
		const modules = QRCode.create(createQrToken(), { errorCorrectionLevel: 'Q' }).modules.size;
		assert.ok(QR_SIZE / MM >= 25, `QR de ${(QR_SIZE / MM).toFixed(1)} mm`);
		assert.ok(QR_QUIET >= 4 * (QR_SIZE / modules), `zona blanca de ${(QR_QUIET / (QR_SIZE / modules)).toFixed(1)} módulos`);
		assert.ok(QR_SIZE / modules >= 0.33 * MM * 2, 'módulo >= 0.66 mm');
	});

	test('13 alumnos -> 2 hojas (8 + 5)', async () => {
		const buffer = await generateCredentialsPdf(Array.from({ length: 13 }, (_, i) => alumno(i + 1)));
		assert.equal(pageCount(buffer), 2);
		assert.equal(pageCount(await generateCredentialsPdf(Array.from({ length: 8 }, (_, i) => alumno(i + 1)))), 1);
	});
});

describe('credenciales PDF: QR legible y texto completo', { skip: !POPPLER && 'pdftoppm/pdftotext no instalados' }, () => {
	test('el QR de una credencial se lee y trae su token', async () => {
		const datos = [alumno(7)];
		assert.deepEqual(await readQrs(await generateCredentialsPdf(datos), 1), [datos[0].qr_token]);
	});

	test('a 100 dpi (impresión de baja calidad) también se lee', async () => {
		const datos = [alumno(8)];
		assert.deepEqual(await readQrs(await generateCredentialsPdf(datos), 1, 100), [datos[0].qr_token]);
	});

	test('PDF por grupo: cada QR trae el token de su alumno, también en la segunda hoja', async () => {
		const datos = Array.from({ length: 13 }, (_, i) => alumno(i + 1));
		assert.deepEqual(await readQrs(await generateCredentialsPdf(datos), 13), datos.map(a => a.qr_token));
	});

	test('nombre de la escuela y nombre largo con acentos salen completos, sin "…"', async () => {
		const nombre = 'María Guadalupe Hernández de la Cruz Ñúñez';
		const text = (await pdfText(await generateCredentialsPdf([alumno(12345, { nombre })]))).replace(/\s+/g, ' ');
		assert.ok(text.includes('TELEBACHILLERATO COMUNITARIO NÚM. 123 "SAN JOSÉ"'), text);
		for (const palabra of nombre.split(' ')) assert.ok(text.includes(palabra), `falta "${palabra}" en: ${text}`);
		assert.ok(text.includes('1°A') || text.includes('1° A'), text);
		assert.ok(!text.includes('…'), text);
	});
});
