#!/usr/bin/env bash
# 03-backend.sh — Instala y arranca el backend con PM2.
#
#   Uso (como ubuntu, SIN sudo):  ~/TBC_AQR_Backend/deploy/03-backend.sh <dominio>
#   Ejemplo:                       ~/TBC_AQR_Backend/deploy/03-backend.sh tbc-aqr.duckdns.org
#
# Qué hace:
#   1. npm ci --omit=dev y comprueba que bcrypt y sharp cargan y funcionan en ARM.
#   2. Completa el .env con las mismas variables que .env.example: NODE_ENV, PORT, HOST=127.0.0.1,
#      API_PREFIX, TRUST_PROXY=loopback, PUBLIC_URL y ALLOWED_ORIGINS con https://<dominio>,
#      JWT_SECRET y ALUMNO_QR_SECRET (openssl rand -base64 48) y, si faltan, DB_POOL_SIZE, JWT_EXPIRES_IN y
#      TELEGRAM_POLLING; pide TELEGRAM_BOT_TOKEN (oculto y obligatorio). Las credenciales de MySQL
#      las pone 02-mysql.sh.
#   3. Crea uploads/ (solo el usuario ubuntu puede leerla y escribirla).
#   4. Arranca con PM2 (ecosystem.config.cjs), lo guarda y configura el arranque automático.
#   5. Comprueba http://127.0.0.1:<API_PORT>/api/health y que ese puerto solo escuche en 127.0.0.1
#      (3000 por defecto; otra escuela lo define en instancia.env).
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
validar_dominio "${1:-}"
requiere_node_22
requiere_comando pm2 openssl curl ss
[[ -f $BACKEND_DIR/ecosystem.config.cjs ]] || fallar "Falta $BACKEND_DIR/ecosystem.config.cjs (¿el repo está actualizado?)."
grep -q '/health' "$BACKEND_DIR/src/app.js" && grep -q 'apiPrefix}/health' "$BACKEND_DIR/src/app.js" \
	|| fallar "Esta versión del backend no tiene /api/health. Actualiza el repo (git pull)."

