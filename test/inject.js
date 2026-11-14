import http from 'node:http';
import { Duplex } from 'node:stream';

// Ejecuta una petición contra una app de Express sin abrir puertos, eligiendo la IP de origen
// (remoteAddress), que con un servidor real en las pruebas siempre sería 127.0.0.1.
// body: objeto que se manda como JSON; rawBody: Buffer tal cual (p. ej. multipart), con sus headers.
export const inject = (app, { method = 'GET', url = '/', headers = {}, body, rawBody, remoteAddress = '127.0.0.1' } = {}) =>
	new Promise((resolve, reject) => {
		const socket = new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback(); } });
		Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
		const req = new http.IncomingMessage(socket);
		const payload = rawBody ?? (body === undefined ? null : Buffer.from(JSON.stringify(body)));
		req.method = method;
		req.url = url;
		req.headers = Object.fromEntries(Object.entries({
			host: 'localhost',
			...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
			// rawBody: el content-type lo pone quien llama (headers).
			...headers,
		}).map(([key, value]) => [key.toLowerCase(), value]));
		if (payload) req.push(payload);
		req.push(null);
		// Como el parser HTTP al recibir todo el cuerpo; sin esto multer lo trata como abortado.
		req.complete = true;

		const res = new http.ServerResponse(req);
		const chunks = [];
		res.write = chunk => { if (chunk) chunks.push(Buffer.from(chunk)); return true; };
		res.end = function end(chunk) {
			if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk));
			const text = Buffer.concat(chunks).toString('utf8');
			let json = null;
			try { json = text ? JSON.parse(text) : null; } catch { /* no es JSON */ }
			resolve({ status: this.statusCode, headers: this.getHeaders(), text, json });
			// Como un servidor real: express-rate-limit (skipSuccessfulRequests) escucha 'finish'.
			this.emit('finish');
			return this;
		};
		app(req, res, error => (error ? reject(error) : resolve({ status: 404, text: '', json: null })));
	});
