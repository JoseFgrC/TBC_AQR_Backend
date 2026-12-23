#!/usr/bin/env bash
# verificar-seguridad.sh — Pruebas de seguridad contra el servidor REAL, desde tu laptop.
#
#   Uso:  deploy/verificar-seguridad.sh <dominio>
#   Ejemplo: deploy/verificar-seguridad.sh tbc-aqr.duckdns.org
#
# Imprime OK / FALLA / AVISO por prueba y un resumen. Sale con código 1 si hubo alguna FALLA.
#   OK     el servidor se comporta como debe.
#   FALLA  problema de seguridad o de configuración: corrígelo antes de usar el sistema.
#   AVISO  no se pudo comprobar (por ejemplo, un límite de intentos respondió antes) o es un
#          pendiente conocido de AUDITORIA.md.
#
# NO crea, modifica ni borra datos. Las únicas escrituras que intenta son dos subidas de "foto"
# que no son imágenes, a un alumno que no existe (id 999999999): deben fallar.
# Todas las peticiones con cuerpo mandan {} (inválido) e ids inexistentes, así que aunque una
# autorización estuviera rota, no cambiarían nada.
#
# Pide (con read -s) las credenciales de una cuenta de ESCANER de prueba y, opcionalmente, de la
# directora (solo para la prueba de subida). No las guarda: los tokens viven en una carpeta
# temporal (700) que se borra al terminar.
#
# Ojo: la última prueba (bloqueo por intentos de login) deja bloqueado el inicio de sesión desde tu
# red unos 15 minutos. Si la ejecutas desde la red de la escuela, afecta a todo el personal.
#
# Requisitos en la laptop: bash 4+, curl, openssl; nc o timeout para la prueba de puertos.
set -Eeuo pipefail

