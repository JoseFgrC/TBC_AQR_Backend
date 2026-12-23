#!/usr/bin/env bash
# 02-mysql.sh — Configura MySQL para TBC AQR.
#
#   Uso (como ubuntu, SIN sudo):  ~/TBC_AQR_Backend/deploy/02-mysql.sh
#
# Qué hace:
#   1. Comprueba que MySQL solo escucha en 127.0.0.1 (bind-address).
#   2. Reinicia MySQL si arrancó con otra zona horaria y comprueba que NOW()/CURDATE() = `date`.
#   3. Hace lo mismo que mysql_secure_installation, sin preguntas.
#   4. Carga database/schema.sql SOLO si la base ($DB_NAME, TBC_AQR por defecto) no existe (nunca la recrea).
#   5. Crea aqr_app@localhost con una contraseña generada por openssl y EXACTAMENTE:
#      SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES ON TBC_AQR.*
#      La contraseña se escribe solo en el .env del backend (chmod 600).
#   6. Crea aqr_respaldo@localhost (sin contraseña: entra por auth_socket solo desde el usuario
#      ubuntu) con los permisos mínimos de lectura que necesita mysqldump para 05-respaldo.sh.
#   7. Prueba los permisos: un CALL de solo lectura funciona y un DROP TABLE es rechazado.
# shellcheck source=deploy/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

requiere_no_root
requiere_sudo
requiere_comando mysql mysqladmin mysqldump openssl
[[ -f $BACKEND_DIR/database/schema.sql ]] || fallar "No encuentro $BACKEND_DIR/database/schema.sql."
USUARIO_SO="$(id -un)"
REINICIAR=0

esperar_mysql() {
	local _intento
	for _intento in $(seq 1 30); do
		sudo mysqladmin --protocol=socket ping --silent >/dev/null 2>&1 && return 0
		sleep 1
	done
	fallar "MySQL no responde. Revisa: sudo systemctl status mysql  y  sudo journalctl -u mysql -n 50"
}

sudo systemctl enable --now mysql >/dev/null 2>&1 || fallar "No se pudo iniciar MySQL (sudo systemctl status mysql)."
esperar_mysql

# ---------------------------------------------------------------------------
paso "1/7 MySQL solo debe escuchar en 127.0.0.1"
read -r BIND MYSQLX_BIND < <(mysql_root -e "SELECT @@bind_address, @@mysqlx_bind_address")
info "bind_address=$BIND  mysqlx_bind_address=$MYSQLX_BIND"
if [[ $BIND != 127.0.0.1 || $MYSQLX_BIND != 127.0.0.1 ]]; then
	info "Corrigiendo con /etc/mysql/mysql.conf.d/zz-aqr.cnf (se lee después de mysqld.cnf)."
	printf '[mysqld]\nbind-address = 127.0.0.1\nmysqlx-bind-address = 127.0.0.1\n' \
		| sudo tee /etc/mysql/mysql.conf.d/zz-aqr.cnf >/dev/null
	REINICIAR=1
else
	ok "bind-address = 127.0.0.1 (MySQL no acepta conexiones de fuera de la VM)."
fi

# ---------------------------------------------------------------------------
paso "2/7 Zona horaria de MySQL"
[[ "$(timedatectl show -p Timezone --value)" == "$ZONA_HORARIA" ]] \
	|| fallar "La VM no está en $ZONA_HORARIA. Ejecuta primero deploy/01-sistema.sh."

# mysqld lee la zona del sistema AL ARRANCAR: si arrancó antes del cambio (lo normal en la
# primera instalación), sigue en UTC hasta que se reinicia.
SYS_TZ_MYSQL="$(mysql_root -e "SELECT @@system_time_zone")"
if [[ $SYS_TZ_MYSQL != "$(date +%Z)" ]]; then
	info "MySQL arrancó con zona '$SYS_TZ_MYSQL' y el sistema está en '$(date +%Z)': hay que reiniciarlo."
	REINICIAR=1
fi
if [[ $REINICIAR == 1 ]]; then
	info "Reiniciando MySQL ..."
	sudo systemctl restart mysql
	esperar_mysql
	ok "MySQL reiniciado."
fi

