#!/usr/bin/env bash
# 01-sistema.sh — Prepara el sistema operativo de la VM (Oracle Cloud, Ubuntu 24.04 ARM).
#
#   Uso (como ubuntu, SIN sudo):  ~/TBC_AQR_Backend/deploy/01-sistema.sh
#
# Qué hace:
#   1. Actualiza paquetes e instala git, nginx, mysql-server, build-essential, python3, certbot,
#      python3-certbot-nginx y netfilter-persistent.
#   2. Instala Node.js 22 LTS desde NodeSource, PM2 global y pm2-logrotate.
#   3. Pone la zona horaria en America/Mexico_City.
#   4. Abre 80 y 443 en iptables (antes del REJECT de la imagen de Oracle) y lo guarda.
#      NO abre 3000 (backend) ni 3306/33060 (MySQL).
# Se puede ejecutar varias veces: cada paso comprueba antes de cambiar.
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
requiere_sudo

# ---------------------------------------------------------------------------
paso "0/6 Comprobando el sistema"
if [[ -r /etc/os-release ]]; then
	# shellcheck disable=SC1091
	. /etc/os-release
	[[ ${VERSION_ID:-} == 24.04 ]] || aviso "Se esperaba Ubuntu 24.04 y es ${PRETTY_NAME:-desconocido}. Continúo, pero no está probado."
fi
[[ "$(uname -m)" == aarch64 ]] || aviso "La arquitectura es $(uname -m), no ARM (aarch64). Continúo."
ok "Usuario: $(id -un); repos esperados en $(dirname "$BACKEND_DIR")"

