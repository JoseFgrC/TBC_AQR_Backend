# Despliegue de TBC AQR en Oracle Cloud

Scripts para instalar el sistema en una VM de Oracle Cloud (Ubuntu 24.04 ARM, usuario `ubuntu`)
con MySQL local, el backend en PM2, Nginx sirviendo el frontend y HTTPS con Let's Encrypt.

**Ningún script contiene secretos** (el repositorio es público). Las contraseñas se generan con
`openssl` o se piden con `read -s` al ejecutar, y se guardan **solo** en
`/home/ubuntu/TBC_AQR_Backend/.env` (permisos `600`).

Todos los scripts usan `set -Eeuo pipefail`, explican cada paso, se detienen con un mensaje claro
si algo falla y **se pueden ejecutar varias veces** sin romper nada.

| Archivo | Dónde se ejecuta | Qué hace |
|---|---|---|
| `01-sistema.sh` | VM | Paquetes, Node 22, PM2 + logrotate, zona horaria, iptables 80/443 |
| `02-mysql.sh` | VM | bind-address, zona horaria de MySQL, endurecimiento, `schema.sql`, usuarios `aqr_app` y `aqr_respaldo` |
| `03-backend.sh <dominio>` | VM | `npm ci`, `.env`, `uploads/`, PM2 y arranque automático, health check |
| `04-frontend-nginx.sh <dominio> [correo]` | VM | Build del frontend, `/var/www/aqr`, Nginx, certificado HTTPS |
| `05-respaldo.sh [--instalar-cron]` | VM | Respaldo de la BD y las fotos (14 días); cron diario a las 23:30 y limpieza de datos diaria a las 4:00 |
| `limpieza-datos.sh [--simular]` | VM | Conservación de datos del aviso de privacidad: respalda y borra lo vencido de las bajas (sección 6d) |
| `restaurar.sh [--produccion] <respaldo>` | VM | Prueba de restauración en una base aparte, o restauración real |
| `actualizar.sh [--forzar]` | VM | `git pull`, respaldo, migraciones, reinicio y publicación del frontend |
| `instancia.env.example` | VM | Parámetros de otra escuela en el mismo servidor (sección 8b) |
| `traer-respaldos.sh <usuario@servidor>` | **laptop** | Copia los respaldos del servidor a la laptop (sección 6b) |
| `verificar-seguridad.sh <dominio>` | **Tu laptop** | Pruebas de seguridad contra el servidor real (OK/FALLA/AVISO) |
| `lib.sh` | — | Funciones comunes (no se ejecuta sola) |
| `PRODUCCION.md` | — | Lista paso a paso para el día de la subida (VM nueva o servidor existente) |
| `../ecosystem.config.cjs` | — | Configuración de PM2 (1 proceso, `NODE_ENV=production`, `TZ`) |

---

## 0. Antes de empezar (en tu laptop)

1. **Sube estos cambios a la rama que vas a clonar en la VM.** Hoy están en `JoseFgr-dev`. Fusiónala
   en `main` y haz push, o clona en la VM con `-b JoseFgr-dev`.
2. **Revisa los pendientes de código de `AUDITORIA.md`.** Estos scripts no corrigen el código.
   La sección 10 dice qué quedó corregido en el código y qué sigue pendiente.
3. `AUDITORIA.md` **no debe subirse** al repositorio público.

## 1. Consola de Oracle Cloud (a mano)

1. **Crear la instancia:** *Compute › Instances › Create instance*.
   - Image: **Canonical Ubuntu 24.04** (aarch64). Shape: **VM.Standard.A1.Flex** (Ampere ARM).
     Tamaño: **1 OCPU y 3 GB** para una escuela (ver la sección 6c: con más memoria, en vacaciones la VM
     podría parecer inactiva y Oracle la reclamaría).
   - Agrega tu llave SSH pública.
2. **IP pública fija:** *Networking › IP Management › Reserved Public IPs* → reserva una y asígnala a
   la VNIC de la instancia. Así la IP no cambia si la VM se reinicia o se detiene.
3. **Abrir 80 y 443** en el firewall de Oracle: *Networking › Virtual Cloud Networks › (tu VCN) ›
   Security Lists › Default Security List › Add Ingress Rules*:

   | Source CIDR | IP Protocol | Destination Port |
   |---|---|---|
   | `0.0.0.0/0` | TCP | `80` |
   | `0.0.0.0/0` | TCP | `443` |

   **No** agregues reglas para 3000, 3306 ni 33060. La regla del 22 (SSH) ya viene; si quieres,
   restríngela a la IP de tu casa.
   *(Hay dos firewalls: la Security List, fuera de la VM, y iptables, dentro. `01-sistema.sh` abre
   iptables; la Security List se abre aquí.)*

## 2. DuckDNS (a mano)

1. Entra a <https://www.duckdns.org>, crea el subdominio (por ejemplo, `tbc-aqr`) y en *current ip*
   pon la **IP pública reservada** de la VM → *update ip*.
2. Comprueba desde tu laptop: `getent hosts tbc-aqr.duckdns.org` debe mostrar esa IP.
3. El *token* de DuckDNS es secreto: no lo pongas en el repo. Con IP reservada no necesitas el
   actualizador automático de DuckDNS.

