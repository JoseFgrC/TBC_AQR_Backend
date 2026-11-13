#!/usr/bin/env bash
# restaurar.sh — Restaura un respaldo hecho por 05-respaldo.sh.
#
#   PRUEBA (no toca producción; úsalo para comprobar que los respaldos sirven):
#     ~/TBC_AQR_Backend/deploy/restaurar.sh ~/respaldos/aqr-bd-AAAAMMDD-HHMMSS.sql.gz [~/respaldos/aqr-uploads-....tar.gz]
#       -> carga el respaldo en una base aparte (TBC_AQR_prueba_restauracion), compara tablas,
#          filas y procedimientos con la base real, prueba un procedimiento y la borra al final
#          (--conservar para dejarla). Las fotos se extraen en una carpeta temporal y se cuentan.
#
#   PRODUCCIÓN (reemplaza la base real y las fotos):
#     ~/TBC_AQR_Backend/deploy/restaurar.sh --produccion ~/respaldos/aqr-bd-....sql.gz [~/respaldos/aqr-uploads-....tar.gz]
#       -> pide confirmación escribiendo el nombre de la base, hace antes un respaldo del estado
#          actual, detiene el backend, reemplaza TBC_AQR (y uploads/ si se indica), lo vuelve a
#          arrancar y comprueba el health check.
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
requiere_comando mysql gzip tar

MODO=prueba
CONSERVAR=0
ARCHIVOS=()
while [[ $# -gt 0 ]]; do
	case $1 in
		--produccion) MODO=produccion ;;
		--conservar) CONSERVAR=1 ;;
		-*) fallar "Opción desconocida: $1" ;;
		*) ARCHIVOS+=("$1") ;;
	esac
	shift
