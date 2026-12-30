#!/usr/bin/env bash
# 04-frontend-nginx.sh — Compila y publica el frontend, configura Nginx y saca el certificado HTTPS.
#
#   Uso (como ubuntu, SIN sudo):  ~/TBC_AQR_Backend/deploy/04-frontend-nginx.sh <dominio> [correo-para-lets-encrypt]
#   Ejemplo:                       ~/TBC_AQR_Backend/deploy/04-frontend-nginx.sh tbc-aqr.duckdns.org yo@correo.com
#
# Qué hace:
#   1. npm ci && npm run build del frontend (VITE_API_URL vacío) y rsync --delete de dist/ a $WEB_ROOT
#      (/var/www/aqr por defecto; otra escuela: /var/www/<INSTANCIA>)
#      (sin .map, sin archivos ocultos, sin .env, nada fuera de dist/).
#   2. Escribe la configuración de Nginx (AUDITORIA.md §4.5): límite de 6 MB, gzip, cabeceras de
#      seguridad en TODAS las respuestas, caché correcta, proxy de /api/ y /uploads/ al backend, y
#      404 para todo lo que no sea de la app (archivos ocultos, .map, .sql, código fuente...).
#   3. Quita el sitio "default", valida (nginx -t), recarga y saca el certificado con
#      certbot --nginx --redirect. Después reescribe el sitio con su propia plantilla HTTPS, así
#      ejecutarlo de nuevo siempre deja exactamente la misma configuración.
#   Si nginx -t falla, se restaura la configuración anterior y no se recarga nada.
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
validar_dominio "${1:-}"
CORREO="${2:-}"
requiere_node_22
requiere_comando nginx certbot rsync curl
requiere_sudo

SITIO="/etc/nginx/sites-available/$INSTANCIA"
SNIPPETS=/etc/nginx/snippets
ACME_ROOT=/var/www/letsencrypt
CERT_DIR="/etc/letsencrypt/live/$DOMINIO"

# ---------------------------------------------------------------------------
paso "1/6 Compilando el frontend"
construir_frontend
if find "$FRONTEND_DIR/dist" -name '*.map' -print -quit | grep -q .; then
	info "El build trae archivos .map: no se publicarán."
fi

paso "2/6 Publicando en $WEB_ROOT"
publicar_frontend

# ---------------------------------------------------------------------------
paso "3/6 Escribiendo la configuración de Nginx"
RESPALDO_NGINX="$(mktemp -d)"
trap 'rm -rf "$RESPALDO_NGINX"' EXIT
for archivo in "$SITIO" "$SNIPPETS/$INSTANCIA-cabeceras.conf" "$SNIPPETS/$INSTANCIA-proxy.conf" "$SNIPPETS/$INSTANCIA-app.conf" /etc/nginx/conf.d/aqr-seguridad.conf; do
	if sudo test -f "$archivo"; then
		sudo cp -a "$archivo" "$RESPALDO_NGINX/$(basename "$archivo")"
	fi
done
DEFAULT_ESTABA=0
[[ -e /etc/nginx/sites-enabled/default ]] && DEFAULT_ESTABA=1

restaurar_nginx() {
	aviso "Restaurando la configuración anterior de Nginx ..."
	local archivo destino
	for archivo in "$SITIO" "$SNIPPETS/$INSTANCIA-cabeceras.conf" "$SNIPPETS/$INSTANCIA-proxy.conf" "$SNIPPETS/$INSTANCIA-app.conf" /etc/nginx/conf.d/aqr-seguridad.conf; do
		destino="$RESPALDO_NGINX/$(basename "$archivo")"
		if [[ -f $destino ]]; then sudo cp -a "$destino" "$archivo"; else sudo rm -f "$archivo"; fi
	done
	[[ $DEFAULT_ESTABA == 1 ]] && sudo ln -sf /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default
	[[ -e /etc/nginx/sites-enabled/$INSTANCIA && ! -f $SITIO ]] && sudo rm -f "/etc/nginx/sites-enabled/$INSTANCIA"
	sudo nginx -t >/dev/null 2>&1 && sudo systemctl reload nginx || true
}