if [[ -t 1 ]]; then V=$'\e[32m'; R=$'\e[1;31m'; A=$'\e[33m'; B=$'\e[1;34m'; N=$'\e[0m'; else V=; R=; A=; B=; N=; fi
# Si el propio script falla (no una prueba), se explica en lugar de terminar en silencio.
trap 'printf "\n%sERROR del script en la línea %s: %s%s\n  (No es un resultado de las pruebas: el script se detuvo. Repórtalo.)\n" "$R" "$LINENO" "$BASH_COMMAND" "$N" >&2' ERR
DOMINIO="${1:-}"
DOMINIO="${DOMINIO,,}"
[[ $DOMINIO =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] \
	|| { echo "Uso: $(basename "$0") <dominio>   (ejemplo: tbc-aqr.duckdns.org)" >&2; exit 2; }
for cmd in curl openssl; do command -v "$cmd" >/dev/null || { echo "Falta '$cmd' en esta máquina." >&2; exit 2; }; done

BASE="https://$DOMINIO"
TMP="$(mktemp -d)"
chmod 700 "$TMP"
trap 'rm -rf "$TMP"' EXIT
umask 077

N_OK=0; N_FALLA=0; N_AVISO=0
LISTA_FALLAS=(); LISTA_AVISOS=()
seccion() { printf '\n%s== %s ==%s\n' "$B" "$*" "$N"; }
ok()    { N_OK=$((N_OK + 1)); printf '  %sOK%s     %s\n' "$V" "$N" "$*"; }
falla() { N_FALLA=$((N_FALLA + 1)); LISTA_FALLAS+=("$*"); printf '  %sFALLA%s  %s\n' "$R" "$N" "$*"; }
aviso() { N_AVISO=$((N_AVISO + 1)); LISTA_AVISOS+=("$*"); printf '  %sAVISO%s  %s\n' "$A" "$N" "$*"; }
nota()  { printf '         %s\n' "$*"; }

# ---------------------------------------------------------------------------
# Petición HTTP. Deja el código en CODIGO, el cuerpo en $TMP/cuerpo y las cabeceras en $TMP/cabeceras.
#   pedir <MÉTODO> <URL completa> [archivo con la cabecera Authorization] [opciones extra de curl...]
pedir() {
	local metodo=$1 url=$2 auth=${3:-}
	shift 3 2>/dev/null || shift $#
	# Sin restos de la petición anterior si esta falla antes de recibir datos.
	rm -f "$TMP/cuerpo" "$TMP/cabeceras"
	local -a args=(-s --path-as-is --max-time 20 -o "$TMP/cuerpo" -D "$TMP/cabeceras" -w '%{http_code}' -X "$metodo")
	[[ -n $auth ]] && args+=(-H "@$auth")
	if [[ $# -eq 0 && $metodo != GET && $metodo != DELETE && $metodo != HEAD ]]; then
		args+=(-H 'Content-Type: application/json' --data-binary '{}')
	fi
	CODIGO="$(curl "${args[@]}" "$@" "$url" 2>/dev/null)" || CODIGO="${CODIGO:-000}"
	[[ -n $CODIGO ]] || CODIGO=000
}

# Valor de una cabecera de la última respuesta; vacío (y sin error) si no vino.
cabecera() { { grep -i "^$1:" "$TMP/cabeceras" 2>/dev/null || true; } | head -n 1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//'; }

# Peticiones a la API: el backend permite 600 por minuto por IP y 300 por minuto por cuenta. Se
# espacian y, si aun así llega un 429 de esa ventana de un minuto, se espera y se repite una vez.
pedir_api() {
	local espera
	sleep 0.6
	pedir "$@"
	if [[ $CODIGO == 429 ]]; then
		espera="$(cabecera RateLimit-Reset)"
		if [[ $espera =~ ^[0-9]+$ ]] && (( espera <= 65 )); then
			nota "(límite por minuto alcanzado: espero ${espera}s y repito)"
			sleep $((espera + 1))
			pedir "$@"
		fi
	fi
}

# Límites largos (15 min): el login cuenta solo intentos FALLIDOS por IP; contraseña y registro
# cuentan por cuenta DESPUÉS de revisar el token, así que sin token o con uno inválido siempre
# responden 401. Un 429 en una ruta con sesión válida dice "límite de esa cuenta", no prueba el rol.
es_429_largo() { [[ $CODIGO == 429 ]]; }

b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
jwt_hs256() {   # jwt_hs256 <header json> <payload json> <secreto>
	local h p s
	h="$(printf '%s' "$1" | b64url)"
	p="$(printf '%s' "$2" | b64url)"
	s="$(printf '%s' "$h.$p" | openssl dgst -sha256 -hmac "$3" -binary | b64url)"
	printf '%s.%s.%s' "$h" "$p" "$s"
}
b64url_decode() { local s="${1//-/+}"; s="${s//_//}"; while (( ${#s} % 4 )); do s+='='; done; printf '%s' "$s" | openssl base64 -d -A; }
json_str() {
	local s=$1
	s="${s//\\/\\\\}"; s="${s//\"/\\\"}"; s="${s//$'\t'/\\t}"; s="${s//$'\n'/\\n}"; s="${s//$'\r'/\\r}"
	printf '"%s"' "$s"
}
archivo_auth() {   # archivo_auth <nombre> <token> -> ruta de un archivo con la cabecera (no va en la línea de comandos)
	printf 'Authorization: Bearer %s\n' "$2" > "$TMP/auth-$1"
	printf '%s' "$TMP/auth-$1"
}

# Login sin poner la contraseña en la línea de comandos (va por stdin). Deja TOKEN y ROL.
login() {
	local email=$1 password=$2
	TOKEN=''; ROL=''
	sleep 0.6
	CODIGO="$(printf '{"email":%s,"password":%s}' "$(json_str "$email")" "$(json_str "$password")" \
		| curl -s --max-time 20 -o "$TMP/cuerpo" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary @- "$BASE/api/auth/login" 2>/dev/null)" || CODIGO=000
	if [[ $CODIGO == 200 ]]; then
		TOKEN="$(sed -n 's/.*"accessToken":"\([^"]*\)".*/\1/p' "$TMP/cuerpo")"
		ROL="$(sed -n 's/.*"rol":"\([^"]*\)".*/\1/p' "$TMP/cuerpo")"
	fi
	rm -f "$TMP/cuerpo"
}

printf '%sVerificación de seguridad de %s%s\n' "$B" "$BASE" "$N"
cat <<'TXT'
  Este script NO modifica datos. Tarda unos 4 minutos (espacia las peticiones para no chocar con
  el límite de 120 por minuto del backend). La última prueba bloquea el login desde tu red ~15 min.
TXT

# ---------------------------------------------------------------------------
seccion "Credenciales de prueba (no se guardan)"
read -rp '  Correo de una cuenta ESCANER de prueba (Enter para omitir las pruebas de rol): ' EMAIL_ESC
PASS_ESC=''
[[ -n $EMAIL_ESC ]] && { read -rsp '  Contraseña: ' PASS_ESC; printf '\n'; }
read -rp '  Correo de la DIRECTORA, solo para la prueba de subida de foto (Enter para omitir): ' EMAIL_DIR
PASS_DIR=''
[[ -n $EMAIL_DIR ]] && { read -rsp '  Contraseña: ' PASS_DIR; printf '\n'; }
read -rp '  ¿Hacer al final la prueba de bloqueo por intentos (bloquea el login ~15 min)? [S/n] ' HACER_429

# ===========================================================================
seccion "HTTPS, redirección y cabeceras"
pedir GET "$BASE/"
if [[ $CODIGO == 200 ]]; then
	ok "HTTPS con certificado válido (curl lo verifica)"
elif [[ $CODIGO == 000 ]]; then
	# Sin conexión, las demás pruebas darían resultados engañosos (p. ej. "sin X-Powered-By").
	printf '\n  %sNo hay conexión HTTPS con %s.%s\n' "$R" "$DOMINIO" "$N" >&2
	curl -sS --max-time 15 -o /dev/null "$BASE/" 2>&1 | sed 's/^/  curl: /' >&2 || true
	printf '  Revisa el DNS (DuckDNS), la Security List (443) y el certificado, y vuelve a ejecutar.\n' >&2
	exit 1
else
	falla "https://$DOMINIO/ respondió $CODIGO (se esperaba 200)"
fi

REDIR="$(curl -s -o /dev/null --max-time 15 -w '%{http_code} %{redirect_url}' "http://$DOMINIO/alumnos?x=1" || true)"
if [[ $REDIR == "301 https://$DOMINIO/alumnos?x=1" || $REDIR == "308 https://$DOMINIO/alumnos?x=1" ]]; then
	ok "http:// redirige a https:// ($REDIR)"
else
	falla "http:// no redirige a https:// (respondió: '${REDIR:-nada}')"
fi

revisar_cabeceras() {   # revisar_cabeceras <ruta> <descripción>
	local ruta=$1 desc=$2 faltan=() c servidor
	pedir GET "$BASE$ruta"
	for c in Strict-Transport-Security Content-Security-Policy X-Content-Type-Options Referrer-Policy; do
		[[ -n "$(cabecera "$c")" ]] || faltan+=("$c")
	done
	if [[ ${#faltan[@]} -eq 0 ]]; then ok "$desc: HSTS, CSP, X-Content-Type-Options y Referrer-Policy presentes"; else falla "$desc: faltan cabeceras: ${faltan[*]}"; fi
	if [[ -n "$(cabecera X-Powered-By)" ]]; then falla "$desc: expone X-Powered-By: $(cabecera X-Powered-By)"; else ok "$desc: sin X-Powered-By"; fi
	servidor="$(cabecera Server)"
	if [[ $servidor =~ [0-9] ]]; then falla "$desc: Server muestra versión ($servidor)"; else ok "$desc: Server sin versión (${servidor:-sin cabecera})"; fi
	[[ "$(cabecera X-Content-Type-Options)" == nosniff ]] || falla "$desc: X-Content-Type-Options no es 'nosniff'"
}
revisar_cabeceras / "Página principal"
revisar_cabeceras /api/health "API (/api/health)"
revisar_cabeceras /.env "Respuesta 404 (/.env)"
CSP="$(pedir GET "$BASE/"; cabecera Content-Security-Policy)"
[[ $CSP == *"frame-ancestors 'none'"* && $CSP != *"'unsafe-eval'"* ]] && ok "CSP sin 'unsafe-eval' y con frame-ancestors 'none'" \
	|| falla "CSP débil o incompleta: $CSP"
PP="$(pedir GET "$BASE/"; cabecera Permissions-Policy)"
[[ $PP == *'camera=(self)'* ]] && ok "Permissions-Policy: camera=(self)" || aviso "Permissions-Policy sin camera=(self): '$PP'"

# ===========================================================================
seccion "Archivos y rutas que NO deben ser accesibles (esperado 403/404, nunca 200)"
SECRETOS_RE='JWT_SECRET|DB_PASSWORD|TELEGRAM_BOT_TOKEN|\[core\]|repositoryformatversion|^ref: refs/|"dependencies"|CREATE TABLE|module\.exports|import express'
bloqueada() {   # bloqueada <ruta> [MÉTODO]
	local ruta=$1 metodo=${2:-GET}
	pedir "$metodo" "$BASE$ruta"
	if grep -qE "$SECRETOS_RE" "$TMP/cuerpo" 2>/dev/null; then
		falla "$metodo $ruta -> $CODIGO y la respuesta contiene datos internos (¡CRÍTICO!)"
	elif [[ $CODIGO == 400 || $CODIGO == 403 || $CODIGO == 404 ]]; then
		ok "$metodo $ruta -> $CODIGO"
	elif [[ $CODIGO == 000 ]]; then
		aviso "$metodo $ruta -> sin respuesta (conexión cerrada)"
	else
		falla "$metodo $ruta -> $CODIGO (debería ser 403/404)"
	fi
}
for ruta in /.env /.env.example /.git/config /.git/HEAD /.gitignore /package.json /package-lock.json \
	/ecosystem.config.cjs /server.js /src/app.js /src/config/env.js /database/schema.sql /AUDITORIA.md \
	/deploy/ /deploy/lib.sh /deploy/README.md /node_modules/ /node_modules/express/package.json \
	/test/ /scripts/crear-admin.js /vite.config.js /dist/index.html /index.php /x.sql /x.log /backup.tar.gz; do
	bloqueada "$ruta"
done

ASSET_JS="$(pedir GET "$BASE/"; grep -oE '/assets/[A-Za-z0-9._-]+\.js' "$TMP/cuerpo" | head -n 1 || true)"
if [[ -n $ASSET_JS ]]; then
	bloqueada "$ASSET_JS.map"
	pedir GET "$BASE$ASSET_JS"
	[[ $CODIGO == 200 ]] && ok "GET $ASSET_JS -> 200 (los JS de la app sí se sirven)" || falla "GET $ASSET_JS -> $CODIGO (la app no cargaría)"
else
	aviso "No encontré /assets/*.js en index.html para probar el .map real"
fi
bloqueada /assets/index.js.map
bloqueada /assets/nada.php

seccion "Fotos (/uploads/): solo GET/HEAD de .jpg/.jpeg/.png, sin listado ni path traversal"
for ruta in /uploads /uploads/ /uploads/alumnos/ /uploads/../.env /uploads/%2e%2e/.env /uploads/%2e%2e/%2e%2e/.env \
	/uploads/alumnos/../../.env /uploads/alumnos/%2e%2e/%2e%2e/.env /api/../.env /api/%2e%2e/.env /.well-known/../.env \
	/uploads/alumnos/prueba.txt /uploads/alumnos/prueba.html /uploads/alumnos/prueba.svg /uploads/alumnos/prueba.js \
	/uploads/alumnos/prueba.php /uploads/otra-carpeta/x.jpg /uploads/alumnos/sub/x.jpg; do
	bloqueada "$ruta"
done
bloqueada /uploads/alumnos/x.jpg POST
bloqueada /uploads/alumnos/x.jpg PUT
bloqueada /uploads/alumnos/x.jpg DELETE
pedir GET "$BASE/uploads/alumnos/no-existe-999.jpg"
[[ $CODIGO == 404 ]] && ok "GET de una foto inexistente -> 404" || aviso "GET de una foto inexistente -> $CODIGO"

# ===========================================================================
seccion "Rutas inventadas: la app (index.html), nunca datos"
for ruta in /admin /panel /directora /alumnos/12 /api-docs /login; do
	pedir GET "$BASE$ruta"
	TIPO="$(cabecera Content-Type)"
	if [[ $CODIGO == 200 && $TIPO == text/html* ]] && grep -q '<div id="root">' "$TMP/cuerpo" && ! grep -qE '"success"|"data"' "$TMP/cuerpo"; then
		ok "GET $ruta -> index.html de la app, sin datos"
	else
		falla "GET $ruta -> $CODIGO ($TIPO): no es el index.html esperado o trae datos"
	fi
done
nota "Revisado en el código del frontend (no se puede probar con curl, es JavaScript en el navegador):"
nota " - src/App.jsx: sin token en localStorage siempre muestra <Login> (homeScreen -> 'login'),"
nota "   sin importar el #hash. El hash solo se lee para #/recuperar."
nota " - Con sesión de escaner, homeScreen devuelve 'scanner' y App muestra <Scanner>: el panel"
nota "   (src/panel/) ni se monta, así que #/alumnos/12 no muestra nada del panel."
nota " - Cubierto por src/lib/entry.test.js. Si alguien edita su rol en localStorage solo ve el"
nota "   panel vacío: los datos los niega el backend (403), como prueban las secciones de abajo."

# ===========================================================================
TOKEN_ESC=''
if [[ -n $EMAIL_ESC ]]; then
	seccion "Inicio de sesión de prueba"
	login "$EMAIL_ESC" "$PASS_ESC"
	unset PASS_ESC
	if [[ -n $TOKEN && $ROL == escaner ]]; then
		TOKEN_ESC="$TOKEN"; ok "Sesión de escaner iniciada"
	elif [[ -n $TOKEN ]]; then
		falla "La cuenta $EMAIL_ESC es '$ROL', no 'escaner': usa una cuenta de personal de entrada"
	else
		aviso "No se pudo iniciar sesión como escaner (HTTP $CODIGO): se omiten las pruebas de rol"
	fi
fi
TOKEN_DIR=''
if [[ -n $EMAIL_DIR ]]; then
	login "$EMAIL_DIR" "$PASS_DIR"
	unset PASS_DIR
	if [[ -n $TOKEN && $ROL == directora ]]; then TOKEN_DIR="$TOKEN"; ok "Sesión de directora iniciada (solo para la prueba de subida)"
	else aviso "No se pudo iniciar sesión como directora (HTTP $CODIGO, rol '$ROL'): se omite la prueba de subida"; fi
fi

# Endpoints del frontend (src/api/endpoints.js) + /auth/me y /padres/alumno/:id del backend.
# Ids inexistentes (999999999) y fecha 1900-01-01: aunque algo fallara, no tocan datos reales.
X=999999999
SESION=( "GET /api/auth/me" "PATCH /api/auth/password" "POST /api/asistencias/escanear" "GET /api/horarios/dia" )
DIRECTORA=(
	"POST /api/auth/registro" "GET /api/auth/usuarios" "PATCH /api/auth/usuarios/$X/estado" "PATCH /api/auth/usuarios/$X/password"
	"GET /api/auth/telegram" "POST /api/auth/telegram/enlace" "DELETE /api/auth/telegram"
	"GET /api/padres" "GET /api/padres/$X" "POST /api/padres" "PATCH /api/padres/$X/notificaciones"
	"POST /api/padres/$X/telegram/enlace" "PATCH /api/padres/$X/telegram" "DELETE /api/padres/$X/telegram" "GET /api/padres/alumno/$X"
	"GET /api/alumnos" "GET /api/alumnos/$X" "POST /api/alumnos" "PUT /api/alumnos/$X" "POST /api/alumnos/$X/foto"
	"POST /api/alumnos/$X/tutores" "DELETE /api/alumnos/$X/tutores/$X"
	"GET /api/credenciales/$X" "GET /api/credenciales/$X/pdf" "GET /api/credenciales/lote/pdf"
	"POST /api/credenciales/$X/regenerar" "GET /api/credenciales/$X/historial"
	"GET /api/asistencias/historial" "GET /api/asistencias/reporte"
	"GET /api/horarios" "PUT /api/horarios/semana" "PATCH /api/horarios/configuracion" "GET /api/horarios/dias-especiales"
	"PUT /api/horarios/dias-especiales/1900-01-01" "DELETE /api/horarios/dias-especiales/1900-01-01"
)
for f in "$(dirname "$0")/../../TBC_AQR_Frontend/src/api/endpoints.js" "${FRONTEND_DIR:-/nonexistent}/src/api/endpoints.js"; do
	if [[ -f $f ]]; then
		LLAMADAS="$(grep -c 'request(' "$f" || true)"
		# 40 llamadas en endpoints.js = 37 con sesión (aquí) + login + 2 de recuperación (públicas).
		[[ $LLAMADAS == 40 ]] || aviso "endpoints.js tiene $LLAMADAS llamadas (se esperaban 40): actualiza la lista de este script"
		break
	fi
done

# ===========================================================================
if [[ -n $TOKEN_ESC ]]; then
	seccion "Rol escaner: solo puede lo suyo"
	AUTH_ESC="$(archivo_auth escaner "$TOKEN_ESC")"
	pedir_api GET "$BASE/api/auth/me" "$AUTH_ESC"
	[[ $CODIGO == 200 ]] && grep -q '"rol":"escaner"' "$TMP/cuerpo" && ok "GET /api/auth/me -> 200 (rol escaner)" || falla "GET /api/auth/me -> $CODIGO"
	pedir_api GET "$BASE/api/horarios/dia" "$AUTH_ESC"
	[[ $CODIGO == 200 ]] && ok "GET /api/horarios/dia -> 200" || falla "GET /api/horarios/dia -> $CODIGO (el escáner lo necesita)"
	pedir_api POST "$BASE/api/asistencias/escanear" "$AUTH_ESC"
	[[ $CODIGO == 400 ]] && ok "POST /api/asistencias/escanear con {} -> 400 (permitido; nada registrado)" || falla "POST /api/asistencias/escanear con {} -> $CODIGO (se esperaba 400)"
	pedir_api PATCH "$BASE/api/auth/password" "$AUTH_ESC"
	if [[ $CODIGO == 400 ]]; then ok "PATCH /api/auth/password con {} -> 400 (permitido; nada cambió)"
	elif es_429_largo; then aviso "PATCH /api/auth/password -> 429 (límite de 10/15 min de esa cuenta; repite más tarde)"
	else falla "PATCH /api/auth/password con {} -> $CODIGO (se esperaba 400)"; fi

	for e in "${DIRECTORA[@]}"; do
		pedir_api "${e%% *}" "$BASE${e#* }" "$AUTH_ESC"
		if [[ $CODIGO == 403 ]]; then ok "$e -> 403"
		elif es_429_largo; then aviso "$e -> 429 (límite de intentos; no comprueba el rol)"
		else falla "$e -> $CODIGO (un escaner NO debe poder usarlo; se esperaba 403)"; fi
	done

	# Firma real del servidor, pero con el payload cambiado a "directora": la firma ya no coincide.
	IFS=. read -r H P S <<<"$TOKEN_ESC"
	PAYLOAD="$(b64url_decode "$P" 2>/dev/null || true)"
	if [[ -n $PAYLOAD ]]; then
		ALTERADO="$H.$(printf '%s' "${PAYLOAD//\"escaner\"/\"directora\"}" | b64url).$S"
		AUTH_ALT="$(archivo_auth alterado "$ALTERADO")"
		pedir_api GET "$BASE/api/alumnos" "$AUTH_ALT"
		[[ $CODIGO == 401 ]] && ok "Token de escaner con el rol cambiado a directora -> 401" || falla "Token alterado (rol directora) -> $CODIGO (se esperaba 401)"
	fi
else
	seccion "Rol escaner"
	aviso "Pruebas de rol omitidas (no hay sesión de escaner). Cubiertas localmente por test/autorizacion.test.js."
fi

# ===========================================================================
seccion "API sin sesión o con tokens inválidos (esperado 401 en todas)"
AHORA="$(date +%s)"
HDR='{"alg":"HS256","typ":"JWT"}'
P_VALIDO="{\"id\":1,\"nombre\":\"x\",\"email\":\"x@x.x\",\"rol\":\"directora\",\"iat\":$AHORA,\"exp\":$((AHORA + 3600)),\"iss\":\"asistencia-escolar\"}"
P_VENCIDO="{\"id\":1,\"nombre\":\"x\",\"email\":\"x@x.x\",\"rol\":\"directora\",\"iat\":$((AHORA - 7200)),\"exp\":$((AHORA - 3600)),\"iss\":\"asistencia-escolar\"}"
declare -A TOKENS=(
	[clave_por_defecto]="$(jwt_hs256 "$HDR" "$P_VALIDO" 'cambia-esta-clave-en-produccion')"
	[alg_none]="$(printf '%s' '{"alg":"none","typ":"JWT"}' | b64url).$(printf '%s' "$P_VALIDO" | b64url)."
	[vencido]="$(jwt_hs256 "$HDR" "$P_VENCIDO" 'cambia-esta-clave-en-produccion')"
	[mal_formado]='esto.no.esunjwt'
)
nota "Escenarios: sin token, firmado con la clave por defecto del repo ('cambia-esta-clave-en-produccion'),"
nota "alg=none, vencido y mal formado. Sobre el vencido: sin la clave real del servidor no se puede"
nota "fabricar un token vencido con firma válida; ese caso exacto lo cubre test/autorizacion.test.js."
ORDEN=(sin_token clave_por_defecto alg_none vencido mal_formado)
# Sin sesión válida, ningún límite largo interviene (van después del token): todo debe ser 401.
for escenario in "${ORDEN[@]}"; do
	AUTH=''
	[[ $escenario != sin_token ]] && AUTH="$(archivo_auth "$escenario" "${TOKENS[$escenario]}")"
	for e in "${SESION[@]}" "${DIRECTORA[@]}"; do
		pedir_api "${e%% *}" "$BASE${e#* }" "$AUTH"
		if [[ $CODIGO == 401 ]]; then ok "[$escenario] $e -> 401"
		elif [[ $CODIGO == 429 ]]; then falla "[$escenario] $e -> 429 (sin sesión válida debería ser 401: los límites largos van después del token)"
		else falla "[$escenario] $e -> $CODIGO (se esperaba 401)"; fi
	done
done

# ===========================================================================
seccion "Subida de un archivo que no es imagen"
printf 'esto no es una imagen\n' > "$TMP/no-imagen.txt"
printf '<html><script>alert(1)</script></html>\n' > "$TMP/disfrazado.png"
if [[ -n $TOKEN_DIR ]]; then
	AUTH_DIR="$(archivo_auth directora "$TOKEN_DIR")"
	nota "Al alumno inexistente $X: aunque el servidor aceptara el archivo, no hay foto que reemplazar."
	pedir_api POST "$BASE/api/alumnos/$X/foto" "$AUTH_DIR" -F "foto=@$TMP/no-imagen.txt;type=text/plain"
	[[ $CODIGO == 400 ]] && ok "Texto declarado como text/plain -> 400 (rechazado)" || falla "Texto declarado como text/plain -> $CODIGO (se esperaba 400)"
	pedir_api POST "$BASE/api/alumnos/$X/foto" "$AUTH_DIR" -F "foto=@$TMP/disfrazado.png;type=image/png"
	case $CODIGO in
		400) ok "HTML disfrazado de image/png -> 400 (el servidor revisa el contenido)" ;;
		404) falla "HTML disfrazado de image/png pasó el filtro (404 solo porque el alumno no existe): el servidor debería revisar el contenido (M3)" ;;
		2*)  falla "HTML disfrazado de image/png -> $CODIGO (¡aceptado!)" ;;
		*)   aviso "HTML disfrazado de image/png -> $CODIGO" ;;
	esac
	unset TOKEN_DIR
elif [[ -n $TOKEN_ESC ]]; then
	pedir_api POST "$BASE/api/alumnos/$X/foto" "$AUTH_ESC" -F "foto=@$TMP/no-imagen.txt;type=text/plain"
	[[ $CODIGO == 403 ]] && ok "Subida con sesión de escaner -> 403" || falla "Subida con sesión de escaner -> $CODIGO"
	aviso "Sin sesión de directora no se comprobó el filtro de tipo de archivo"
else
	pedir_api POST "$BASE/api/alumnos/$X/foto" '' -F "foto=@$TMP/no-imagen.txt;type=text/plain"
	[[ $CODIGO == 401 ]] && ok "Subida sin sesión -> 401" || falla "Subida sin sesión -> $CODIGO"
	aviso "Sin sesión de directora no se comprobó el filtro de tipo de archivo"
fi

# ===========================================================================
seccion "Puertos internos cerrados desde fuera"
puerto_abierto() {
	if command -v nc >/dev/null; then nc -z -w 5 "$DOMINIO" "$1" >/dev/null 2>&1
	elif command -v timeout >/dev/null; then timeout 6 bash -c "exec 3<>/dev/tcp/$DOMINIO/$1" >/dev/null 2>&1
	else return 2; fi
}
# API_PORT: el puerto del backend de otra escuela (instancia.env); con varias, pásalos separados por espacio.
for puerto in 3000 ${API_PORT:-} 3306 33060; do
	if puerto_abierto "$puerto"; then falla "Puerto $puerto ABIERTO desde internet"
	elif [[ $? == 2 ]]; then aviso "Sin nc ni timeout: no se pudo probar el puerto $puerto"
	else ok "Puerto $puerto cerrado"; fi
done

# ===========================================================================
seccion "Bloqueo por intentos de login (429)"
if [[ ${HACER_429:-s} =~ ^[sS]?$ ]]; then
	VISTO=0
	for intento in $(seq 1 12); do
		login "verificacion-429@ejemplo.invalid" "contraseña-incorrecta-$intento"
		if [[ $CODIGO == 429 ]]; then VISTO=$intento; break; fi
	done
	if (( VISTO > 0 )); then ok "Login con contraseña incorrecta -> 429 en el intento $VISTO (solo cuentan los fallidos; incluye los fallidos previos de esta prueba)"
	else falla "12 logins fallidos seguidos y nunca respondió 429"; fi
	nota "Los logins FALLIDOS desde tu IP quedan bloqueados ~15 minutos (uno correcto también, mientras dure)."
	nota "Antes no se descontaban los logins correctos; ahora sí: el personal que entra bien no gasta intentos."
else
	aviso "Prueba de 429 omitida a petición"
fi
unset TOKEN_ESC TOKEN

# ===========================================================================
printf '\n%s== Resumen ==%s\n' "$B" "$N"
printf '  %sOK: %d%s   %sFALLA: %d%s   %sAVISO: %d%s\n' "$V" "$N_OK" "$N" "$R" "$N_FALLA" "$N" "$A" "$N_AVISO" "$N"
if (( N_FALLA > 0 )); then
	printf '\n  %sFallas:%s\n' "$R" "$N"
	printf '   - %s\n' "${LISTA_FALLAS[@]}"
fi
if (( N_AVISO > 0 )); then
	printf '\n  %sAvisos:%s\n' "$A" "$N"
	printf '   - %s\n' "${LISTA_AVISOS[@]}"
fi
if (( N_FALLA > 0 )); then exit 1; fi
exit 0
