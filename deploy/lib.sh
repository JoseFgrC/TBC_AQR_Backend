# shellcheck shell=bash
# Funciones comunes de los scripts de despliegue (se carga con `source`, no se ejecuta sola).
# No contiene secretos: los que hacen falta se generan con openssl o se piden con read -s
# y se guardan únicamente en el .env del backend (chmod 600).

set -Eeuo pipefail

# ---------- Rutas ----------
DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(dirname "$DEPLOY_DIR")"
FRONTEND_DIR="${FRONTEND_DIR:-$(dirname "$BACKEND_DIR")/TBC_AQR_Frontend}"
ENV_FILE="$BACKEND_DIR/.env"
ZONA_HORARIA="America/Mexico_City"

# ---------- Instancia (una escuela = una instancia) ----------
# La primera escuela usa los valores por defecto (los de siempre). Otra escuela en el mismo servidor
# vive en su propia copia del código (otra carpeta) y define sus valores en <esa copia>/instancia.env
# (plantilla: deploy/instancia.env.example; ver deploy/README.md, "Instalar otra escuela").
if [[ -f $BACKEND_DIR/instancia.env ]]; then
	# shellcheck source=/dev/null
	source "$BACKEND_DIR/instancia.env"
fi
INSTANCIA="${INSTANCIA:-aqr}"
DB_NAME="${DB_NAME:-TBC_AQR}"
DB_APP_USER="${DB_APP_USER:-aqr_app}"
DB_RESPALDO_USER="${DB_RESPALDO_USER:-aqr_respaldo}"
API_PORT="${API_PORT:-3000}"
PM2_APP="${PM2_APP:-aqr-api}"
WEB_ROOT="${WEB_ROOT:-/var/www/$INSTANCIA}"
if [[ $INSTANCIA == aqr ]]; then RESPALDOS_DIR="${RESPALDOS_DIR:-$HOME/respaldos}"; else RESPALDOS_DIR="${RESPALDOS_DIR:-$HOME/respaldos-$INSTANCIA}"; fi
export DEPLOY_DIR BACKEND_DIR FRONTEND_DIR ENV_FILE WEB_ROOT RESPALDOS_DIR INSTANCIA DB_NAME DB_APP_USER DB_RESPALDO_USER API_PORT PM2_APP

# ---------- Mensajes ----------
if [[ -t 1 ]]; then
	C_PASO=$'\e[1;34m'; C_OK=$'\e[32m'; C_AVISO=$'\e[33m'; C_ERROR=$'\e[1;31m'; C_FIN=$'\e[0m'
else
	C_PASO=''; C_OK=''; C_AVISO=''; C_ERROR=''; C_FIN=''
fi
paso()  { printf '\n%s==> %s%s\n' "$C_PASO" "$*" "$C_FIN"; }
info()  { printf '    %s\n' "$*"; }
ok()    { printf '    %s✔ %s%s\n' "$C_OK" "$*" "$C_FIN"; }
aviso() { printf '    %s⚠ %s%s\n' "$C_AVISO" "$*" "$C_FIN" >&2; }
fallar() {
	printf '\n%s✘ ERROR: %s%s\n' "$C_ERROR" "$*" "$C_FIN" >&2
	printf '   El script se detuvo. Corrige lo indicado y vuelve a ejecutarlo (es seguro repetirlo).\n' >&2
	exit 1
}

# Valores de la instancia: solo caracteres seguros (se usan en SQL, nombres de archivo y Nginx).
[[ $INSTANCIA =~ ^[a-z][a-z0-9-]{1,20}$ ]] || fallar "INSTANCIA inválida ($INSTANCIA): minúsculas, números y guiones, 2 a 21 caracteres."
[[ $DB_NAME =~ ^[A-Za-z][A-Za-z0-9_]{1,40}$ ]] || fallar "DB_NAME inválido ($DB_NAME)."
[[ $DB_APP_USER =~ ^[a-z][a-z0-9_]{1,30}$ && $DB_RESPALDO_USER =~ ^[a-z][a-z0-9_]{1,30}$ ]] || fallar "Usuarios de MySQL inválidos ($DB_APP_USER, $DB_RESPALDO_USER)."
[[ $API_PORT =~ ^[0-9]{4,5}$ ]] && (( API_PORT >= 1024 && API_PORT <= 65535 )) || fallar "API_PORT inválido ($API_PORT): 1024 a 65535."
[[ $PM2_APP =~ ^[a-z][a-z0-9-]{1,30}$ ]] || fallar "PM2_APP inválido ($PM2_APP)."

