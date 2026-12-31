#!/usr/bin/env bash
# 05-respaldo.sh — Respaldo de la base de datos y de las fotos.
#
#   Uso (como ubuntu, SIN sudo):
#     ~/TBC_AQR_Backend/deploy/05-respaldo.sh                     hace un respaldo ahora
#     ~/TBC_AQR_Backend/deploy/05-respaldo.sh --instalar-cron     además lo programa diario a las 23:30 y la
#                                                                 limpieza de datos (limpieza-datos.sh) cada día a las 4:00
#     ~/TBC_AQR_Backend/deploy/05-respaldo.sh --etiqueta antes-de-actualizar   (lo usa actualizar.sh)
#
# Qué hace:
#   1. mysqldump --single-transaction --routines --triggers --events TBC_AQR, comprimido con gzip.
#      --routines es imprescindible: toda la lógica vive en procedimientos almacenados y
#      mysqldump NO los incluye por defecto.
#   2. tar.gz de la carpeta uploads/ (fotos).
#   3. Guarda ambos en ~/respaldos con permisos 600 (carpeta 700) y borra los de más de 14 días.
#   Entra a MySQL como aqr_respaldo por auth_socket: no usa ni guarda ninguna contraseña.
#   (Lo crea 02-mysql.sh, solo con permisos de lectura.)
#
# IMPORTANTE: estos respaldos viven en la misma VM. Copia periódicamente ~/respaldos fuera de ella
# (ver deploy/README.md): si se pierde la VM, se pierden con ella.
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
requiere_comando mysqldump gzip tar flock

INSTALAR_CRON=0
ETIQUETA=""
while [[ $# -gt 0 ]]; do
	case $1 in
		--instalar-cron) INSTALAR_CRON=1 ;;
		--etiqueta)
			ETIQUETA="${2:-}"
			[[ $ETIQUETA =~ ^[a-z0-9-]{1,40}$ ]] || fallar "--etiqueta solo admite minúsculas, números y guiones."
			shift ;;
		*) fallar "Opción desconocida: $1. Uso: $(basename "$0") [--instalar-cron] [--etiqueta texto]" ;;
	esac
	shift
done

DIAS_A_GUARDAR=14
# Una marca por escuela al final de su línea: la primera conserva la de siempre; otra instancia usa la suya.
# La entrada anterior se quita solo si la línea TERMINA en su marca (escuela2 no borra la de escuela20).
if [[ $INSTANCIA == aqr ]]; then
	MARCA_CRON="# tbc-aqr-respaldo"
	MARCA_LIMPIEZA="# tbc-aqr-limpieza"
else
	MARCA_CRON="# tbc-respaldo-$INSTANCIA"
	MARCA_LIMPIEZA="# tbc-limpieza-$INSTANCIA"
fi
umask 077
mkdir -p "$RESPALDOS_DIR"
chmod 700 "$RESPALDOS_DIR"

# ---------------------------------------------------------------------------
if [[ $INSTALAR_CRON == 1 ]]; then
	paso "Programando el respaldo diario (cron, 23:30 hora de la VM: $(date +%Z))"
	# Respaldo diario y limpieza de datos diaria (4:00; respalda antes de borrar, y sin nada vencido no borra nada).
	instalar_linea() {
		local linea=$1 marca=$2 actual
		actual="$(crontab -l 2>/dev/null || true)"
		if grep -qxF "$linea" <<<"$actual"; then
			ok "Ya existe: $linea"
		else
			# Quita cualquier versión anterior de esta entrada (por la marca) y agrega la actual.
			{ awk -v marca=" $marca" 'length($0) < length(marca) || substr($0, length($0) - length(marca) + 1) != marca' <<<"$actual"; printf '%s\n' "$linea"; } | grep -v '^$' | crontab -
			ok "Agregada:  $linea"
		fi
	}
	instalar_linea "30 23 * * * $DEPLOY_DIR/05-respaldo.sh >> $RESPALDOS_DIR/respaldo.log 2>&1 $MARCA_CRON" "$MARCA_CRON"
	instalar_linea "0 4 * * * $DEPLOY_DIR/limpieza-datos.sh >> $RESPALDOS_DIR/limpieza.log 2>&1 $MARCA_LIMPIEZA" "$MARCA_LIMPIEZA"
	info "crontab actual:"
	crontab -l | sed 's/^/      /'