## 3. Bots de Telegram: uno de producción y otro de pruebas

Usa **dos bots distintos**:
- Un token solo admite **un** proceso escuchando (*polling*). Si la VM y tu laptop usan el mismo,
  se pelean (`409 Conflict`) y los mensajes se pierden.
- Así nunca se manda un aviso a un padre real desde tu entorno de desarrollo.

En Telegram, con **@BotFather**:
1. `/newbot` → nombre `TBC AQR Pruebas` → usuario, por ejemplo, `tbc_aqr_pruebas_bot`. Guarda el
   token **solo** en el `.env` de tu laptop (`TELEGRAM_BOT_TOKEN=`).
2. `/newbot` → nombre de producción (el que verán los padres). Ese token **solo** se escribe cuando
   `03-backend.sh` lo pida en la VM.
3. En **los dos** bots: `/setjoingroups` → **Disable**. Así nadie puede meter el bot a un grupo:
   los códigos de recuperación y los avisos son privados (el backend, además, ignora `/start` fuera de los chats privados).
4. Si un token se filtra: `/revoke` en @BotFather, y luego pon el nuevo en el `.env` y haz
   `pm2 reload aqr-api --update-env`.

Para pruebas en tu laptop, el bot de pruebas va en el `.env` local. Para probar con padres
"de mentira", vincula tu propio Telegram como tutor de un alumno de prueba.

### 3.1 Correo para recuperar la contraseña (opcional, gratis)

Con SMTP configurado, "¿Olvidaste tu contraseña?" ofrece **"Enviar código a mi correo"** (cualquier
cuenta activa). Sin SMTP esa opción no aparece y lo demás funciona igual. `03-backend.sh` deja las
variables vacías en el `.env`; llénalas a mano en la VM (`nano ~/TBC_AQR_Backend/.env`):

| Variable | Gmail (gratis) |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `465` |
| `SMTP_USER` | la cuenta de Gmail de la escuela, completa |
| `SMTP_PASS` | una **contraseña de aplicación** de 16 letras (no la contraseña normal) |
| `SMTP_FROM` | `<nombre corto de la escuela> <esa-cuenta@gmail.com>` |

Contraseña de aplicación: en la cuenta de Google, activa la **verificación en 2 pasos** y luego
*Seguridad → Contraseñas de aplicaciones* → crea una para "TBC AQR" y cópiala sin espacios. Después:
`pm2 reload aqr-api --update-env`. Para probar: en el login, "¿Olvidaste tu contraseña?" con tu correo.
Si se filtra, bórrala en la misma pantalla de Google y crea otra.
El nombre de la escuela que aparece en los correos, los PDF, las credenciales y Telegram ya no va en el
`.env` (`SCHOOL_NAME` dejó de usarse): se edita en el panel, *Datos de la escuela*.

## 4. Instalación en la VM, en este orden

```bash
ssh ubuntu@<IP-publica>

git clone https://github.com/JoseFgrC/TBC_AQR_Backend.git  ~/TBC_AQR_Backend
git clone https://github.com/JoseFgrC/TBC_AQR_Frontend.git ~/TBC_AQR_Frontend
#  (agrega  -b JoseFgr-dev  a los dos si aún no fusionaste en main)

~/TBC_AQR_Backend/deploy/01-sistema.sh
#  Si al final dice que el sistema pide reiniciar:  sudo reboot  y vuelve a entrar por SSH.

~/TBC_AQR_Backend/deploy/02-mysql.sh
~/TBC_AQR_Backend/deploy/03-backend.sh tbc-aqr.duckdns.org
#  Pide el token del bot de PRODUCCIÓN (oculto y obligatorio). El nombre de la escuela se edita en el panel.
#  Te muestra el comando sudo de "pm2 startup" y pregunta si lo ejecuta.

# Crear la directora (una sola vez); pide la contraseña dos veces sin mostrarla:
cd ~/TBC_AQR_Backend
npm run crear-admin -- "Nombre de la Directora" directora@escuela.com

~/TBC_AQR_Backend/deploy/04-frontend-nginx.sh tbc-aqr.duckdns.org tu-correo@ejemplo.com
#  Para ensayar sin gastar el límite de Let's Encrypt:  CERTBOT_STAGING=1 .../04-frontend-nginx.sh ...
#  (después borra ese certificado de prueba con  sudo certbot delete  y repite sin la variable).

~/TBC_AQR_Backend/deploy/05-respaldo.sh --instalar-cron
#  Hace el primer respaldo y lo programa diario a las 23:30.
```

Luego, en el navegador:
1. Abre `https://tbc-aqr.duckdns.org`, entra como directora y revisa el horario (**Horarios**).
2. En **Cuentas**, crea una cuenta de escaner **de prueba** (para el paso 5) y vincula tu Telegram
   (**Mi cuenta**) para poder recuperar la contraseña.
3. En el celular de la entrada: abre la página, *Agregar a pantalla de inicio* y permite la cámara.

### Usuarios de MySQL que crea `02-mysql.sh`

Se revisó el 2026-12-21 y no hubo que cambiar los scripts (de las credenciales, `03-backend.sh` solo escribe `DB_USER` y `DB_NAME` en el `.env`):