# ---------------------------------------------------------------------------
paso "1/6 Dependencias de producción (npm ci --omit=dev)"
(cd "$BACKEND_DIR" && npm ci --omit=dev --no-audit --no-fund)
info "Comprobando bcrypt (módulo nativo) en $(uname -m) ..."
(cd "$BACKEND_DIR" && node -e "
	const bcrypt = require('bcrypt');
	bcrypt.hash('prueba', 4)
		.then(hash => bcrypt.compare('prueba', hash))
		.then(ok => { if (!ok) process.exit(1); console.log('    bcrypt OK en ' + process.platform + '-' + process.arch); })
		.catch(error => { console.error(error); process.exit(1); });
") || fallar "bcrypt no funciona en esta máquina. Prueba:  cd $BACKEND_DIR && npm rebuild bcrypt --build-from-source"
info "Comprobando sharp (recodifica las fotos) en $(uname -m) ..."
(cd "$BACKEND_DIR" && node -e "
	const sharp = require('sharp');
	sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).jpeg().toBuffer()
		.then(() => console.log('    sharp ' + sharp.versions.sharp + ' OK en ' + process.platform + '-' + process.arch))
		.catch(error => { console.error(error); process.exit(1); });
") || fallar "sharp no funciona en esta máquina. Prueba:  cd $BACKEND_DIR && npm install --os=linux --cpu=arm64 sharp"
ok "Dependencias instaladas."

# ---------------------------------------------------------------------------
paso "2/6 Archivo .env ($ENV_FILE)"
env_tiene DB_PASSWORD || fallar "El .env no tiene DB_PASSWORD. Ejecuta antes deploy/02-mysql.sh."
asegurar_env

env_set NODE_ENV production
env_set PORT "$API_PORT"
env_set HOST 127.0.0.1
env_set TRUST_PROXY loopback
env_set API_PREFIX /api
env_set DB_NAME "$DB_NAME"
env_set DB_USER "$DB_APP_USER"
# Valores con default razonable: solo se escriben si faltan (respeta lo que hayas ajustado).
env_set_si_falta DB_POOL_SIZE 10
env_set_si_falta JWT_EXPIRES_IN 8h
env_set_si_falta TELEGRAM_POLLING true
# Correo para recuperar la contraseña (opcional): se crean vacías si faltan y se llenan a mano
# (deploy/README.md, "Correo"). Vacías = la opción de correo no aparece.
env_set_si_falta SMTP_HOST ''
env_set_si_falta SMTP_PORT ''
env_set_si_falta SMTP_USER ''
env_set_si_falta SMTP_PASS ''
env_set_si_falta SMTP_FROM ''
# Fotos en ./uploads del servidor (México, dentro del respaldo diario). Cloudinary queda desactivado (opcional).
env_set_si_falta FOTOS_CLOUDINARY false
# El dominio no es secreto: se actualiza en cada ejecución por si cambió.
env_set PUBLIC_URL "https://$DOMINIO"
env_set ALLOWED_ORIGINS "https://$DOMINIO"

# El backend no arranca con un JWT_SECRET de menos de 32 caracteres o que empiece con "cambia-".
SECRETO_ACTUAL="$(env_get JWT_SECRET)"
if [[ -n $SECRETO_ACTUAL && ${#SECRETO_ACTUAL} -ge 32 && ! ${SECRETO_ACTUAL,,} =~ ^cambia- ]]; then
	ok "JWT_SECRET ya existe: se conserva (cambiarlo cerraría todas las sesiones)."
else
	if [[ -n $SECRETO_ACTUAL ]]; then
		aviso "El JWT_SECRET actual no sirve (corto o de ejemplo): se genera uno nuevo."
	fi
	SECRETO="$(openssl rand -base64 48 | tr -d '\n')"
	[[ ${#SECRETO} -ge 60 ]] || fallar "openssl no generó el JWT_SECRET."
	env_set JWT_SECRET "$SECRETO"
	unset SECRETO
	ok "JWT_SECRET generado con openssl rand -base64 48."
fi
unset SECRETO_ACTUAL

# Firma del QR del celular del alumno (portal). Distinto de JWT_SECRET; cambiarlo solo invalida los QR
# que están en pantalla (duran 30 s), no las sesiones.
QR_ACTUAL="$(env_get ALUMNO_QR_SECRET)"
if [[ ${#QR_ACTUAL} -ge 32 ]]; then
	ok "ALUMNO_QR_SECRET ya existe: se conserva."
else
	SECRETO="$(openssl rand -base64 48 | tr -d '\n')"
	[[ ${#SECRETO} -ge 60 ]] || fallar "openssl no generó el ALUMNO_QR_SECRET."
	env_set ALUMNO_QR_SECRET "$SECRETO"
	unset SECRETO
	ok "ALUMNO_QR_SECRET generado con openssl rand -base64 48."
fi
unset QR_ACTUAL

if env_tiene TELEGRAM_BOT_TOKEN; then
	ok "TELEGRAM_BOT_TOKEN ya existe: se conserva."
else
	info "Token del bot de Telegram de PRODUCCIÓN (de @BotFather). No se mostrará al escribirlo."
	info "Es obligatorio: en producción el backend no arranca sin él (sin avisos a padres)."
	read -rsp '    TELEGRAM_BOT_TOKEN: ' TOKEN_BOT
	printf '\n'
	[[ -n $TOKEN_BOT ]] || fallar "Falta el token. Crea el bot de producción en @BotFather (/newbot) y vuelve a ejecutar este script."
	[[ $TOKEN_BOT =~ ^[0-9]{6,12}:[A-Za-z0-9_-]{30,}$ ]] || fallar "Ese token no tiene el formato de @BotFather (123456789:AA...)."
	# El token va por stdin a curl (--config -), no en sus argumentos: no aparece en `ps`.
	if RESPUESTA="$(printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$TOKEN_BOT" | curl -sS --max-time 15 --config -)" \
		&& grep -q '"ok":true' <<<"$RESPUESTA"; then
		ok "Telegram reconoce el token: bot @$(sed -n 's/.*"username":"\([^"]*\)".*/\1/p' <<<"$RESPUESTA")"
	else
		fallar "Telegram rechazó el token (o no hay salida a internet). Revísalo en @BotFather."
	fi
	env_set TELEGRAM_BOT_TOKEN "$TOKEN_BOT"
	env_set TELEGRAM_POLLING true
	unset TOKEN_BOT RESPUESTA
fi

# El nombre de la escuela ya no va en el .env: se edita en el panel (Datos de la escuela).

chmod 600 "$ENV_FILE"
[[ "$(stat -c '%a %U' "$ENV_FILE")" == "600 $(id -un)" ]] || fallar "El .env debe ser 600 y de $(id -un)."
ok ".env completo, permisos 600. Claves: $(cut -d= -f1 "$ENV_FILE" | grep -v '^#' | grep -v '^$' | tr '\n' ' ')"

# ---------------------------------------------------------------------------
paso "3/6 Carpeta de fotos (uploads/)"
mkdir -p "$BACKEND_DIR/uploads/alumnos"
chmod 700 "$BACKEND_DIR/uploads"
chmod 700 "$BACKEND_DIR/uploads/alumnos"
ok "$BACKEND_DIR/uploads (700, de $(id -un)). Nginx no la lee directo: las fotos pasan por el backend."

# ---------------------------------------------------------------------------
paso "4/6 PM2"
(cd "$BACKEND_DIR" && PM2_APP="$PM2_APP" pm2 startOrReload ecosystem.config.cjs --update-env)
pm2 save >/dev/null
ok "PM2 corriendo '$PM2_APP' y lista guardada (pm2 save)."

UNIDAD="pm2-$(id -un)"
if systemctl is-enabled "$UNIDAD" >/dev/null 2>&1; then
	ok "Arranque automático ya configurado ($UNIDAD.service)."
else
	CMD_STARTUP=(sudo env "PATH=$PATH:/usr/bin" "$(command -v pm2)" startup systemd -u "$(id -un)" --hp "$HOME")
	info "Para que PM2 arranque solo al reiniciar la VM hay que ejecutar (con sudo):"
	printf '\n      %s\n\n' "${CMD_STARTUP[*]}"
	read -rp '    ¿Lo ejecuto ahora? [S/n] ' RESP
	if [[ ${RESP:-s} =~ ^[sS]$ ]]; then
		"${CMD_STARTUP[@]}"
		pm2 save >/dev/null
		ok "Arranque automático configurado ($UNIDAD.service)."
	else
		aviso "No configurado. Ejecuta el comando de arriba y luego 'pm2 save'."
	fi
fi

# ---------------------------------------------------------------------------
paso "5/6 Health check"
esperar_health
ESCUCHA_API="$(ss -ltnH "sport = :$API_PORT" | awk '{ print $4 }')"
if grep -vqE "^(127\\.0\\.0\\.1|\\[::1\\]):$API_PORT\$" <<<"$ESCUCHA_API"; then
	ss -ltn "sport = :$API_PORT" >&2
	fallar "El puerto $API_PORT escucha en una interfaz pública. Debe ser solo 127.0.0.1 (HOST=127.0.0.1 en el .env)."
fi
ok "El puerto $API_PORT solo escucha en 127.0.0.1."

# ---------------------------------------------------------------------------
paso "6/6 Listo"
cat <<TXT

    Crear la cuenta de la DIRECTORA (una sola vez). El script pide la contraseña dos veces
    sin mostrarla (no queda en el historial de bash):

      cd $BACKEND_DIR
      npm run crear-admin -- "Nombre de la Directora" correo@escuela.com

    Las cuentas del personal de entrada (rol escaner) se crean después desde el panel.

    Recomendado en @BotFather: /setjoingroups → Disable. El bot ya ignora /start fuera de
    los chats privados, pero así nadie puede agregarlo a un grupo.

    Siguiente paso:  ~/TBC_AQR_Backend/deploy/04-frontend-nginx.sh $DOMINIO
TXT