# Cualquier comando que falle sin un `fallar` explícito también se explica (sin mostrar valores:
# BASH_COMMAND es el texto del comando, no sus variables ya expandidas).
_al_fallar() {
	local codigo=$? linea=$1 comando=$2
	printf '\n%s✘ ERROR en %s, línea %s (código %s):%s\n    %s\n' "$C_ERROR" "$(basename "$0")" "$linea" "$codigo" "$C_FIN" "$comando" >&2
	printf '   El script se detuvo. Revisa el mensaje de arriba y vuelve a ejecutarlo (es seguro repetirlo).\n' >&2
}
trap '_al_fallar "$LINENO" "$BASH_COMMAND"' ERR

# ---------- Comprobaciones ----------
requiere_no_root() {
	[[ $EUID -ne 0 ]] || fallar "Ejecuta este script como el usuario normal (ubuntu), SIN sudo. Pedirá sudo cuando lo necesite."
}

requiere_sudo() {
	info "Se necesitan permisos de administrador (sudo) para algunos pasos."
	sudo -v || fallar "No se pudo obtener sudo."
}

requiere_comando() {
	local cmd
	for cmd in "$@"; do
		command -v "$cmd" >/dev/null 2>&1 || fallar "Falta el comando '$cmd'. ¿Ejecutaste antes deploy/01-sistema.sh?"
	done
}