| Usuario | Permisos | Cómo entra |
|---|---|---|
| `aqr_app` (el backend) | `SELECT, INSERT, UPDATE, DELETE, EXECUTE, CREATE TEMPORARY TABLES` **solo sobre `TBC_AQR.*`** | Contraseña al azar guardada en el `.env` |
| `aqr_respaldo` (respaldo diario) | `SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES` sobre `TBC_AQR.*`, más `SHOW_ROUTINE` global | Sin contraseña (`auth_socket`), solo desde el usuario de la VM que corre el script (`ubuntu`) |

- El script falla si `aqr_app` tiene cualquier otro permiso o rol (revisa `SHOW GRANTS` y `mysql.db`).
- También comprueba que `DROP TABLE` y leer `mysql.user` den error.
- `SHOW_ROUTINE` es de solo lectura. MySQL 8 lo exige para que `mysqldump --routines` incluya los `sp_*`; no existe un permiso equivalente limitado a una sola base.

## 5. Verificación de seguridad (desde tu laptop)

```bash
cd ~/Documentos/TBC_AQR_Backend
deploy/verificar-seguridad.sh tbc-aqr.duckdns.org
```

Pide el correo y la contraseña de la cuenta de escaner de prueba y, opcionalmente, los de la
directora (solo para la prueba de subida de una "foto" que no es imagen). **No modifica datos**:
usa ids que no existen y cuerpos vacíos. Tarda unos 4 minutos. La prueba final (429) bloquea el
login **desde tu red** unos 15 minutos: no la ejecutes desde la red de la escuela en horario de clases.

Todo debe salir **OK**. Los **AVISO** esperables mientras no se corrija el código:
- *"HTML disfrazado de image/png pasó el filtro"* → AUDITORIA.md **M3**.
- Algunos *"429 (límite de 10/15 min)"* en las rutas de contraseña: ese límite responde antes de
  revisar el token. Esas rutas también están cubiertas por `test/autorizacion.test.js`.

## 6. Probar una restauración (hazlo al menos una vez)

```bash
ls -lt ~/respaldos | head            # elige el respaldo más reciente
~/TBC_AQR_Backend/deploy/restaurar.sh ~/respaldos/aqr-bd-AAAAMMDD-HHMMSS.sql.gz ~/respaldos/aqr-uploads-AAAAMMDD-HHMMSS.tar.gz
```

Carga el respaldo en una base **aparte** (`TBC_AQR_prueba_restauracion`) y compara las filas por
tabla y los procedimientos con la base real. Prueba un procedimiento, cuenta las fotos y borra la
base de prueba (`--conservar` para dejarla y revisarla). **Producción no se toca.** Debe terminar en
`PRUEBA DE RESTAURACIÓN CORRECTA`.

Restauración real (solo si se perdieron datos): `restaurar.sh --produccion <bd> [fotos]`. Pide
escribir `RESTAURAR TBC_AQR`, respalda antes el estado actual y detiene y vuelve a arrancar el backend.

**Copias fuera de la VM.** Los respaldos viven en la misma VM; si se pierde la VM, se pierden con
ella. Al menos una vez por semana, desde tu laptop:

```bash
rsync -av --chmod=go-rwx ubuntu@<IP-publica>:respaldos/ ~/respaldos-aqr/
```

Guárdalos cifrados (contienen datos de menores).

## 6b. Respaldos fuera del servidor (desde tu laptop)

`05-respaldo.sh` deja los respaldos **en la misma VM**: si Oracle la detiene o la borra, se pierden con ella.
Tráelos a tu laptop **cada semana y antes de cada actualización**:

```bash
~/Documentos/TBC_AQR_Backend/deploy/traer-respaldos.sh ubuntu@<tu-dominio>               # trae ~/respaldos
~/Documentos/TBC_AQR_Backend/deploy/traer-respaldos.sh ubuntu@<tu-dominio> respaldos-escuela2   # otra escuela
```

- Usa la misma llave SSH con la que entras al servidor (o un alias de `~/.ssh/config`); el servidor va como
  parámetro, el script no tiene ninguna IP ni dominio escrito.
- Copia solo los respaldos nuevos a `~/Documentos/TBC_AQR_respaldos/servidor/` (permisos 600), comprueba
  cada uno con `gzip -t` (uno dañado se aparta en `cuarentena/` y el script termina con error), conserva en
  la laptop los 30 más recientes de cada tipo y muestra un resumen.
- **Nunca borra nada en el servidor.** Cambia la carpeta con `DESTINO=...` o cuántos guardar con `CONSERVAR=...`.
- Probado sin servidor con `~/Documentos/TBC_AQR_pruebas-e2e/probar-traer-respaldos.sh`.

**Restaurar uno de esos respaldos** (por ejemplo, en una VM nueva después de instalar con la sección 4):