fi

# ---------------------------------------------------------------------------
# Un solo respaldo a la vez (cron y actualizar.sh podrían coincidir).
exec 9>"$RESPALDOS_DIR/.respaldo.lock"
flock -n 9 || fallar "Ya hay un respaldo en curso."

FECHA="$(date +%Y%m%d-%H%M%S)"
SUFIJO="$FECHA${ETIQUETA:+-$ETIQUETA}"
ARCHIVO_BD="$RESPALDOS_DIR/aqr-bd-$SUFIJO.sql.gz"
ARCHIVO_FOTOS="$RESPALDOS_DIR/aqr-uploads-$SUFIJO.tar.gz"
TMP_BD="$ARCHIVO_BD.parcial"
TMP_FOTOS="$ARCHIVO_FOTOS.parcial"
trap 'rm -f "$TMP_BD" "$TMP_FOTOS"' EXIT

paso "Respaldo $(date '+%Y-%m-%d %H:%M:%S %Z')"
LIBRE_MB="$(df -Pm "$RESPALDOS_DIR" | awk 'NR == 2 { print $4 }')"
(( LIBRE_MB > 500 )) || fallar "Quedan solo ${LIBRE_MB} MB libres en el disco. Libera espacio antes de respaldar."

info "Base de datos $DB_NAME ..."
mysqldump --protocol=socket -u "$DB_RESPALDO_USER" \
	--single-transaction --routines --triggers --events \
	--no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 \
	"$DB_NAME" | gzip -9 > "$TMP_BD" \
	|| fallar "mysqldump falló. ¿Se ejecutó 02-mysql.sh (crea el usuario $DB_RESPALDO_USER)?"
gzip -t "$TMP_BD" || fallar "El archivo comprimido del respaldo está dañado."
[[ "$(zcat "$TMP_BD" | tail -n 1)" == '-- Dump completed'* ]] || fallar "El volcado quedó incompleto (no termina en 'Dump completed')."
# grep -c lee todo el archivo (con grep -q, zcat moriría por SIGPIPE y pipefail daría un falso error).
PROCEDIMIENTOS="$(zcat "$TMP_BD" | grep -c 'CREATE DEFINER=.* PROCEDURE `sp_' || true)"
(( PROCEDIMIENTOS >= 30 )) || fallar "El volcado no contiene los procedimientos almacenados ($PROCEDIMIENTOS encontrados)."
mv "$TMP_BD" "$ARCHIVO_BD"
chmod 600 "$ARCHIVO_BD"
ok "$(basename "$ARCHIVO_BD") ($(du -h "$ARCHIVO_BD" | cut -f1))"

if [[ -d $BACKEND_DIR/uploads ]]; then
	info "Fotos (uploads/) ..."
	tar -C "$BACKEND_DIR" -czf "$TMP_FOTOS" uploads
	tar -tzf "$TMP_FOTOS" >/dev/null || fallar "El tar de las fotos está dañado."
	mv "$TMP_FOTOS" "$ARCHIVO_FOTOS"
	chmod 600 "$ARCHIVO_FOTOS"
	ok "$(basename "$ARCHIVO_FOTOS") ($(du -h "$ARCHIVO_FOTOS" | cut -f1), $(tar -tzf "$ARCHIVO_FOTOS" | grep -vc '/$') fotos)"
else
	aviso "No existe $BACKEND_DIR/uploads: no hay fotos que respaldar."
fi

info "Borrando respaldos de más de $DIAS_A_GUARDAR días ..."
BORRADOS="$(find "$RESPALDOS_DIR" -maxdepth 1 -type f \( -name 'aqr-bd-*.sql.gz' -o -name 'aqr-uploads-*.tar.gz' \) \
	-mtime +$((DIAS_A_GUARDAR - 1)) -print -delete | wc -l)"
ok "$BORRADOS archivo(s) viejo(s) borrado(s). En $RESPALDOS_DIR hay $(find "$RESPALDOS_DIR" -maxdepth 1 -type f -name 'aqr-*.gz' | wc -l) respaldo(s)."
