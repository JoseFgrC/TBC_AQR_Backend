// Recursos falsos para la guía: avatares genéricos (siluetas, nunca fotos de personas) y un video
// .y4m con un QR para la cámara falsa de Chromium (--use-file-for-fake-video-capture).
import fs from 'node:fs/promises';
import QRCode from 'qrcode';
import sharp from 'sharp';

const COLORES = ['#93c5fd', '#86efac', '#fcd34d', '#f9a8d4', '#c4b5fd', '#fdba74', '#67e8f9', '#a5b4fc', '#bef264', '#fda4af', '#5eead4', '#d8b4fe'];

// Silueta genérica tipo "avatar por defecto" (JPG 480x600).
export const avatar = index => {
	const fondo = COLORES[index % COLORES.length];
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600">
		<rect width="480" height="600" fill="${fondo}"/>
		<circle cx="240" cy="235" r="105" fill="#ffffff" fill-opacity="0.85"/>
		<ellipse cx="240" cy="590" rx="190" ry="175" fill="#ffffff" fill-opacity="0.85"/>
	</svg>`;
	return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
};

// Video Y4M (escala de grises en 4:2:0) de una credencial con el QR del texto dado.
export const qrVideo = async (text, file, { width = 640, height = 480, frames = 10 } = {}) => {
	const qr = await QRCode.toBuffer(text, { errorCorrectionLevel: 'Q', margin: 4, width: 300 });
	const { data, info } = await sharp({ create: { width, height, channels: 3, background: '#d6d3cc' } })
		.composite([{ input: qr, gravity: 'center' }])
		.grayscale()
		.raw()
		.toBuffer({ resolveWithObject: true });
	const y = Buffer.alloc(width * height);
	for (let i = 0; i < width * height; i++) y[i] = data[i * info.channels];
	const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
	const frame = Buffer.concat([Buffer.from('FRAME\n'), y, chroma, chroma]);
	const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`);
	await fs.writeFile(file, Buffer.concat([header, ...Array(frames).fill(frame)]));
	return file;
};