# Dominio en minúsculas, sin http:// ni barras. Deja el valor en la variable DOMINIO.
validar_dominio() {
	local valor="${1:-}"
	[[ -n $valor ]] || fallar "Falta el dominio. Uso: $(basename "$0") <dominio>   (ejemplo: tbc-aqr.duckdns.org)"
	valor="${valor,,}"
	[[ $valor =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] \
		|| fallar "Dominio inválido: '$1'. Escríbelo sin https:// ni barras, por ejemplo: tbc-aqr.duckdns.org"
	DOMINIO="$valor"
}

requiere_node_22() {
	requiere_comando node npm
	local mayor
	mayor="$(node -p 'process.versions.node.split(".")[0]')"
	[[ $mayor == 22 ]] || fallar "Se esperaba Node 22 y hay $(node -v). Ejecuta deploy/01-sistema.sh."
}

# ---------- .env del backend (los valores nunca pasan por la línea de comandos) ----------
asegurar_env() {
	if [[ ! -f $ENV_FILE ]]; then
		(umask 077 && : > "$ENV_FILE")
	fi
	chmod 600 "$ENV_FILE"
}

# Valor de una clave del .env (vacío si no existe).
env_get() {
	[[ -f $ENV_FILE ]] || return 0
	CLAVE="$1" awk 'index($0, ENVIRON["CLAVE"] "=") == 1 { valor = substr($0, length(ENVIRON["CLAVE"]) + 2) } END { if (valor != "") print valor }' "$ENV_FILE"
}

env_tiene() { [[ -n "$(env_get "$1")" ]]; }

# Reemplaza o agrega CLAVE=VALOR. El valor viaja por el entorno de awk, no por sus argumentos,
# así que no aparece en `ps`.
env_set() {
	local tmp
	asegurar_env
	tmp="$(mktemp "$ENV_FILE.XXXXXX")"
	chmod 600 "$tmp"
	CLAVE="$1" VALOR="$2" awk '
		BEGIN { clave = ENVIRON["CLAVE"]; valor = ENVIRON["VALOR"]; hecho = 0 }
		index($0, clave "=") == 1 { if (!hecho) { print clave "=" valor; hecho = 1 } next }
		{ print }
		END { if (!hecho) print clave "=" valor }' "$ENV_FILE" > "$tmp"
	mv "$tmp" "$ENV_FILE"
	chmod 600 "$ENV_FILE"
}

env_set_si_falta() { env_tiene "$1" || env_set "$1" "$2"; }

# Variables sin las que el backend no arranca en producción (src/config/env.js: validateJwtSecret y
# validateProductionEnv). Solo se revisan los NOMBRES; nunca se muestran los valores.
ENV_OBLIGATORIAS=(JWT_SECRET DB_USER DB_PASSWORD PUBLIC_URL ALLOWED_ORIGINS TELEGRAM_BOT_TOKEN)
revisar_env_produccion() {
	local nombre
	local -a faltan=()
	for nombre in "${ENV_OBLIGATORIAS[@]}"; do env_tiene "$nombre" || faltan+=("$nombre"); done
	[[ ${#faltan[@]} -eq 0 ]] || fallar "Al .env le faltan: ${faltan[*]}. Sin ellas el backend no arranca en producción.
   Agrégalas a $ENV_FILE (deploy/PRODUCCION.md, paso 3) y vuelve a ejecutar."
	ok "El .env tiene las variables obligatorias (${ENV_OBLIGATORIAS[*]})."
}

# Contraseña aleatoria apta para MySQL (incluso con validate_password) y para .env:
# letras, números y un guion; sin comillas, espacios ni '#'.
generar_password() {
	local base
	base="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 40)"
	[[ ${#base} -eq 40 ]] || fallar "No se pudo generar una contraseña aleatoria con openssl."
	printf '%s-Aa9' "$base"
}

# ---------- MySQL ----------
# root entra por auth_socket (sin contraseña) usando sudo.
mysql_root() { sudo mysql --protocol=socket -N -B "$@"; }

existe_bd() {
	[[ "$(mysql_root -e "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '$DB_NAME'")" == 1 ]]
}

# Tabla de migraciones aplicadas. Al crearla por primera vez registra como "incluida en schema"
# cada migración que schema.sql declara con una línea "Incluye database/migraciones/<archivo>.sql"
# y cuya primera tabla ya existe en la BD: esas ya están dentro del esquema y no deben volver a
# ejecutarse. Si la tabla no existe (BD creada con un schema.sql anterior), queda pendiente.
asegurar_tabla_migraciones() {
	local existe archivo tabla
	existe="$(mysql_root -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$DB_NAME' AND TABLE_NAME = 'schema_migraciones'")"
	[[ $existe == 1 ]] && return 0
	info "Creando la tabla $DB_NAME.schema_migraciones (registro de migraciones aplicadas)."
	mysql_root "$DB_NAME" -e "CREATE TABLE schema_migraciones (
		archivo VARCHAR(200) NOT NULL PRIMARY KEY,
		sha256 CHAR(64) NULL,
		origen ENUM('aplicada', 'incluida_en_schema') NOT NULL,
		aplicada_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci"
	# Para cada migración que schema.sql declara incluida: ¿su primera tabla existe en esta BD?
	local -a archivos=() existen=()
	local i j posterior
	while read -r archivo; do
		[[ -n $archivo ]] || continue
		tabla="$(grep -m1 -oE 'CREATE TABLE (IF NOT EXISTS )?`[A-Za-z0-9_]+`' "$BACKEND_DIR/database/migraciones/$archivo" 2>/dev/null | grep -oE '`[A-Za-z0-9_]+`' | tr -d '`' || true)"
		archivos+=("$archivo")
		if [[ -z $tabla ]]; then existen+=("sin_tabla")
		elif [[ "$(mysql_root -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$DB_NAME' AND TABLE_NAME = '$tabla'")" == 1 ]]; then existen+=("si")
		else existen+=("no"); fi
	done < <(grep -oE 'Incluye database/migraciones/[0-9]{4}-[0-9]{2}-[0-9]{2}_[A-Za-z0-9_-]+\.sql' "$BACKEND_DIR/database/schema.sql" | sed 's#.*/##' | sort -u)
	for i in "${!archivos[@]}"; do
		archivo="${archivos[$i]}"
		# Una migración sin tabla propia (solo columnas y procedimientos) se da por incluida si la BD ya
		# tiene la tabla de una migración POSTERIOR (o si 02-mysql.sh acaba de crearla desde schema.sql):
		# ejecutarla otra vez reinstalaría versiones viejas de los procedimientos que cambiaron después.
		posterior=0
		for (( j = i + 1; j < ${#archivos[@]}; j++ )); do [[ ${existen[$j]} == si ]] && posterior=1; done
		if [[ ${existen[$i]} == si || ${BD_RECIEN_CREADA:-0} == 1 || ( ${existen[$i]} == sin_tabla && $posterior == 1 ) ]]; then
			mysql_root "$DB_NAME" -e "INSERT IGNORE INTO schema_migraciones (archivo, origen) VALUES ('$archivo', 'incluida_en_schema')"
			info "  $archivo: ya incluida en schema.sql (no se ejecutará)."
		else
			info "  $archivo: no está en $DB_NAME; queda pendiente."
		fi
	done
}

# Ejecuta, en orden, las migraciones de database/migraciones/ que no estén registradas.
# Quien la llama debe haber hecho un respaldo antes.
aplicar_migraciones() {
	local dir="$BACKEND_DIR/database/migraciones" archivo nombre suma registrada
	local -a pendientes=()
	asegurar_tabla_migraciones
	if [[ ! -d $dir ]]; then
		info "No existe database/migraciones/: no hay migraciones que aplicar."
		return 0
	fi
	shopt -s nullglob
	for archivo in "$dir"/*.sql; do
		nombre="$(basename "$archivo")"
		[[ $nombre =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}_[A-Za-z0-9_-]+\.sql$ ]] \
			|| fallar "Nombre de migración inválido: $nombre. Usa AAAA-MM-DD_descripcion.sql (solo letras, números, - y _)."
		suma="$(sha256sum "$archivo" | cut -d' ' -f1)"
		registrada="$(mysql_root "$DB_NAME" -e "SELECT CONCAT(origen, ':', COALESCE(sha256, '')) FROM schema_migraciones WHERE archivo = '$nombre'")"
		if [[ -z $registrada ]]; then
			pendientes+=("$archivo")
		elif [[ $registrada == aplicada:* && ${registrada#aplicada:} != "$suma" ]]; then
			aviso "$nombre ya se aplicó, pero el archivo cambió desde entonces. No se vuelve a ejecutar: crea una migración nueva."
		fi
	done
	shopt -u nullglob
	if [[ ${#pendientes[@]} -eq 0 ]]; then
		ok "Sin migraciones pendientes."
		return 0
	fi
	for archivo in "${pendientes[@]}"; do
		nombre="$(basename "$archivo")"
		info "Aplicando $nombre ..."
		if ! mysql_root "$DB_NAME" < "$archivo"; then
			fallar "La migración $nombre falló y puede haber quedado a medias (MySQL no deshace los ALTER).
   Restaura el respaldo que se hizo justo antes con:
     $DEPLOY_DIR/restaurar.sh --produccion <archivo aqr-bd-...antes-de-actualizar.sql.gz>
   (lista: ls -lt $RESPALDOS_DIR | head)"
		fi
		suma="$(sha256sum "$archivo" | cut -d' ' -f1)"
		mysql_root "$DB_NAME" -e "INSERT INTO schema_migraciones (archivo, sha256, origen) VALUES ('$nombre', '$suma', 'aplicada')"
		ok "$nombre aplicada."
	done
}

# ---------- Backend / PM2 ----------
esperar_health() {
	local _intento
	for _intento in $(seq 1 30); do
		if curl -fsS --max-time 5 "http://127.0.0.1:$API_PORT/api/health" >/dev/null 2>&1; then
			ok "Health check: $(curl -fsS --max-time 5 "http://127.0.0.1:$API_PORT/api/health")"
			return 0
		fi
		sleep 1
	done
	aviso "La API no respondió bien en http://127.0.0.1:$API_PORT/api/health. Respuesta:"
	curl -sS --max-time 5 "http://127.0.0.1:$API_PORT/api/health" >&2 || true
	printf '\n' >&2
	aviso "Últimas líneas del log:"
	pm2 logs "$PM2_APP" --lines 40 --nostream >&2 || true
	fallar "El backend no está sano. Revisa el log de arriba (pm2 logs $PM2_APP)."
}

# ---------- Frontend ----------
# Compila el frontend con la API en el mismo dominio (VITE_API_URL vacío).
construir_frontend() {
	[[ -d $FRONTEND_DIR ]] || fallar "No existe $FRONTEND_DIR. Clona el repo del frontend ahí (o define FRONTEND_DIR)."
	if [[ -f $FRONTEND_DIR/.env ]] && grep -qE '^VITE_API_URL=.+' "$FRONTEND_DIR/.env"; then
		fallar "$FRONTEND_DIR/.env tiene VITE_API_URL con valor. En producción debe ir vacío (misma URL que la API)."
	fi
	info "npm ci (con dependencias de desarrollo: hacen falta para compilar) ..."
	(cd "$FRONTEND_DIR" && npm ci --include=dev --no-audit --no-fund)
	info "npm run build ..."
	(cd "$FRONTEND_DIR" && VITE_API_URL='' npm run build)
	[[ -f $FRONTEND_DIR/dist/index.html ]] || fallar "El build no generó dist/index.html."
	ok "Frontend compilado en $FRONTEND_DIR/dist"
}

# Copia SOLO el contenido de dist/ a la carpeta pública: sin .map, sin archivos ocultos ni .env.
publicar_frontend() {
	local dist="$FRONTEND_DIR/dist"
	[[ -f $dist/index.html ]] || fallar "No hay build en $dist (falta index.html). No se toca $WEB_ROOT."
	sudo mkdir -p "$WEB_ROOT"
	sudo rsync -a --delete --delete-excluded \
		--exclude='*.map' --exclude='.*' --exclude='*.env' --exclude='*.env.*' \
		--chown=root:root --chmod=D755,F644 \
		"$dist/" "$WEB_ROOT/"
	if sudo find "$WEB_ROOT" \( -name '*.map' -o -name '.*' -o -name '*.env' \) -print -quit | grep -q .; then
		fallar "Quedó un archivo no permitido (.map, oculto o .env) en $WEB_ROOT."
	fi
	ok "Publicado en $WEB_ROOT ($(sudo find "$WEB_ROOT" -type f | wc -l) archivos)."
}
