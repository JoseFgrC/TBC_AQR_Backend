import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Configuración de Nginx que escribe deploy/04-frontend-nginx.sh (revisión antes de producción, 2026-12-29).
const nginx = fs.readFileSync(fileURLToPath(new URL('../deploy/04-frontend-nginx.sh', import.meta.url)), 'utf8');

test('robots.txt se sirve aunque .txt esté bloqueado (location exacta, que gana a las regex)', () => {
	assert.match(nginx, /location = \/robots\.txt \{[^}]*try_files \\\$uri =404;/);
});

test('todas las respuestas llevan X-Robots-Tag noindex (sistema interno, fuera de Google)', () => {
	assert.match(nginx, /add_header X-Robots-Tag "noindex, nofollow" always;/);
});

test('los íconos de la raíz se revalidan (al cambiar el ícono, el celular no se queda con el viejo)', () => {
	assert.match(nginx, /location ~\* \^\/\[A-Za-z0-9\._-\]\+\\\.\(png\|ico\|svg\)\$ \{[^}]*Cache-Control "no-cache"/);
});

test('cabeceras clave siguen presentes', () => {
	for (const cabecera of ['Strict-Transport-Security', 'Content-Security-Policy', 'X-Frame-Options "DENY"', "frame-ancestors 'none'"]) {
		assert.ok(nginx.includes(cabecera), cabecera);
	}
	assert.match(nginx, /autoindex off;/);
	assert.match(nginx, /client_max_body_size 6m;/);
});
