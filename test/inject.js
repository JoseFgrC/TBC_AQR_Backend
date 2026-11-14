import http from 'node:http';
import { Duplex } from 'node:stream';

// Ejecuta una petición contra una app de Express sin abrir puertos, eligiendo la IP de origen
// (remoteAddress), que con un servidor real en las pruebas siempre sería 127.0.0.1.
export const inject = (app, { method = 'GET', url = '/', headers = {}, body, remoteAddress = '127.0.0.1' } = {}) =>
	new Promise((resolve, reject) => {
		const socket = new Duplex({ read() {}, write(_chunk, _encoding, callback) { callback(); } });
		Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
		const req = new http.IncomingMessage(socket);
		const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
		req.method = method;
		req.url = url;
		req.headers = Object.fromEntries(Object.entries({
			host: 'localhost',
			...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
			...headers,
		}).map(([key, value]) => [key.toLowerCase(), value]));
		if (payload) req.push(payload);
		req.push(null);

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