validar_y_recargar() {
	if ! sudo nginx -t; then
		restaurar_nginx
		fallar "nginx -t encontró errores (arriba). No se aplicó ningún cambio."
	fi
	sudo systemctl reload nginx
	ok "Nginx validado (nginx -t) y recargado."
}

escribir() { sudo tee "$1" >/dev/null; }   # escribir <ruta> < contenido

sudo install -d -m 0755 "$ACME_ROOT" "$SNIPPETS"

# server_tokens off también a nivel http (páginas de error de cualquier server), salvo que
# nginx.conf ya lo defina (repetirlo en el mismo contexto haría fallar nginx -t).
if grep -Eq '^\s*server_tokens\s' /etc/nginx/nginx.conf; then
	info "nginx.conf ya define server_tokens; se deja como está (el sitio lo pone en off)."
else
	escribir /etc/nginx/conf.d/aqr-seguridad.conf <<'NGINX'
# TBC AQR: no mostrar la versión de Nginx en cabeceras ni páginas de error.
server_tokens off;
NGINX
fi

# --- Cabeceras de seguridad. Se incluyen en el server y en CADA location: en Nginx, un
#     add_header dentro de un location anula todos los heredados.
escribir "$SNIPPETS/$INSTANCIA-cabeceras.conf" <<'NGINX'
# TBC AQR — cabeceras de seguridad (generado por deploy/04-frontend-nginx.sh; no editar a mano).
add_header Strict-Transport-Security "max-age=31536000" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "no-referrer" always;
add_header X-Frame-Options "DENY" always;
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Permissions-Policy "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" always;
# Sistema interno de la escuela: que ningún buscador lo indexe (además de robots.txt y la meta noindex).
add_header X-Robots-Tag "noindex, nofollow" always;
# worker-src blob: lo necesita el lector QR (crea su worker desde un Blob).
# img-src data: para los QR que genera el backend. Si activas Cloudinary agrega https://res.cloudinary.com a img-src.
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; font-src 'self'; manifest-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests" always;
NGINX

# --- Proxy al backend (127.0.0.1:3000). Se ocultan las cabeceras de Helmet que Nginx ya pone,
#     para no enviarlas duplicadas, y X-Powered-By.
escribir "$SNIPPETS/$INSTANCIA-proxy.conf" <<'NGINX'
# TBC AQR — proxy al backend (generado por deploy/04-frontend-nginx.sh; no editar a mano).
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
# Se REEMPLAZA (no se agrega) X-Forwarded-For: el cliente no puede inyectar una IP falsa.
# El backend lo lee con TRUST_PROXY=loopback.
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_read_timeout 120s;
proxy_hide_header X-Powered-By;
proxy_hide_header Strict-Transport-Security;
proxy_hide_header X-Content-Type-Options;
proxy_hide_header Referrer-Policy;
proxy_hide_header X-Frame-Options;
proxy_hide_header Content-Security-Policy;
proxy_hide_header Cross-Origin-Opener-Policy;
NGINX

# --- La aplicación: qué se sirve, qué se reenvía y qué da 404.
escribir "$SNIPPETS/$INSTANCIA-app.conf" <<NGINX
# TBC AQR — sitio (generado por deploy/04-frontend-nginx.sh; no editar a mano).
root $WEB_ROOT;
index index.html;
autoindex off;
server_tokens off;
charset utf-8;
client_max_body_size 6m;

gzip on;
gzip_vary on;
gzip_proxied any;
gzip_comp_level 5;
gzip_min_length 1024;
gzip_types text/plain text/css application/javascript application/json application/manifest+json image/svg+xml;

include $SNIPPETS/$INSTANCIA-cabeceras.conf;

