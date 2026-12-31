#!/usr/bin/env bash
# limpieza-datos.sh — Conservación de datos que promete el aviso de privacidad (lo corre cron cada día a las 4:00;
# si no hay nada vencido no borra nada, y así ningún plazo se pasa más de un día).
#
#   Uso (como ubuntu, SIN sudo):
#     ~/TBC_AQR_Backend/deploy/limpieza-datos.sh --simular   solo muestra qué borraría (y lo deja en el log)
#     ~/TBC_AQR_Backend/deploy/limpieza-datos.sh             respalda la BD y luego borra lo vencido
#
# Qué borra (de alumnos dados de baja o egresados; nunca de activos):
#   - a los 30 días de la baja: foto, cuenta del portal y vínculo con sus tutores (y el tutor que se queda sin alumnos);
#   - al año de la baja: asistencia, calificaciones y su historial, y al alumno.
# Antes de borrar hace un respaldo con 05-respaldo.sh (--etiqueta antes-de-limpieza); si falla, no borra nada.
# Log (ids y conteos, sin nombres): $RESPALDOS_DIR/limpieza.log. Cron redirige ahí toda la salida; corrido a mano
# desde una terminal, la salida también se copia al log. Las fallas dicen "ERROR".
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

LOG_LIMPIEZA="$RESPALDOS_DIR/limpieza.log"
RESPALDO=""

respaldar() {
	# `|| return 1`: se llama como `respaldar || fallar`, y ahí bash apaga set -e. Sin esto, si 05-respaldo.sh falla
	# después de dejar el .sql.gz (p. ej. en el tar de las fotos), se borraría sin respaldo completo.
	"$DEPLOY_DIR/05-respaldo.sh" --etiqueta antes-de-limpieza || return 1
	RESPALDO="$(find "$RESPALDOS_DIR" -maxdepth 1 -name 'aqr-bd-*-antes-de-limpieza.sql.gz' -newermt '10 minutes ago' -print | sort | tail -n 1)"
	[[ -n $RESPALDO ]]
}

limpiar() {
	(cd "$BACKEND_DIR" && node scripts/limpieza-datos.js --respaldo "$1")
}

# 0 = hay algo vencido; 10 = nada vencido; otro = error (BD caída, etc.).
comprobar() {
	(cd "$BACKEND_DIR" && node scripts/limpieza-datos.js --comprobar)
}

simular() {
	(cd "$BACKEND_DIR" && node scripts/limpieza-datos.js --simular)
}

main() {
	requiere_no_root
	mkdir -p "$RESPALDOS_DIR"
	(umask 077 && touch "$LOG_LIMPIEZA") && chmod 600 "$LOG_LIMPIEZA"
	# A mano en una terminal: también al log (con cron, la salida ya va al log y se duplicaría).
	if [[ -t 1 ]]; then exec > >(tee -a "$LOG_LIMPIEZA") 2>&1; fi
	if [[ ${1:-} == --simular ]]; then
		paso "Limpieza de datos: SIMULACIÓN (no se borra nada)"
		simular
		return
	fi
	[[ $# -eq 0 ]] || fallar "Uso: $(basename "$0") [--simular]"
	local codigo=0
	comprobar || codigo=$?
	if (( codigo == 10 )); then
		ok "Nada vencido hoy: no se respalda ni se borra nada."
		return
	fi
	(( codigo == 0 )) || fallar "No se pudo revisar qué hay vencido (código $codigo): no se borró nada."
	paso "Respaldo antes de la limpieza"
	respaldar || fallar "No se pudo hacer el respaldo previo: no se borró nada."
	ok "Respaldo: $RESPALDO"
	paso "Limpieza de datos vencidos"
	limpiar "$RESPALDO"
	ok "Listo. Detalle en $LOG_LIMPIEZA"
}

# Solo corre si se llama directo (las pruebas lo cargan con `source` para revisar el orden).
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
	main "$@"
fi