IFS=$'\t' read -r SYS_TZ GLOBAL_TZ AHORA_BD HOY_BD < <(mysql_root -e "SELECT @@system_time_zone, @@global.time_zone, NOW(), CURDATE()")
AHORA_SO="$(date '+%Y-%m-%d %H:%M:%S')"
HOY_SO="$(date +%F)"
info "MySQL:  system_time_zone=$SYS_TZ  time_zone=$GLOBAL_TZ  NOW()=$AHORA_BD  CURDATE()=$HOY_BD"
info "date:   zona=$(date +%Z)  ahora=$AHORA_SO  hoy=$HOY_SO"
[[ $GLOBAL_TZ == SYSTEM ]] \
	|| fallar "@@global.time_zone es '$GLOBAL_TZ' y debe ser SYSTEM. Quita 'default-time-zone' de /etc/mysql/ y reinicia MySQL."
[[ $SYS_TZ == "$(date +%Z)" ]] || fallar "MySQL sigue con zona '$SYS_TZ' y el sistema con '$(date +%Z)'."
[[ $HOY_BD == "$HOY_SO" ]] || fallar "CURDATE() de MySQL ($HOY_BD) no coincide con la fecha del sistema ($HOY_SO)."
DIFERENCIA=$(( $(date -d "$AHORA_BD" +%s) - $(date -d "$AHORA_SO" +%s) ))
(( ${DIFERENCIA#-} <= 5 )) || fallar "NOW() de MySQL ($AHORA_BD) difiere $DIFERENCIA s de la hora del sistema ($AHORA_SO)."
ok "MySQL y el sistema coinciden en zona, fecha y hora."

# ---------------------------------------------------------------------------
paso "3/7 Endurecimiento (equivalente a mysql_secure_installation)"
# root@localhost entra por auth_socket (solo con sudo, sin contraseña): se deja así.
PLUGIN_ROOT="$(mysql_root -e "SELECT plugin FROM mysql.user WHERE User = 'root' AND Host = 'localhost'")"
if [[ $PLUGIN_ROOT == auth_socket ]]; then
	ok "root@localhost usa auth_socket: solo entra quien ya es root en la VM (sudo mysql)."
else
	aviso "root@localhost usa '$PLUGIN_ROOT', no auth_socket. Asegúrate de que tenga una contraseña fuerte."
fi
while read -r cuenta; do
	[[ -n $cuenta ]] || continue
	mysql_root -e "DROP USER $cuenta"
	info "Eliminado $cuenta"
done < <(mysql_root -e "SELECT CONCAT(QUOTE(User), '@', QUOTE(Host)) FROM mysql.user
	WHERE User = '' OR (User = 'root' AND Host NOT IN ('localhost', '127.0.0.1', '::1'))")
ok "Sin usuarios anónimos ni root remoto."
mysql_root -e "DROP DATABASE IF EXISTS test; FLUSH PRIVILEGES"
ok "Sin base de datos 'test'."

# ---------------------------------------------------------------------------
paso "4/7 Base de datos $DB_NAME"
if existe_bd; then
	ok "La base $DB_NAME ya existe: NO se vuelve a cargar schema.sql (sus datos se conservan)."
else
	info "La base $DB_NAME no existe: cargando database/schema.sql como root ..."
	# schema.sql crea TBC_AQR; otra escuela (instancia.env) usa otro nombre: se cambia al cargarlo.
	if ! sed -e "s/^CREATE DATABASE IF NOT EXISTS TBC_AQR /CREATE DATABASE IF NOT EXISTS $DB_NAME /" -e "s/^USE TBC_AQR;/USE $DB_NAME;/" \
		"$BACKEND_DIR/database/schema.sql" | sudo mysql --protocol=socket; then
		fallar "schema.sql falló a la mitad y la base pudo quedar incompleta. Como es nueva y no tiene datos,
   bórrala y vuelve a ejecutar este script:
     sudo mysql -e 'DROP DATABASE $DB_NAME'"
	fi
	ok "schema.sql cargado."
	# La BD es nueva y trae todo schema.sql: sus migraciones ya están incluidas (asegurar_tabla_migraciones).
	BD_RECIEN_CREADA=1
fi
read -r TABLAS RUTINAS < <(mysql_root -e "SELECT
	(SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$DB_NAME' AND TABLE_TYPE = 'BASE TABLE'),
	(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '$DB_NAME')")
(( TABLAS >= 11 && RUTINAS >= 33 )) || fallar "La base $DB_NAME está incompleta: $TABLAS tablas (mín. 11) y $RUTINAS rutinas (mín. 33).
   Si es nueva y está vacía, bórrala (sudo mysql -e 'DROP DATABASE $DB_NAME') y vuelve a ejecutar."
ok "$TABLAS tablas y $RUTINAS procedimientos/funciones."
asegurar_tabla_migraciones

# ---------------------------------------------------------------------------
paso "5/7 Usuario de la aplicación $DB_APP_USER@localhost"
asegurar_env
TMPDIR_MYSQL="$(mktemp -d)"
chmod 700 "$TMPDIR_MYSQL"
trap 'rm -rf "$TMPDIR_MYSQL"' EXIT
CNF="$TMPDIR_MYSQL/aqr_app.cnf"

# Archivo de opciones temporal (600) para no poner la contraseña en la línea de comandos.
escribir_cnf() {
	(umask 077 && printf '[client]\nuser=%s\npassword=%s\nhost=127.0.0.1\nport=3306\n' "$DB_APP_USER" "$1" > "$CNF")
}
puede_entrar() { mysql --defaults-extra-file="$CNF" -N -B -e "SELECT 1" >/dev/null 2>&1; }

EXISTE_USUARIO="$(mysql_root -e "SELECT COUNT(*) FROM mysql.user WHERE User = '$DB_APP_USER' AND Host = 'localhost'")"
PASSWORD_ACTUAL="$(env_get DB_PASSWORD)"
if [[ $EXISTE_USUARIO == 1 && -n $PASSWORD_ACTUAL ]] && { escribir_cnf "$PASSWORD_ACTUAL"; puede_entrar; }; then
	ok "$DB_APP_USER ya existe y la contraseña del .env funciona: no se cambia."
else
	NUEVA="$(generar_password)"
	if [[ $EXISTE_USUARIO == 1 ]]; then
		info "$DB_APP_USER existe pero la contraseña del .env falta o no sirve: se genera una nueva."
		printf "ALTER USER '%s'@'localhost' IDENTIFIED BY '%s';\n" "$DB_APP_USER" "$NUEVA" | sudo mysql --protocol=socket
	else
		info "Creando $DB_APP_USER con contraseña aleatoria (openssl) ..."
		printf "CREATE USER '%s'@'localhost' IDENTIFIED BY '%s';\n" "$DB_APP_USER" "$NUEVA" | sudo mysql --protocol=socket
	fi
	env_set DB_PASSWORD "$NUEVA"
	escribir_cnf "$NUEVA"
	unset NUEVA
	ok "Contraseña guardada solo en $ENV_FILE (chmod 600)."
	if command -v pm2 >/dev/null && pm2 describe "$PM2_APP" >/dev/null 2>&1; then
		aviso "El backend ya estaba corriendo con la contraseña anterior: reinícialo con  pm2 reload $PM2_APP --update-env"
	fi
fi
unset PASSWORD_ACTUAL
env_set DB_HOST 127.0.0.1
env_set DB_PORT 3306
env_set DB_USER "$DB_APP_USER"
env_set DB_NAME "$DB_NAME"

# Permisos exactos: se quita todo y se otorga solo lo necesario (idempotente).
mysql_root -e "REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$DB_APP_USER'@'localhost';
	GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES ON \`$DB_NAME\`.* TO '$DB_APP_USER'@'localhost';
	FLUSH PRIVILEGES"
info "SHOW GRANTS FOR $DB_APP_USER@localhost:"
GRANTS="$(mysql_root -e "SHOW GRANTS FOR '$DB_APP_USER'@'localhost'")"
sed 's/^/      /' <<<"$GRANTS"
[[ "$(wc -l <<<"$GRANTS")" == 2 ]] || fallar "$DB_APP_USER tiene más permisos o roles de los esperados (arriba)."
grep -qx "GRANT USAGE ON \*\.\* TO \`$DB_APP_USER\`@\`localhost\`" <<<"$GRANTS" \
	|| fallar "$DB_APP_USER tiene permisos globales además de USAGE (arriba)."
# Orden de columnas de mysql.db: Select Insert Update Delete Create Drop Grant References Index Alter
# Create_tmp_table Lock_tables Create_view Show_view Create_routine Alter_routine Execute Event Trigger
PERMISOS_DB="$(mysql_root -e "SELECT CONCAT(Select_priv, Insert_priv, Update_priv, Delete_priv, Create_priv, Drop_priv,
	Grant_priv, References_priv, Index_priv, Alter_priv, Create_tmp_table_priv, Lock_tables_priv, Create_view_priv,
	Show_view_priv, Create_routine_priv, Alter_routine_priv, Execute_priv, Event_priv, Trigger_priv)
	FROM mysql.db WHERE User = '$DB_APP_USER' AND Host = 'localhost' AND Db = '$DB_NAME'")"
[[ $PERMISOS_DB == YYYYNNNNNNYNNNNNYNN ]] \
	|| fallar "Los permisos de $DB_APP_USER sobre $DB_NAME no son exactamente SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES ($PERMISOS_DB)."
ok "$DB_APP_USER tiene exactamente: SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES ON $DB_NAME.*"

# ---------------------------------------------------------------------------
paso "6/7 Usuario de respaldos $DB_RESPALDO_USER@localhost (sin contraseña, solo desde '$USUARIO_SO')"
mysql_root -e "CREATE USER IF NOT EXISTS '$DB_RESPALDO_USER'@'localhost' IDENTIFIED WITH auth_socket AS '$USUARIO_SO';
	ALTER USER '$DB_RESPALDO_USER'@'localhost' IDENTIFIED WITH auth_socket AS '$USUARIO_SO';
	REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$DB_RESPALDO_USER'@'localhost';
	GRANT SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES ON \`$DB_NAME\`.* TO '$DB_RESPALDO_USER'@'localhost';
	GRANT SHOW_ROUTINE ON *.* TO '$DB_RESPALDO_USER'@'localhost';
	FLUSH PRIVILEGES"
mysqldump --protocol=socket -u "$DB_RESPALDO_USER" --no-data --single-transaction --routines --triggers --events \
	--no-tablespaces --set-gtid-purged=OFF "$DB_NAME" >/dev/null \
	|| fallar "mysqldump de prueba con $DB_RESPALDO_USER falló (revisa el mensaje de arriba)."
ok "$DB_RESPALDO_USER puede hacer el respaldo (solo lectura) y solo se conecta desde el usuario '$USUARIO_SO' de la VM."

# ---------------------------------------------------------------------------
paso "7/7 Probando los permisos de $DB_APP_USER"
mysql --defaults-extra-file="$CNF" -N -B "$DB_NAME" -e "CALL sp_obtener_horarios()" >/dev/null \
	|| fallar "$DB_APP_USER no pudo ejecutar CALL sp_obtener_horarios()."
ok "CALL sp_obtener_horarios() (solo lectura): funciona."
# Sobre una tabla que NO existe: sin permiso, MySQL responde 1142 (denegado) antes de buscarla;
# si tuviera permiso, respondería 1051 (no existe). Así la prueba nunca borra nada.
if SALIDA="$(mysql --defaults-extra-file="$CNF" -N -B "$DB_NAME" -e "DROP TABLE aqr_prueba_permisos_no_existe" 2>&1)"; then
	fallar "¡El DROP TABLE NO falló! $DB_APP_USER tiene permisos de más."
fi
grep -q 'ERROR 1142' <<<"$SALIDA" || fallar "DROP TABLE falló, pero no por falta de permiso: $SALIDA"
ok "DROP TABLE: rechazado (ERROR 1142, sin permiso)."
if SALIDA="$(mysql --defaults-extra-file="$CNF" -N -B -e "SELECT COUNT(*) FROM mysql.user" 2>&1)"; then
	fallar "$DB_APP_USER puede leer mysql.user."
fi
ok "Leer mysql.user: rechazado."

printf '\n'
ok "MySQL listo. Siguiente paso:  ~/TBC_AQR_Backend/deploy/03-backend.sh <dominio>"