```bash
# 1. Súbelo a la VM
scp ~/Documentos/TBC_AQR_respaldos/servidor/aqr-bd-AAAAMMDD-HHMMSS.sql.gz \
    ~/Documentos/TBC_AQR_respaldos/servidor/aqr-uploads-AAAAMMDD-HHMMSS.tar.gz ubuntu@<tu-dominio>:~/respaldos/
# 2. En la VM: primero la prueba (no toca producción) y luego la restauración real
ssh ubuntu@<tu-dominio>
~/TBC_AQR_Backend/deploy/restaurar.sh ~/respaldos/aqr-bd-AAAAMMDD-HHMMSS.sql.gz ~/respaldos/aqr-uploads-AAAAMMDD-HHMMSS.tar.gz
~/TBC_AQR_Backend/deploy/restaurar.sh --produccion ~/respaldos/aqr-bd-AAAAMMDD-HHMMSS.sql.gz ~/respaldos/aqr-uploads-AAAAMMDD-HHMMSS.tar.gz
```

## 6d. Conservación de datos (lo que promete el aviso de privacidad)

`limpieza-datos.sh` corre solo cada día a las 4:00 (lo programa `05-respaldo.sh --instalar-cron`), para que ningún plazo se
pase más de un día. De los alumnos
dados de baja o egresados (nunca de los activos) borra:

- a los **30 días** de la baja: su foto, su cuenta del portal y el vínculo con sus tutores (el tutor que se queda sin alumnos
  se borra; uno con otros hijos activos conserva su Telegram);
- al **año** de la baja: su asistencia, sus calificaciones (con su historial) y al alumno.

Primero revisa si hay algo vencido; si no, termina sin respaldar ni borrar ("Nada vencido hoy"). Si hay, antes de borrar
hace un respaldo de la BD y de las fotos locales (`aqr-bd-...-antes-de-limpieza.sql.gz` en `~/respaldos`); si cualquier
parte del respaldo falla, no borra nada. Las fotos se guardan en `uploads/` del servidor y entran en ese respaldo (Cloudinary es opcional y está desactivado; si se activara con `FOTOS_CLOUDINARY=true`, sus fotos no entrarían en ningún respaldo). Si hay fotos que borrar y no existe la carpeta de fotos (`UPLOADS_DIR` mal configurado), se detiene con un `ERROR` antes de respaldar o borrar. Cada alumno se borra en su propia transacción y se vuelve a revisar justo antes (si lo reactivaron, se omite). El log
(ids y conteos, sin nombres) queda en `~/respaldos/limpieza.log`. Si una foto no se pudo borrar (Cloudinary caído, permisos),
el log dice `ERROR: no se pudo borrar la foto de los alumnos ...` y el script termina con error: bórrala a mano, porque su
URL ya no está en la BD y la siguiente corrida no la vuelve a intentar. Toda falla deja una línea con `ERROR` en el log; si
falla a la mitad, el log ya tiene el plan y dice lo que alcanzó a borrar.

```bash
~/TBC_AQR_Backend/deploy/limpieza-datos.sh --simular   # qué borraría hoy, sin tocar nada (también queda en el log)
~/TBC_AQR_Backend/deploy/limpieza-datos.sh             # respaldar y borrar ahora
```

**Egreso.** Quien termina el 6° semestre se da de baja en *Alumnos* eligiendo el motivo *Terminó el 6° semestre (egresó)*: en
la lista aparece como "Egresó" y sigue los mismos plazos. Si un alumno regresa, reactívalo antes de los 30 días.
Las bajas sin fecha (de antes de diciembre de 2026) no se tocan: la simulación las avisa para revisarlas a mano.

## 6c. Tamaño de la VM (y las vacaciones)

Oracle puede **reclamar una VM Always Free inactiva**: si durante 7 días el CPU (percentil 95), la red y la
**memoria** quedan por debajo del 20 %. En vacaciones el CPU y la red serán casi cero, así que lo que la
mantiene viva es que la memoria usada quede **arriba del 20 %**. No agregues procesos que gasten CPU o
memoria a propósito: el tamaño correcto de la VM basta.

Memoria en reposo medida en local el 2026-12-23 (sin peticiones):

| Proceso | Memoria (RSS) |
|---|---|
| Backend (Node, `NODE_ENV=production`) | 128 MB, estable |
| MySQL 8.0 | 577 MB (después de usarse; recién arrancado suele andar en ~400 MB) |
| PM2 (su proceso) | ~50–60 MB (estimado; no se midió en local) |
| Nginx | ~10–15 MB (estimado) |
| Ubuntu + agente de Oracle | ~350–450 MB (estimado) |
| **Total** | **~1.0–1.2 GB** |

- **Recomendación: 1 OCPU / 3 GB para una escuela.** En reposo usa ~35–40 % de la memoria (arriba del 20 %)
  y aguanta la carga de una escuela de ~300 alumnos (en la prueba de capacidad el backend llegó a ~350 MB).
  Con 6 GB y una sola escuela quedaría en ~17–20 %: en vacaciones podría parecer inactiva. Con 2 o 3
  escuelas en la misma VM (sección 8b), 6 GB está bien.
- Para cambiarla: *Compute › Instances › (la VM) › Edit › Edit shape*: OCPU 1 y memoria 3 GB (se reinicia la VM;
  hazlo fuera del horario de clases y después de `traer-respaldos.sh`).