# apt sin preguntas: needrestart de Ubuntu 24.04 abre un menú si no se le indica el modo.
APT=(sudo env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a apt-get -y
	-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

# ---------------------------------------------------------------------------
paso "1/6 Actualizando paquetes e instalando dependencias del sistema"
# iptables-persistent pregunta si guardar las reglas actuales; se responde "sí" de antemano.
printf '%s\n' \
	'iptables-persistent iptables-persistent/autosave_v4 boolean true' \
	'iptables-persistent iptables-persistent/autosave_v6 boolean true' | sudo debconf-set-selections
"${APT[@]}" update
"${APT[@]}" upgrade
"${APT[@]}" install ca-certificates curl gnupg git nginx mysql-server build-essential python3 \
	certbot python3-certbot-nginx netfilter-persistent iptables-persistent rsync openssl
ok "Paquetes del sistema instalados."

# ---------------------------------------------------------------------------
paso "2/6 Node.js 22 LTS (NodeSource) y PM2"
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
	| sudo gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
	| sudo tee /etc/apt/sources.list.d/nodesource.list >/dev/null
# Prioridad a NodeSource para que apt no elija el nodejs (más viejo) de Ubuntu.
printf 'Package: nodejs\nPin: origin deb.nodesource.com\nPin-Priority: 600\n' \
	| sudo tee /etc/apt/preferences.d/nodesource >/dev/null
"${APT[@]}" update
"${APT[@]}" install nodejs
requiere_node_22
ok "Node $(node -v), npm $(npm -v)"

if command -v pm2 >/dev/null 2>&1; then
	ok "PM2 ya instalado ($(pm2 -v))."
else
	info "Instalando PM2 global ..."
	sudo npm install -g pm2 --no-audit --no-fund
	ok "PM2 $(pm2 -v) instalado."
fi

# pm2-logrotate corre como el usuario actual (sus módulos viven en ~/.pm2).
if grep -q '"name":"pm2-logrotate"' <<<"$(pm2 jlist 2>/dev/null || true)"; then
	ok "pm2-logrotate ya instalado."
else
	info "Instalando pm2-logrotate ..."
	pm2 install pm2-logrotate
fi
pm2 set pm2-logrotate:max_size 10M >/dev/null
pm2 set pm2-logrotate:retain 14 >/dev/null
pm2 set pm2-logrotate:compress true >/dev/null
ok "pm2-logrotate: rota a los 10 MB y guarda 14 archivos comprimidos."

# ---------------------------------------------------------------------------
paso "3/6 Zona horaria $ZONA_HORARIA"
if [[ "$(timedatectl show -p Timezone --value)" == "$ZONA_HORARIA" ]]; then
	ok "Ya estaba en $ZONA_HORARIA."
else
	sudo timedatectl set-timezone "$ZONA_HORARIA"
	ok "Zona horaria cambiada a $ZONA_HORARIA."
fi
# cron toma la zona al arrancar: se reinicia para que el respaldo de las 23:30 sea hora de México.
sudo systemctl restart cron
info "Hora del sistema: $(date '+%Y-%m-%d %H:%M:%S %Z')"
if [[ "$(timedatectl show -p NTPSynchronized --value)" != yes ]]; then
	aviso "El reloj aún no está sincronizado por NTP. Revisa 'timedatectl' en unos minutos."
fi
info "MySQL se reinicia en 02-mysql.sh para que también tome la nueva zona horaria."

# ---------------------------------------------------------------------------
paso "4/6 Firewall de la VM (iptables): abrir 80 y 443"
# La imagen de Oracle trae en INPUT una regla final "REJECT ... icmp-host-prohibited":
# lo que se agregue DESPUÉS de ella nunca se aplica. Por eso se inserta antes.
abrir_puerto() {
	local cmd=$1 puerto=$2 pos_regla pos_reject
	local -a regla=(-p tcp -m state --state NEW -m tcp --dport "$puerto" -j ACCEPT)
	pos_reject="$(sudo "$cmd" -L INPUT --line-numbers -n | awk '$2 == "REJECT" { print $1; exit }')"
	if sudo "$cmd" -C INPUT "${regla[@]}" 2>/dev/null; then
		pos_regla="$(sudo "$cmd" -L INPUT --line-numbers -n \
			| awk -v p="dpt:$puerto" '$2 == "ACCEPT" { for (i = 3; i <= NF; i++) if ($i == p) { print $1; exit } }')"
		if [[ -n $pos_reject && -n $pos_regla && $pos_regla -gt $pos_reject ]]; then
			info "$cmd: la regla del $puerto estaba después del REJECT (no servía); se mueve."
			sudo "$cmd" -D INPUT "${regla[@]}"
		else
			ok "$cmd: $puerto ya abierto."
			return 0
		fi
		pos_reject="$(sudo "$cmd" -L INPUT --line-numbers -n | awk '$2 == "REJECT" { print $1; exit }')"
	fi
	if [[ -n $pos_reject ]]; then
		sudo "$cmd" -I INPUT "$pos_reject" "${regla[@]}"
	else
		sudo "$cmd" -A INPUT "${regla[@]}"
	fi
	ok "$cmd: $puerto abierto."
}

abrir_puerto iptables 80
abrir_puerto iptables 443
# IPv6 solo si la imagen trae reglas ahí (con un REJECT propio).
if [[ -n "$(sudo ip6tables -L INPUT -n 2>/dev/null | awk '$1 == "REJECT"' || true)" ]]; then
	abrir_puerto ip6tables 80
	abrir_puerto ip6tables 443
fi

# Nada debe abrir el backend ni MySQL hacia fuera.
for cmd in iptables ip6tables; do
	PELIGROSAS="$(sudo "$cmd" -S INPUT 2>/dev/null | grep -E -- '--dport (3000|3306|33060)( |$)' | grep -- '-j ACCEPT' || true)"
	if [[ -n $PELIGROSAS ]]; then
		printf '%s\n' "$PELIGROSAS" >&2
		fallar "Hay reglas de $cmd que ABREN 3000/3306/33060 (arriba). Quítalas con:
     sudo $cmd -D INPUT <la regla, sin el '-A INPUT'>   y luego   sudo netfilter-persistent save"
	fi
done
ok "3000, 3306 y 33060 no están abiertos en iptables."

sudo netfilter-persistent save >/dev/null
ok "Reglas guardadas (sobreviven a reinicios)."
info "Reglas actuales de INPUT:"
sudo iptables -L INPUT -n --line-numbers | sed 's/^/      /'

# ---------------------------------------------------------------------------
paso "5/6 Actualizaciones de seguridad automáticas"
if systemctl is-enabled unattended-upgrades >/dev/null 2>&1; then
	ok "unattended-upgrades está activo."
else
	aviso "unattended-upgrades no está activo. Actívalo con: sudo dpkg-reconfigure -plow unattended-upgrades"
fi

# ---------------------------------------------------------------------------
paso "6/6 Listo"
if [[ -f /var/run/reboot-required ]]; then
	aviso "El sistema pide reiniciar (se actualizó el kernel u otra pieza base)."
	info "Reinicia con 'sudo reboot', vuelve a entrar por SSH y sigue con 02-mysql.sh."
fi
cat <<'TXT'

    IMPORTANTE — falta un paso que solo puedes hacer en la consola web de Oracle Cloud:
      Networking › Virtual Cloud Networks › (tu VCN) › Security Lists › Default Security List
      › Add Ingress Rules:
          Source CIDR 0.0.0.0/0, IP Protocol TCP, Destination Port 80
          Source CIDR 0.0.0.0/0, IP Protocol TCP, Destination Port 443
      NO agregues reglas para 3000, 3306 ni 33060.
      (iptables es el firewall DENTRO de la VM; la Security List es el de Oracle, FUERA. Hacen falta los dos.)

    Siguiente paso:  ~/TBC_AQR_Backend/deploy/02-mysql.sh
TXT
