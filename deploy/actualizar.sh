#!/usr/bin/env bash
# actualizar.sh — Despliega la última versión de los dos repos.
#
#   Uso (como ubuntu, SIN sudo):  ~/TBC_AQR_Backend/deploy/actualizar.sh [--forzar]
#
# Qué hace, en este orden (se detiene en el primer error):
#   0. Comprueba que el .env tenga las variables obligatorias en producción (sin mostrar valores).
#   1. Comprueba que los dos repos no tengan cambios locales y que el pull sea fast-forward.
#   2. Respaldo de la base y las fotos (05-respaldo.sh --etiqueta antes-de-actualizar).
#   3. git pull --ff-only en el backend y en el frontend.
#   4. Backend: npm ci --omit=dev.
#   5. Migraciones nuevas de database/migraciones/ (las que no estén en schema_migraciones).
#   6. pm2 reload y health check.
#   7. Frontend: build y rsync a /var/www/aqr.
#   8. Health check por HTTPS a través de Nginx.
#   Sin cambios en ningún repo no hace nada (salvo con --forzar).
#   Si cambió algo en deploy/04-frontend-nginx.sh, vuelve a ejecutar ese script a mano.
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
FORZAR=0
[[ ${1:-} == --forzar ]] && FORZAR=1
[[ $# -le 1 && ( $# -eq 0 || $FORZAR == 1 ) ]] || fallar "Uso: $(basename "$0") [--forzar]"
requiere_node_22
requiere_comando git pm2 rsync curl
requiere_sudo

PUBLIC_URL="$(env_get PUBLIC_URL)"
[[ $PUBLIC_URL == https://* ]] || fallar "PUBLIC_URL del .env no es https://<dominio>. ¿Se ejecutó 03-backend.sh?"
validar_dominio "${PUBLIC_URL#https://}"
# Antes de respaldar, migrar o reiniciar: si el backend nuevo no va a arrancar, no se toca nada.
revisar_env_produccion

# ---------------------------------------------------------------------------
paso "1/8 Revisando los repositorios"
HAY_CAMBIOS=0
revisar_repo() {
	local dir=$1 nombre rama locales nuevos
	nombre="$(basename "$dir")"
	[[ -d $dir/.git ]] || fallar "$dir no es un repositorio git."
	locales="$(git -C "$dir" status --porcelain --untracked-files=no)"
	[[ -z $locales ]] || fallar "$nombre tiene cambios locales sin commit (git -C $dir status). Deshazlos o guárdalos antes de actualizar."
	rama="$(git -C "$dir" rev-parse --abbrev-ref HEAD)"
	git -C "$dir" rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1 || fallar "$nombre: la rama '$rama' no sigue a ninguna rama remota."
	git -C "$dir" fetch --quiet
	git -C "$dir" merge-base --is-ancestor HEAD '@{u}' \
		|| fallar "$nombre: la rama local se separó de la remota (no se puede hacer fast-forward). Revísalo a mano."
	nuevos="$(git -C "$dir" log --oneline 'HEAD..@{u}')"
	if [[ -n $nuevos ]]; then
		HAY_CAMBIOS=1
		info "$nombre ($rama) — commits nuevos:"
		sed 's/^/        /' <<<"$nuevos"
	else
		ok "$nombre ($rama) ya está al día."
	fi
}
revisar_repo "$BACKEND_DIR"
revisar_repo "$FRONTEND_DIR"
if [[ $HAY_CAMBIOS == 0 && $FORZAR == 0 ]]; then
	ok "No hay nada nuevo que desplegar (usa --forzar para reconstruir de todos modos)."
	exit 0
fi
if git -C "$BACKEND_DIR" diff --quiet HEAD '@{u}' -- deploy/04-frontend-nginx.sh; then :; else
	aviso "Cambió deploy/04-frontend-nginx.sh: al terminar, ejecútalo de nuevo para aplicar la nueva configuración de Nginx."
fi

# ---------------------------------------------------------------------------
paso "2/8 Respaldo previo"
"$DEPLOY_DIR/05-respaldo.sh" --etiqueta antes-de-actualizar
ULTIMO_RESPALDO="$(find "$RESPALDOS_DIR" -maxdepth 1 -name 'aqr-bd-*-antes-de-actualizar.sql.gz' -newermt '10 minutes ago' -print | sort | tail -n 1)"
[[ -n $ULTIMO_RESPALDO ]] || fallar "No encuentro el respaldo recién hecho en $RESPALDOS_DIR."
ok "Si algo sale mal: $DEPLOY_DIR/restaurar.sh --produccion $ULTIMO_RESPALDO"

# ---------------------------------------------------------------------------
paso "3/8 git pull --ff-only"
ANTES_BACKEND="$(git -C "$BACKEND_DIR" rev-parse --short HEAD)"
ANTES_FRONTEND="$(git -C "$FRONTEND_DIR" rev-parse --short HEAD)"
git -C "$BACKEND_DIR" pull --ff-only --quiet
git -C "$FRONTEND_DIR" pull --ff-only --quiet
ok "Backend  $ANTES_BACKEND -> $(git -C "$BACKEND_DIR" rev-parse --short HEAD)"
ok "Frontend $ANTES_FRONTEND -> $(git -C "$FRONTEND_DIR" rev-parse --short HEAD)"
info "Para volver atrás el código:  git -C <repo> checkout <commit anterior>  y repetir este script con --forzar."

# Este mismo script pudo cambiar con el pull: git reemplaza el archivo, pero bash sigue leyendo
# la versión con la que arrancó. Si cambió, se avisa para repetir con la nueva.
if ! git -C "$BACKEND_DIR" diff --quiet "$ANTES_BACKEND" HEAD -- deploy/actualizar.sh deploy/lib.sh; then
	aviso "actualizar.sh o lib.sh cambiaron con este pull. Al terminar, ejecuta: $0 --forzar"
fi

# ---------------------------------------------------------------------------
paso "4/8 Backend: dependencias"
(cd "$BACKEND_DIR" && npm ci --omit=dev --no-audit --no-fund)
ok "npm ci terminado."

# ---------------------------------------------------------------------------
paso "5/8 Migraciones de la base de datos"
aplicar_migraciones

# ---------------------------------------------------------------------------
paso "6/8 Reiniciando el backend"
(cd "$BACKEND_DIR" && pm2 startOrReload ecosystem.config.cjs --update-env)
pm2 save >/dev/null
esperar_health

# ---------------------------------------------------------------------------
paso "7/8 Frontend"
construir_frontend
publicar_frontend

# ---------------------------------------------------------------------------
paso "8/8 Health check a través de Nginx (HTTPS)"
RESPUESTA="$(curl -sS --max-time 10 --resolve "$DOMINIO:443:127.0.0.1" -w '\n%{http_code}' "https://$DOMINIO/api/health" || true)"
CODIGO="${RESPUESTA##*$'\n'}"
[[ $CODIGO == 200 ]] || fallar "https://$DOMINIO/api/health respondió $CODIGO: ${RESPUESTA%$'\n'*}"
ok "https://$DOMINIO/api/health -> 200"
CODIGO="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$DOMINIO:443:127.0.0.1" "https://$DOMINIO/")"
[[ $CODIGO == 200 ]] || fallar "https://$DOMINIO/ respondió $CODIGO."
ok "https://$DOMINIO/ -> 200"

printf '\n'
ok "Actualización terminada. Los celulares toman la nueva versión al recargar la app."