- **Revisar la métrica de 7 días:** *Compute › Instances › (la VM) › Metrics*, gráfica **Memory Utilization**
  (o *Observability › Monitoring › Metrics Explorer*: espacio `oci_computeagent`, métrica `MemoryUtilization`,
  estadística `Mean`, intervalo 1 h, últimos 7 días). Necesita el plugin *Compute Instance Monitoring* del
  agente de Oracle activo (pestaña *Oracle Cloud Agent* de la instancia). Revisa también `CpuUtilization`.
- **Si llega el correo de "idle" (instancia inactiva):**
  1. Corre `traer-respaldos.sh` de inmediato.
  2. Revisa *Memory Utilization*: si está abajo del 20 %, baja la memoria de la VM (Edit shape) a 3 GB.
  3. Si Oracle ya la detuvo: *Compute › Instances › (la VM) › Start*; comprueba `https://<dominio>/api/health`
     y que PM2 arrancó (`pm2 status`).
  4. Si la borraron: crea otra VM, instala con la sección 4 y restaura el respaldo más reciente (6b).
  No actives *Pay As You Go* ni agregues una tarjeta sin decidirlo antes (costo $0).

## 7. Actualizaciones

Antes de actualizar, desde tu laptop: `deploy/traer-respaldos.sh ubuntu@<tu-dominio>` (sección 6b).

Desde 2026-12-29 el backend **no arranca en producción** si al `.env` le falta `JWT_SECRET`, `DB_USER` (no root),
`DB_PASSWORD`, `PUBLIC_URL` (https), `ALLOWED_ORIGINS` o `TELEGRAM_BOT_TOKEN`. `actualizar.sh` lo revisa antes de
respaldar o migrar, pero la primera vez corre la versión anterior del script: revísalo tú antes (solo cuenta, sin
mostrar valores; debe decir 6):

```bash
grep -cE '^(JWT_SECRET|DB_USER|DB_PASSWORD|PUBLIC_URL|ALLOWED_ORIGINS|TELEGRAM_BOT_TOKEN)=.+' ~/TBC_AQR_Backend/.env
```

```bash
~/TBC_AQR_Backend/deploy/actualizar.sh
```

Revisa que los repos no tengan cambios locales, respalda, hace `git pull --ff-only`, ejecuta
`npm ci`, aplica las migraciones nuevas, reinicia con PM2, publica el frontend y comprueba el health
check por HTTPS. Si cambió `deploy/04-frontend-nginx.sh`, te avisa para volver a ejecutarlo.

### Migraciones
- Van en `database/migraciones/AAAA-MM-DD_descripcion.sql` y se aplican en orden alfabético
  (= por fecha), con root, una sola vez. Quedan registradas en la tabla `schema_migraciones`.
- Si una falla, el script se detiene y te dice qué respaldo restaurar (MySQL no deshace los `ALTER`).
- Cuando una migración se incorpora a `schema.sql`, agrega en su cabecera la línea
  `Incluye database/migraciones/<archivo>.sql`: así una base creada desde `schema.sql` la marca como
  ya aplicada y no la vuelve a ejecutar.
- `database/migraciones/` está versionada: lo que subas ahí llega a la VM con `actualizar.sh`.
- Si la tabla `schema_migraciones` no existe todavía (BD creada con un `schema.sql` anterior), una
  migración solo se da por incluida si su primera tabla (`CREATE TABLE`) ya existe; si no, se ejecuta.
  (2026-12-21: antes se marcaba `2026-12-20_calificaciones.sql` como incluida sin ejecutarla y
  Calificaciones respondía "Algo salió mal".)
- `2026-12-21_sesiones_y_bajas.sql` agrega `admins.token_version`/`ultimo_acceso` y `alumnos.baja_en`
  y se puede correr más de una vez.
- `2026-12-22_grupos.sql` crea el catálogo `grupos` (uno por grado, 1° a 6°, sin letra) y llena
  `alumnos.id_grupo` y `materia_grupos.id_grupo` a partir de los textos de grado ("1", "1°", "1ro", "1A"
  y "1er A" pasan a 1°; "3ro" pasa a 3°; la letra se ignora). No borra ni cambia
  alumnos, asistencias ni calificaciones. Los textos que no entiende quedan en `grupos_migracion_pendientes`
  (esos alumnos aparecen como "Sin grupo" en el panel). Se puede correr más de una vez.
- `2026-12-22_portal_alumno.sql` crea `alumno_cuentas` (cuentas del portal del alumno, separadas de
  `admins`) y cambia `sp_registrar_asistencia` para que la salida anticipada se confirme en el escáner
  (recibe un tercer parámetro). No cambia datos. Se puede correr más de una vez. El backend anterior no
  funciona con la BD migrada (el SP pide 3 parámetros): para volver atrás, código anterior **y** respaldo.

- `2026-12-23_escuela_y_cuentas.sql` crea la tabla `escuela` (precargada con el nombre del
  Telebachillerato; la directora la ajusta en *Datos de la escuela*), agrega `admins.debe_cambiar_password`
  (contraseñas temporales) y actualiza 4 procedimientos de `admins`. No cambia datos. Se puede correr más
  de una vez. Después de aplicarla, `SCHOOL_NAME` del `.env` ya no se usa (puedes borrarlo).