done
[[ ${#ARCHIVOS[@]} -ge 1 && ${#ARCHIVOS[@]} -le 2 ]] \
	|| fallar "Uso: $(basename "$0") [--produccion] [--conservar] <aqr-bd-...sql.gz> [aqr-uploads-...tar.gz]"
RESPALDO_BD="${ARCHIVOS[0]}"
RESPALDO_FOTOS="${ARCHIVOS[1]:-}"

[[ -f $RESPALDO_BD && $(basename "$RESPALDO_BD") == aqr-bd-*.sql.gz ]] || fallar "No es un respaldo de base de datos: $RESPALDO_BD"
if [[ -n $RESPALDO_FOTOS ]]; then
	[[ -f $RESPALDO_FOTOS && $(basename "$RESPALDO_FOTOS") == aqr-uploads-*.tar.gz ]] || fallar "No es un respaldo de fotos: $RESPALDO_FOTOS"
fi
requiere_sudo

paso "Revisando el respaldo"
gzip -t "$RESPALDO_BD" || fallar "$RESPALDO_BD está dañado."
[[ "$(zcat "$RESPALDO_BD" | tail -n 1)" == '-- Dump completed'* ]] || fallar "$RESPALDO_BD está incompleto."
# Respaldo de UNA base, sin "CREATE DATABASE"/"USE": se puede cargar en cualquier base.
# (grep -c lee todo: con grep -q, zcat moriría por SIGPIPE y pipefail ocultaría la coincidencia.)
if (( $(zcat "$RESPALDO_BD" | grep -cE '^(CREATE DATABASE|USE )' || true) > 0 )); then
	fallar "El respaldo trae CREATE DATABASE/USE: no es de 05-respaldo.sh y podría escribir en otra base."
fi
ok "$(basename "$RESPALDO_BD") íntegro."
if [[ -n $RESPALDO_FOTOS ]]; then
	tar -tzf "$RESPALDO_FOTOS" >/dev/null || fallar "$RESPALDO_FOTOS está dañado."
	if (( $(tar -tzf "$RESPALDO_FOTOS" | grep -cvE '^uploads(/|$)' || true) > 0 )); then
		fallar "$RESPALDO_FOTOS contiene archivos fuera de uploads/."
	fi
	ok "$(basename "$RESPALDO_FOTOS") íntegro."
fi

conteos() {   # conteos <base> -> "tabla filas" por línea
	local base=$1 tabla
	while read -r tabla; do
		printf '%s %s\n' "$tabla" "$(mysql_root -e "SELECT COUNT(*) FROM \`$base\`.\`$tabla\`")"
	done < <(mysql_root -e "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$base' AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME")
}

# ===========================================================================
if [[ $MODO == prueba ]]; then
	PRUEBA="${DB_NAME}_prueba_restauracion"
	paso "Restauración de PRUEBA en la base $PRUEBA (producción no se toca)"
	mysql_root -e "DROP DATABASE IF EXISTS \`$PRUEBA\`; CREATE DATABASE \`$PRUEBA\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
	zcat "$RESPALDO_BD" | sudo mysql --protocol=socket "$PRUEBA" || fallar "La carga del respaldo falló (mensaje arriba)."
	ok "Respaldo cargado en $PRUEBA."

	paso "Comparación con la base real ($DB_NAME): filas por tabla"
	printf '      %-26s %12s %12s\n' "tabla" "respaldo" "actual"
	join -a1 -a2 -e '-' -o '0,1.2,2.2' <(conteos "$PRUEBA" | sort) <(existe_bd && conteos "$DB_NAME" | sort) \
		| while read -r tabla en_respaldo actual; do printf '      %-26s %12s %12s\n' "$tabla" "$en_respaldo" "$actual"; done
	info "(Diferencias son normales si hubo actividad después del respaldo.)"

	read -r RUTINAS_PRUEBA RUTINAS_REAL < <(mysql_root -e "SELECT
		(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '$PRUEBA'),
		(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '$DB_NAME')")
	info "Procedimientos y funciones: respaldo=$RUTINAS_PRUEBA actual=$RUTINAS_REAL"
	(( RUTINAS_PRUEBA >= 33 )) || fallar "El respaldo trae solo $RUTINAS_PRUEBA rutinas (se esperan al menos 33)."
	mysql_root "$PRUEBA" -e "CALL sp_horario_de_fecha(CURDATE())" >/dev/null || fallar "Los procedimientos restaurados no funcionan."
	ok "Procedimientos restaurados y funcionando (CALL sp_horario_de_fecha)."

	if [[ -n $RESPALDO_FOTOS ]]; then
		TMP_FOTOS="$(mktemp -d)"
		tar -C "$TMP_FOTOS" -xzf "$RESPALDO_FOTOS"
		info "Fotos: respaldo=$(find "$TMP_FOTOS/uploads" -type f | wc -l)  actual=$(find "$BACKEND_DIR/uploads" -type f 2>/dev/null | wc -l)"
		rm -rf "$TMP_FOTOS"
		ok "Fotos extraídas y contadas (carpeta temporal ya borrada)."
	fi

	if [[ $CONSERVAR == 1 ]]; then
		info "Se conserva $PRUEBA para que la revises (bórrala con: sudo mysql -e 'DROP DATABASE $PRUEBA')."
	else
		mysql_root -e "DROP DATABASE \`$PRUEBA\`"
		ok "Base de prueba borrada."
	fi
	ok "PRUEBA DE RESTAURACIÓN CORRECTA."
	exit 0
fi

# ===========================================================================
paso "Restauración en PRODUCCIÓN"
aviso "Esto REEMPLAZA la base $DB_NAME${RESPALDO_FOTOS:+ y la carpeta uploads/} por el respaldo:"
info "  $(basename "$RESPALDO_BD")${RESPALDO_FOTOS:+ + $(basename "$RESPALDO_FOTOS")}"
info "Todo lo registrado después de ese respaldo se perderá (antes se guarda una copia del estado actual)."
read -rp "    Para continuar escribe exactamente RESTAURAR $DB_NAME: " CONFIRMACION
[[ $CONFIRMACION == "RESTAURAR $DB_NAME" ]] || fallar "Cancelado: no se cambió nada."

info "Respaldo del estado actual antes de restaurar ..."
"$DEPLOY_DIR/05-respaldo.sh" --etiqueta antes-de-restaurar

info "Deteniendo el backend ..."
pm2 stop "$PM2_APP" >/dev/null 2>&1 || aviso "El backend no estaba corriendo en PM2."

# Los permisos de aqr_app y aqr_respaldo están en mysql.db y sobreviven al DROP DATABASE.
mysql_root -e "DROP DATABASE IF EXISTS \`$DB_NAME\`; CREATE DATABASE \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
if ! zcat "$RESPALDO_BD" | sudo mysql --protocol=socket "$DB_NAME"; then
	fallar "La carga falló y la base quedó incompleta. El backend sigue detenido.
   Vuelve a intentarlo con el respaldo 'antes-de-restaurar' recién creado (ls -lt $RESPALDOS_DIR | head)."
fi
ok "Base $DB_NAME restaurada."

if [[ -n $RESPALDO_FOTOS ]]; then
	if [[ -d $BACKEND_DIR/uploads ]]; then
		ANTERIOR="$BACKEND_DIR/uploads.antes-de-restaurar-$(date +%Y%m%d-%H%M%S)"
		mv "$BACKEND_DIR/uploads" "$ANTERIOR"
		chmod 700 "$ANTERIOR"
		info "Fotos anteriores movidas a $ANTERIOR (bórralas cuando confirmes que todo está bien)."
	fi
	tar -C "$BACKEND_DIR" -xzf "$RESPALDO_FOTOS"
	chmod 700 "$BACKEND_DIR/uploads"
	ok "Fotos restauradas."
fi

info "Arrancando el backend ..."
(cd "$BACKEND_DIR" && pm2 startOrReload ecosystem.config.cjs --update-env >/dev/null)
esperar_health
ok "RESTAURACIÓN EN PRODUCCIÓN TERMINADA."