# Validación de Let's Encrypt (renovaciones).
location ^~ /.well-known/acme-challenge/ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	root $ACME_ROOT;
	default_type "text/plain";
	try_files \$uri =404;
}

# API -> backend.
location ^~ /api/ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	include $SNIPPETS/$INSTANCIA-proxy.conf;
	proxy_pass http://127.0.0.1:$API_PORT;
}

# Fotos: solo GET/HEAD de /uploads/alumnos/<nombre>.jpg|.jpeg|.png. Todo lo demás (listado,
# otras extensiones, otros métodos, otras carpetas) -> 404 sin llegar al backend.
location ^~ /uploads/ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	location ~* ^/uploads/alumnos/[A-Za-z0-9._-]+\.(jpe?g|png)$ {
		include $SNIPPETS/$INSTANCIA-cabeceras.conf;
		if (\$request_method !~ ^(GET|HEAD)$) { return 404; }
		include $SNIPPETS/$INSTANCIA-proxy.conf;
		proxy_pass http://127.0.0.1:$API_PORT;
	}
	return 404;
}

# --- Bloqueos (404). Las rutas ya normalizadas: /uploads/../.env llega aquí como /.env.
# Archivos y carpetas ocultos: /.env, /.git/config, /.htaccess...
location ~ /\. {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	return 404;
}
# Extensiones que nunca son de la app.
location ~* \.(map|sql|log|sh|bash|bak|old|orig|swp|tmp|env|ini|conf|cnf|ya?ml|toml|lock|md|txt|ts|tsx|jsx|cjs|mjs|pem|key|crt|csr|gz|tgz|zip|tar|7z|rar|db|sqlite|php|py|rb|pl|exe|dll)$ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	return 404;
}
# Archivos y carpetas del código (no existen en $WEB_ROOT, pero sin esto la SPA respondería index.html).
location ~ ^/(package(-lock)?\.json|ecosystem\.config\.cjs|server\.js|vite\.config\.js)$ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	return 404;
}
location ~ ^/(deploy|node_modules|src|database|scripts|test|tests|postman|dist|public|uploads|api)(/|$) {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	return 404;
}

# --- Archivos de la app.
# robots.txt (Disallow: /). Location exacta: gana a la regex que bloquea .txt.
location = /robots.txt {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	try_files \$uri =404;
}
# Siempre se revalidan: si se quedaran en caché, el celular no vería las actualizaciones.
location = /index.html {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	add_header Cache-Control "no-cache" always;
}
location = /sw.js {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	add_header Cache-Control "no-cache" always;
	try_files \$uri =404;
}
location = /registerSW.js {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	add_header Cache-Control "no-cache" always;
	try_files \$uri =404;
}
location = /manifest.webmanifest {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	add_header Cache-Control "no-cache" always;
	default_type application/manifest+json;
	try_files \$uri =404;
}
# Archivos con hash en el nombre: caché de un año.
location ~ ^/workbox-[A-Za-z0-9_-]+\.js$ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	add_header Cache-Control "public, max-age=31536000, immutable" always;
	try_files \$uri =404;
}
location ^~ /assets/ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	location ~* ^/assets/[A-Za-z0-9._-]+\.(js|css|png|jpe?g|svg|webp|woff2?)$ {
		include $SNIPPETS/$INSTANCIA-cabeceras.conf;
		add_header Cache-Control "public, max-age=31536000, immutable" always;
		try_files \$uri =404;
	}
	return 404;
}
# Íconos de la raíz: se revalidan (ETag), así un ícono nuevo de la app no se queda con el viejo en caché.
location ~* ^/[A-Za-z0-9._-]+\.(png|ico|svg)$ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	add_header Cache-Control "no-cache" always;
	try_files \$uri =404;
}
# Cualquier otra extensión: 404.
location ~ \.[A-Za-z0-9]+$ {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	return 404;
}
# Rutas sin extensión (/, /admin, /alumnos/12...): la app (index.html). La app navega por #hash.
location / {
	include $SNIPPETS/$INSTANCIA-cabeceras.conf;
	try_files \$uri /index.html;
}
NGINX