- `2026-12-30_semestres.sql`: "Ciclo" pasa a llamarse Semestre (la tabla sigue siendo `ciclos`, con `fecha_inicio`,
  `fecha_fin` y `estado`: actual, próximo o terminado; un solo actual garantizado por un índice único). Crea `ciclo_materias`
  (materias por grupo EN CADA semestre), copia ahí `materia_grupos` para cada semestre existente y borra `materia_grupos`
  solo si la copia quedó completa. El semestre más reciente queda como actual. No cambia calificaciones ni historial. Se puede
  correr más de una vez. Para volver atrás: código anterior **y** respaldo.

- `2026-12-31_conservacion.sql`: agrega `alumnos.motivo_baja` (`baja` o `egreso`; las bajas que ya había quedan como `baja`)
  y actualiza `sp_listar_alumnos`. No borra nada (la limpieza la hace `limpieza-datos.sh`, sección 6d). Se puede correr más
  de una vez. Para volver atrás: código anterior (la columna sobrante no estorba).

- `2026-12-31_inscripciones.sql`: crea `inscripciones` (en qué grupo estuvo cada alumno en cada semestre) para que boletas,
  reportes, PDF, captura y portal de un semestre pasado usen el grupo de ESE semestre. La llena con el grupo en el que se le
  calificó en cada semestre y, en el actual y los próximos, con el grupo de hoy de los activos; al final muestra
  `inscripciones_pendientes_de_revisar` (debe ser 0). Actualiza 11 procedimientos (`sp_mover_alumnos` recibe un tercer
  parámetro). No cambia calificaciones, asistencias ni alumnos. Se puede correr más de una vez. Para volver atrás: código
  anterior **y** respaldo.

#### Portal del alumno: variable `ALUMNO_QR_SECRET`

Firma el QR del celular del alumno (cambia cada 30 s). `03-backend.sh` la genera si falta; en un
servidor ya instalado (y en tu `.env` local) agrégala tú, **distinta** de `JWT_SECRET`:

```bash
cd ~/TBC_AQR_Backend
grep -q '^ALUMNO_QR_SECRET=.' .env || echo "ALUMNO_QR_SECRET=$(openssl rand -base64 48 | tr -d '\n')" >> .env
pm2 restart aqr-api --update-env
```

Sin ella el portal funciona, pero la credencial del celular dice "Usa tu credencial impresa" y el escáner
rechaza los QR del celular. Cambiarla solo invalida los QR que están en pantalla (duran 30 s), no las sesiones.

#### Comprobar `2026-12-22_grupos.sql` en el servidor

Antes de `actualizar.sh` (solo lectura), anota los conteos:

```bash
sudo mysql TBC_AQR -e "SELECT (SELECT COUNT(*) FROM alumnos) alumnos, (SELECT COUNT(*) FROM asistencias) asistencias,
  (SELECT COUNT(*) FROM calificaciones) calificaciones, (SELECT COUNT(*) FROM padres) tutores;
  SELECT grado, COUNT(*) FROM alumnos GROUP BY grado;"
```

Después de `actualizar.sh` (que respalda y migra), los conteos deben ser **iguales**, y además:

```bash
sudo mysql TBC_AQR -e "SELECT g.nombre, g.activo, COUNT(a.id) alumnos FROM grupos g LEFT JOIN alumnos a ON a.id_grupo = g.id GROUP BY g.id;
  SELECT * FROM grupos_migracion_pendientes;
  SELECT COUNT(*) sin_grupo FROM alumnos WHERE id_grupo IS NULL;"
```

- Si `grupos_migracion_pendientes` tiene filas, crea esos grupos en **Grupos** y asígnalos en
  **Alumnos › (alumno) › Grupo**. Las materias que tenían ese texto se asignan otra vez en
  Calificaciones › Materias y ciclos.
- Para volver atrás: regresa el código a la versión anterior **y** restaura la BD con
  `deploy/restaurar.sh --produccion <respaldo antes-de-actualizar>`. Los procedimientos cambiaron de
  parámetros (ahora reciben `id_grupo`), así que el backend anterior no funciona con la BD migrada.
  La columna `alumnos.grado` se conserva sincronizada para facilitar ese regreso y las consultas a mano.
- Cambio de ciclo: "Promover grupo" mueve a los alumnos al grupo nuevo, y los reportes por grupo los
  muestran en su grupo **actual**. Descarga los reportes de calificaciones y asistencia del ciclo que
  termina **antes** de promover.

## 8. Lista de verificación final

