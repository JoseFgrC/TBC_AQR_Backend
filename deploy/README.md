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
| `05-respaldo.sh [--instalar-cron]` | VM | Respaldo de la BD y las fotos (14 días); cron diario a las 23:30 |
| `restaurar.sh [--produccion] <respaldo>` | VM | Prueba de restauración en una base aparte, o restauración real |
| `actualizar.sh [--forzar]` | VM | `git pull`, respaldo, migraciones, reinicio y publicación del frontend |
| `verificar-seguridad.sh <dominio>` | **Tu laptop** | Pruebas de seguridad contra el servidor real (OK/FALLA/AVISO) |
| `lib.sh` | — | Funciones comunes (no se ejecuta sola) |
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
#  Pide el token del bot de PRODUCCIÓN (oculto) y el nombre de la escuela.
#  Te muestra el comando sudo de "pm2 startup" y pregunta si lo ejecuta.

# Crear la directora (una sola vez); la contraseña no queda en el historial:
cd ~/TBC_AQR_Backend
read -rsp 'Contraseña: ' P; echo
npm run crear-admin -- "Nombre de la Directora" directora@escuela.com "$P"; unset P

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

## 7. Actualizaciones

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
- **A4:** `npm audit fix` (queda lo de `node-telegram-bot-api`, no alcanzable; ver B20).
- **M1 a M8:** `foto_url` fuera de los esquemas, fotos recodificadas con `sharp` (sin EXIF/GPS, nombre aleatorio), límites por cuenta, el escaneo no espera a Telegram, reintentos limitados, `npm test` y `.env.example`.
- **B1, B3, B4, B5, B6, B10, B18** y en el frontend **B23/B24** (Workbox en modo producción, Node 22).

**Cubierto por estos scripts (configuración):** A3 (`client_max_body_size 6m`), M9 (`aqr_app` con
permisos mínimos), B7 y B8 (`/api/health` por Nginx y el puerto 3000 solo en 127.0.0.1) y los
respaldos con `--routines`.

**Pendiente** (ninguno bloquea el despliegue): las fotos en `/uploads` siguen sin pedir sesión
(ahora con nombres aleatorios), B2, B9, B11 a B17, B19 a B22 y la migración fuera de
`node-telegram-bot-api` (B20).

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

Al terminar, borra los alumnos y tutores de prueba (o desactívalos) y desvincula tu Telegram.