# Servidor "atrapa-todo": quien entre por la IP o con otro Host no recibe la app.
CATCH_ALL="$(cat <<'NGINX'
server {
	listen 80 default_server;
	listen [::]:80 default_server;
	listen 443 ssl default_server;
	listen [::]:443 ssl default_server;
	server_name _;
	server_tokens off;
	ssl_reject_handshake on;
	return 444;
}
NGINX
)"

sitio_http() {
	cat <<NGINX
# TBC AQR — generado por deploy/04-frontend-nginx.sh (fase HTTP, antes del certificado).
$CATCH_ALL

server {
	listen 80;
	listen [::]:80;
	server_name $DOMINIO;
	include $SNIPPETS/$INSTANCIA-app.conf;
}
NGINX
}

sitio_https() {
	cat <<NGINX
# TBC AQR — generado por deploy/04-frontend-nginx.sh. No lo edites a mano: vuelve a ejecutar el script.
$CATCH_ALL

# HTTP -> HTTPS (excepto la validación de Let's Encrypt).
server {
	listen 80;
	listen [::]:80;
	server_name $DOMINIO;
	server_tokens off;
	location ^~ /.well-known/acme-challenge/ {
		root $ACME_ROOT;
		default_type "text/plain";
		try_files \$uri =404;
	}
	location / {
		return 301 https://$DOMINIO\$request_uri;
	}
}

server {
	listen 443 ssl http2;
	listen [::]:443 ssl http2;
	server_name $DOMINIO;

	ssl_certificate $CERT_DIR/fullchain.pem;
	ssl_certificate_key $CERT_DIR/privkey.pem;
	include /etc/letsencrypt/options-ssl-nginx.conf;
	ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

	include $SNIPPETS/$INSTANCIA-app.conf;
}
NGINX
}

ok "Snippets escritos en $SNIPPETS ($INSTANCIA-cabeceras, $INSTANCIA-proxy, $INSTANCIA-app)."

# ---------------------------------------------------------------------------
paso "4/6 Sitio de Nginx"
if [[ -e /etc/nginx/sites-enabled/default ]]; then
	sudo rm -f /etc/nginx/sites-enabled/default
	ok "Sitio 'default' deshabilitado."
fi
sudo ln -sf "$SITIO" "/etc/nginx/sites-enabled/$INSTANCIA"

if sudo test -f "$CERT_DIR/fullchain.pem"; then
	ok "Ya existe el certificado de $DOMINIO: se escribe directamente la configuración HTTPS."
else
	info "Aún no hay certificado: primero la configuración HTTP (necesaria para validar el dominio)."
	sitio_http | escribir "$SITIO"
	validar_y_recargar

	paso "5/6 Certificado HTTPS (Let's Encrypt)"
	getent ahosts "$DOMINIO" >/dev/null \
		|| fallar "$DOMINIO no resuelve en DNS. En duckdns.org apunta el subdominio a la IP pública de la VM y espera un minuto."
	info "$DOMINIO resuelve a: $(getent ahosts "$DOMINIO" | awk '{ print $1 }' | sort -u | tr '\n' ' ')"
	if [[ -z $CORREO ]]; then
		read -rp '    Correo para avisos de Let'"'"'s Encrypt (vencimiento del certificado): ' CORREO
	fi
	[[ $CORREO =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || fallar "Correo inválido: '$CORREO'."
	EXTRA_CERTBOT=()
	[[ ${CERTBOT_STAGING:-0} == 1 ]] && EXTRA_CERTBOT+=(--staging) && aviso "CERTBOT_STAGING=1: certificado de PRUEBA (el navegador no lo aceptará)."
	if ! sudo certbot --nginx -d "$DOMINIO" --redirect --non-interactive --agree-tos --no-eff-email \
		-m "$CORREO" --keep-until-expiring "${EXTRA_CERTBOT[@]}"; then
		fallar "certbot no pudo obtener el certificado. Revisa, en este orden:
     1) En la Security List de Oracle están abiertos 80 y 443 (TCP, 0.0.0.0/0).
     2) $DOMINIO apunta a la IP pública de esta VM (duckdns.org).
     3) curl -I http://$DOMINIO  desde tu laptop responde (aunque sea 404).
   Log completo: sudo less /var/log/letsencrypt/letsencrypt.log"
	fi
	ok "Certificado obtenido."