- [ ] Security List de Oracle: solo 22, 80 y 443 abiertos.
- [ ] `getent hosts <dominio>` devuelve la IP reservada de la VM.
- [ ] `timedatectl` → `Time zone: America/Mexico_City`; `sudo mysql -e "SELECT NOW()"` = `date`.
- [ ] `curl -s http://127.0.0.1:3000/api/health` en la VM → `"status":"ok"` (este health check también compara la fecha de MySQL con la de Node).
- [ ] `pm2 status` → `aqr-api` *online*; `systemctl is-enabled pm2-ubuntu` → `enabled`.
- [ ] `sudo reboot` y, al volver, el sitio funciona solo (PM2, MySQL y Nginx arrancan solos).
- [ ] `ls -l ~/TBC_AQR_Backend/.env` → `-rw-------`.
- [ ] `https://<dominio>` abre con candado; `http://` redirige a `https://`.
- [ ] `verificar-seguridad.sh` sin **FALLA**.
- [ ] La cámara funciona en el celular de la entrada; un QR registra la entrada y llega el aviso de Telegram.
- [ ] Una foto de celular (más de 1 MB) se sube bien desde el panel.
- [ ] Credencial en PDF descargada e impresa a tamaño real.
- [ ] `crontab -l` muestra el respaldo de las 23:30; `ls ~/respaldos` tiene archivos.
- [ ] `restaurar.sh` (modo prueba) termina en `PRUEBA DE RESTAURACIÓN CORRECTA`.
- [ ] Copia de `~/respaldos` fuera de la VM.
- [ ] `sudo certbot renew --dry-run` sin errores.
- [ ] La directora vinculó su Telegram (recuperación de contraseña).

## 8b. Instalar otra escuela (en el mismo servidor)

Cada escuela es una **instancia** independiente: su propia copia del código, su `.env` (secretos propios),
su base de datos y su usuario de MySQL, su proceso de PM2 y puerto, su sitio de Nginx con su dominio o
subdominio, su bot de Telegram y sus respaldos. Nada se comparte salvo el servidor, MySQL, Node y Nginx.
La primera escuela no cambia: usa los valores por defecto (`aqr`, `TBC_AQR`, `aqr_app`, `3000`, `aqr-api`).

1. **DNS y bot.** Crea el subdominio (otro dominio de DuckDNS apuntando a la misma IP) y un bot nuevo con
   @BotFather para esa escuela (un token solo lo puede escuchar un proceso).
2. **Código en otra carpeta**, con su propio frontend al lado:
   ```bash
   mkdir -p ~/escuela2 && cd ~/escuela2
   git clone https://github.com/JoseFgrC/TBC_AQR_Backend.git && git clone https://github.com/JoseFgrC/TBC_AQR_Frontend.git
   cp TBC_AQR_Backend/deploy/instancia.env.example TBC_AQR_Backend/instancia.env
   nano TBC_AQR_Backend/instancia.env   # INSTANCIA, DB_NAME, DB_APP_USER, DB_RESPALDO_USER, API_PORT, PM2_APP
   ```
   `API_PORT` debe ser distinto para cada escuela (3001, 3002…) y nunca se abre en el firewall.
3. **Instalar con los mismos scripts** (desde esa carpeta; `01-sistema.sh` ya no hace falta):
   ```bash
   ~/escuela2/TBC_AQR_Backend/deploy/02-mysql.sh                 # crea DB_NAME desde schema.sql y sus usuarios
   ~/escuela2/TBC_AQR_Backend/deploy/03-backend.sh escuela2.duckdns.org   # .env con JWT_SECRET y ALUMNO_QR_SECRET propios, token del bot nuevo
   ~/escuela2/TBC_AQR_Backend/deploy/04-frontend-nginx.sh escuela2.duckdns.org yo@correo.com   # /var/www/escuela2 y su certificado
   ~/escuela2/TBC_AQR_Backend/deploy/05-respaldo.sh --instalar-cron   # ~/respaldos-escuela2, su propia línea de cron
   cd ~/escuela2/TBC_AQR_Backend && npm run crear-admin -- "Nombre de la directora" correo@escuela2   # su primera directora
   ```
4. **Datos de la escuela.** La directora entra y llena *Cuentas › Datos de la escuela* (nombre, nombre corto,
   CCT, dirección, turno y logo). La base nueva trae los datos del Telebachillerato como ejemplo: cámbialos.
5. **Actualizar** cada escuela con su propio `actualizar.sh` (`~/escuela2/TBC_AQR_Backend/deploy/actualizar.sh`).
6. **Verificar** desde la laptop: `API_PORT=3001 deploy/verificar-seguridad.sh escuela2.duckdns.org`.

Reglas: **nunca** copies el `.env` de otra escuela (con el mismo `JWT_SECRET` un token de una escuela
entraría a la otra con la cuenta que tenga el mismo id); cada escuela, su bot. Con 1 OCPU/6 GB caben con
holgura 2 o 3 escuelas del tamaño del Telebachillerato (ver la prueba de capacidad en el reporte del
2026-12-23); el límite práctico es la memoria (~130 MB por backend más MySQL compartido).

Probado en local con `~/Documentos/TBC_AQR_pruebas-e2e/segunda-instancia.sh` (otra BD de pruebas, otro
puerto y otros secretos junto a la instancia de siempre: no se mezclan cuentas, tokens ni datos).

## 9. Si algo falla

