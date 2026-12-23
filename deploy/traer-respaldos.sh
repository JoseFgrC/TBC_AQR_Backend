#!/usr/bin/env bash
# traer-respaldos.sh — Copia a TU LAPTOP los respaldos que hace 05-respaldo.sh en el servidor.
# Si Oracle detiene o borra la VM, los respaldos que solo están en ella se pierden: córrelo cada semana
# y antes de cada actualización.
#
#   Uso (en la laptop, NO en el servidor):
#     ~/Documentos/TBC_AQR_Backend/deploy/traer-respaldos.sh <usuario@servidor> [carpeta-en-el-servidor]
#   Ejemplos:
#     deploy/traer-respaldos.sh ubuntu@tbc-aqr.duckdns.org                    # trae ~/respaldos
#     deploy/traer-respaldos.sh ubuntu@tbc-aqr.duckdns.org respaldos-escuela2  # otra escuela (instancia.env)
#
# Qué hace:
#   1. Con rsync sobre SSH (la misma llave con la que entras al servidor) copia a
#      ~/Documentos/TBC_AQR_respaldos/servidor/ (o DESTINO=...) solo los respaldos NUEVOS, los que nunca
#      se han traído (la lista queda en .traidos): aqr-bd-*.sql.gz y aqr-uploads-*.tar.gz, nunca los
#      .parcial que aún se están escribiendo.
#   2. Comprueba con gzip -t que cada archivo nuevo se pueda descomprimir; uno dañado se aparta en
#      cuarentena/ y el script termina con error.
#   3. En la laptop conserva los 30 respaldos más recientes de cada tipo (BD y fotos) y borra los demás.
#   4. Muestra un resumen.
# Nunca borra ni cambia nada en el servidor (rsync sin --delete ni --remove-source-files).
# Para probarlo sin servidor: usa "local" como servidor y una carpeta como origen.
set -Eeuo pipefail

CONSERVAR="${CONSERVAR:-30}"
DESTINO="${DESTINO:-$HOME/Documentos/TBC_AQR_respaldos/servidor}"

fallar() { printf '✖ %s\n' "$*" >&2; exit 1; }
# Nombres (sin ruta) de los archivos de DESTINO que cumplen el patrón.
listar() { find "$DESTINO" -maxdepth 1 -type f -name "$1" -printf '%f\n'; }
[[ $# -ge 1 && $# -le 2 ]] || fallar "Uso: $(basename "$0") <usuario@servidor> [carpeta-en-el-servidor]   (o: local <carpeta>)"
SERVIDOR="$1"
CARPETA="${2:-respaldos}"
[[ $SERVIDOR == local || $SERVIDOR =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ || $SERVIDOR =~ ^[A-Za-z0-9.-]+$ ]] \
	|| fallar "Servidor inválido: $SERVIDOR (usa usuario@dominio o un alias de ~/.ssh/config)"
[[ $CARPETA =~ ^[A-Za-z0-9._/~-]+$ && $CARPETA != *..* ]] || fallar "Carpeta inválida: $CARPETA"
[[ $CONSERVAR =~ ^[1-9][0-9]*$ ]] || fallar "CONSERVAR debe ser un número mayor que 0"
[[ $DESTINO == /* && $DESTINO != / ]] || fallar "DESTINO debe ser una ruta absoluta: $DESTINO"
command -v rsync >/dev/null || fallar "Falta rsync (sudo apt install rsync)."
command -v gzip >/dev/null || fallar "Falta gzip."

mkdir -p "$DESTINO/cuarentena"
chmod 700 "$DESTINO"
if [[ $SERVIDOR == local ]]; then ORIGEN="${CARPETA%/}/"; else ORIGEN="$SERVIDOR:${CARPETA%/}/"; fi

printf '==> Trayendo respaldos nuevos de %s a %s\n' "$ORIGEN" "$DESTINO"
# Lista de los que ya se trajeron y verificaron: los que se borran aquí por antigüedad no se vuelven a bajar.
TRAIDOS="$DESTINO/.traidos"
touch "$TRAIDOS"
# --ignore-existing: solo lo nuevo. Los permisos quedan solo para ti (son datos de menores).
rsync -rt --ignore-existing --chmod=F600 --exclude-from="$TRAIDOS" --include='aqr-bd-*.sql.gz' --include='aqr-uploads-*.tar.gz' --exclude='*' \
	-e 'ssh -o ConnectTimeout=15' "$ORIGEN" "$DESTINO/" || RSYNC_FALLO=1
# Si rsync se cortó a la mitad, lo que sí llegó se verifica igual antes de terminar con error.

# Se verifica todo lo que aún no está en .traidos (también lo que llegó en una corrida que falló).
mapfile -t NUEVOS < <(listar 'aqr-*.gz' | sort | comm -13 <(sort -u "$TRAIDOS") -)

DANADOS=0
for archivo in "${NUEVOS[@]}"; do
	if ! gzip -t "$DESTINO/$archivo" 2>/dev/null; then
		mv -f "$DESTINO/$archivo" "$DESTINO/cuarentena/$archivo"
		printf '  ✖ %s no se puede descomprimir: se apartó en cuarentena/\n' "$archivo" >&2
		DANADOS=$((DANADOS + 1))
	fi
done

# Los buenos quedan anotados como traídos (los dañados no: se vuelven a intentar la próxima vez).
{ cat "$TRAIDOS"; listar 'aqr-*.gz'; } | sort -u > "$TRAIDOS.nuevo"
mv -f "$TRAIDOS.nuevo" "$TRAIDOS"

# Conserva los más recientes de cada tipo (el nombre lleva la fecha: AAAAMMDD-HHMMSS).
BORRADOS=0
for patron in 'aqr-bd-*.sql.gz' 'aqr-uploads-*.tar.gz'; do
	while read -r viejo; do
		[[ -n $viejo ]] || continue
		rm -f -- "$DESTINO/$viejo"
		BORRADOS=$((BORRADOS + 1))
	done < <(listar "$patron" | sort -r | tail -n +"$((CONSERVAR + 1))")
done

ULTIMO="$(listar 'aqr-bd-*.sql.gz' | sort | tail -n 1)"
printf '\n==> Resumen\n'
printf '  Nuevos: %d (dañados: %d)\n' "$(( ${#NUEVOS[@]} - DANADOS ))" "$DANADOS"
printf '  Borrados en la laptop por antigüedad: %d (se conservan los %d más recientes de cada tipo)\n' "$BORRADOS" "$CONSERVAR"
printf '  En %s: %d de BD y %d de fotos, %s en total\n' "$DESTINO" \
	"$(listar 'aqr-bd-*.sql.gz' | wc -l)" \
	"$(listar 'aqr-uploads-*.tar.gz' | wc -l)" \
	"$(du -sh --exclude=cuarentena "$DESTINO" | cut -f1)"
printf '  Respaldo de BD más reciente: %s\n' "${ULTIMO:-ninguno}"
[[ ${RSYNC_FALLO:-0} -eq 0 ]] || fallar "rsync falló: revisa que entres por SSH a $SERVIDOR y que exista ~/$CARPETA (lo que sí llegó ya se verificó)."
[[ $DANADOS -eq 0 ]] || fallar "$DANADOS respaldo(s) dañado(s): revisa el respaldo en el servidor (deploy/05-respaldo.sh)."