fi

sudo test -f /etc/letsencrypt/options-ssl-nginx.conf && sudo test -f /etc/letsencrypt/ssl-dhparams.pem \
	|| fallar "Faltan /etc/letsencrypt/options-ssl-nginx.conf o ssl-dhparams.pem (los crea certbot --nginx).
   Ejecuta: sudo certbot --nginx -d $DOMINIO --redirect   y vuelve a correr este script."
# certbot --nginx editó el sitio para agregar HTTPS y la redirección; se reemplaza por la plantilla
# equivalente para que cada ejecución deje exactamente lo mismo.
sitio_https | escribir "$SITIO"
validar_y_recargar

# ---------------------------------------------------------------------------
paso "6/6 Comprobaciones desde la propia VM"
URL="https://$DOMINIO"
RESOLVE=(--resolve "$DOMINIO:443:127.0.0.1" --resolve "$DOMINIO:80:127.0.0.1")
comprobar() {   # comprobar <descripción> <código esperado> <ruta> [opciones de curl...]
	local desc=$1 esperado=$2 ruta=$3 codigo
	shift 3
	codigo="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --path-as-is "${RESOLVE[@]}" "$@" "$URL$ruta" || true)"
	if [[ $codigo == "$esperado" ]]; then ok "$desc ($codigo)"; else fallar "$desc: se esperaba $esperado y respondió $codigo"; fi
}
comprobar "La app responde por HTTPS" 200 /
comprobar "API: /api/health" 200 /api/health
comprobar "/.env bloqueado" 404 /.env
comprobar "/.git/config bloqueado" 404 /.git/config
comprobar "/uploads/ sin listado" 404 /uploads/
comprobar "/uploads/../.env bloqueado" 404 /uploads/../.env
comprobar "robots.txt (no indexar)" 200 /robots.txt
CODIGO_HTTP="$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 "${RESOLVE[@]}" "http://$DOMINIO/x")"
[[ $CODIGO_HTTP == "301 https://$DOMINIO/x" ]] && ok "http:// redirige a https:// ($CODIGO_HTTP)" \
	|| fallar "http:// no redirige a https:// (respondió: $CODIGO_HTTP)"
CABECERAS="$(curl -sI --max-time 10 "${RESOLVE[@]}" "$URL/")"
for cabecera in strict-transport-security content-security-policy x-content-type-options referrer-policy permissions-policy; do
	grep -qi "^$cabecera:" <<<"$CABECERAS" || fallar "Falta la cabecera $cabecera."
done
grep -qi '^x-powered-by:' <<<"$CABECERAS" && fallar "Aparece X-Powered-By."
grep -qiE '^server: nginx/' <<<"$CABECERAS" && fallar "Nginx muestra su versión (Server: nginx/x.y)."
ok "Cabeceras de seguridad presentes; sin X-Powered-By ni versión de Nginx."
if systemctl is-active --quiet certbot.timer || grep -q certbot <<<"$(systemctl list-timers --all 2>/dev/null || true)"; then
	ok "Renovación automática del certificado activa (certbot.timer)."
else
	aviso "No encuentro certbot.timer. Comprueba la renovación con: sudo certbot renew --dry-run"
fi

cat <<TXT

    Listo: https://$DOMINIO
    Desde tu laptop, comprueba todo con:  deploy/verificar-seguridad.sh $DOMINIO
    Siguiente paso en la VM:              ~/TBC_AQR_Backend/deploy/05-respaldo.sh --instalar-cron
TXT