| Síntoma | Qué revisar |
|---|---|
| `certbot` no obtiene el certificado | Security List (80/443), DuckDNS apunta a la IP, `curl -I http://<dominio>` desde fuera |
| `502 Bad Gateway` | El backend no corre: `pm2 status`, `pm2 logs aqr-api --lines 100` |
| `/api/health` → 503 "zona horaria" | MySQL y Node en zonas distintas: vuelve a ejecutar `02-mysql.sh` |
| `/api/health` → 503 "Base de datos" | `sudo systemctl status mysql`; las credenciales `DB_*` del `.env` (`02-mysql.sh` las repara) |
| La cámara no abre o la página sale sin estilos | La consola del navegador muestra el bloqueo de la CSP. Si es `style-src`, agrega `'unsafe-inline'` a `style-src` en `04-frontend-nginx.sh` y vuelve a ejecutarlo |
| `npm run build` falla en ARM por `@rollup/rollup-linux-arm64-gnu` | `cd ~/TBC_AQR_Frontend && rm -rf node_modules && npm install` y repite |
| No llegan avisos de Telegram | `pm2 logs aqr-api` (busca "Telegram"); que el padre haya tocado *Iniciar* en el bot |

## 10. Estado de `AUDITORIA.md`

**Corregido en el código** (con pruebas automáticas en `test/`):
- **C1:** el servidor no arranca sin un `JWT_SECRET` propio (32+ caracteres), sin importar `NODE_ENV`.
- **A1:** ningún error de Telegram termina el proceso; el bot ignora `/start` fuera de chats privados.
- **A2:** cada conexión a MySQL fija `time_zone='-06:00'`; `/api/health` compara la fecha de Node con `CURDATE()`.
- **A4 y B20:** `npm audit` en 0. Telegram usa un cliente propio con el `fetch` de Node (sin `node-telegram-bot-api` ni `request`).
- **M1 a M8:** `foto_url` fuera de los esquemas, fotos recodificadas con `sharp` (sin EXIF/GPS, nombre aleatorio), límites por cuenta, el escaneo no espera a Telegram, reintentos limitados, `npm test` y `.env.example`.
- **B1, B3, B4, B5, B6, B10, B18, B20** y en el frontend **B23/B24** (Workbox en modo producción, Node 22).

**Cubierto por estos scripts (configuración):** A3 (`client_max_body_size 6m`), M9 (`aqr_app` con
permisos mínimos), B7 y B8 (`/api/health` por Nginx y el puerto 3000 solo en 127.0.0.1) y los
respaldos con `--routines`.

**Pendiente** (ninguno bloquea el despliegue): las fotos en `/uploads` siguen sin pedir sesión
(ahora con nombres aleatorios), B2, B9, B11 a B17, B19, B21 y B22.

## 11. Antes del primer día de clases

Pruebas en la escuela, con la red y los celulares reales (no desde tu casa):

1. **Escaneo real con el celular.** En el celular de la entrada, conectado al wifi de la escuela,
   abre `https://<dominio>`, inicia sesión con una cuenta de personal de entrada y escanea una
   credencial **impresa** de un alumno de prueba.
   - [ ] La cámara abre y lee el QR a la primera.
   - [ ] La hoja de resultado dice "Entró a tiempo" (o "retardo") y "Avisando a N tutores".
   - [ ] En el panel de la directora, *Asistencias › Historial*, aparece la entrada con la hora correcta.
   - [ ] Con dos celulares escaneando a la vez desde el mismo wifi no aparece "Vas muy rápido" (429).
2. **Aviso de Telegram real.** Vincula como tutor del alumno de prueba un Telegram tuyo (enlace o QR
   desde *Tutores*) y repite el escaneo con otro alumno de prueba o al día siguiente.
   - [ ] El mensaje "ENTRÓ a la escuela" llega en segundos y con la hora correcta.
   - [ ] Con un alumno de prueba que **no** escanees, después de la tolerancia llega
         "NO ha registrado su entrada hoy" (una sola vez).
   - [ ] `pm2 logs aqr-api --lines 50` no muestra errores de Telegram.
3. **Salida después de las 18:00 en el mismo día.** Con un alumno de prueba que ya registró su
   entrada, escanea su salida **después de las 18:00** (por ejemplo, a las 18:05).
   - [ ] La hoja dice salida (no "entrada") y el historial la muestra con la **fecha de hoy**, no la de mañana.
   - [ ] A esa misma hora, `curl -s https://<dominio>/api/health` muestra `"fecha"` con la fecha de hoy.
   - [ ] En la VM: `sudo mysql -e "SELECT NOW(), CURDATE()"` coincide con `date`.
4. **Panel.**
   - [ ] Sube la foto de un alumno tomada con el celular (más de 1 MB): se guarda y se ve en su credencial.
   - [ ] Descarga el PDF de un grupo con acentos o símbolos (por ejemplo "1°A") y se abre bien.

5. **Portal del alumno (celular de un alumno de prueba).**
   - [ ] En *Alumnos*, "Hojas de acceso" del grupo de prueba descarga el PDF y las tiras se leen bien impresas.
   - [ ] Con una tira, el alumno abre `https://<dominio>/#/activar`, activa su cuenta y ve su credencial.
   - [ ] El escáner de la entrada lee el QR **del celular** (con el brillo alto) y registra la entrada.
   - [ ] Una captura de pantalla de ese QR, escaneada 1 minuto después, se rechaza ("ya venció").
   - [ ] Escanear de nuevo antes de la hora de salida pregunta "¿Registrar SALIDA anticipada…?".
   - [ ] "Agregar a pantalla de inicio" (PWA) abre directo en la credencial.

Al terminar, borra los alumnos y tutores de prueba (o desactívalos) y desvincula tu Telegram.
