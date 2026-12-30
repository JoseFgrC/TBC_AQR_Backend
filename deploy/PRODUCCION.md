# Día de la subida a producción

Lista para seguir en orden. Los detalles de cada script están en [README.md](README.md).
`<dominio>` es el de DuckDNS (por ejemplo `tbc-aqr.duckdns.org`). Todo es gratis: si algo pide tarjeta o
un plan de pago, detente.

## 1. VM en Oracle Cloud

- [ ] VM **Ampere A1, 1 OCPU / 3 GB**, Ubuntu 24.04 (o ajusta la que ya tienes en *Edit › Shape*). Sección 1 del README.
- [ ] **IP pública reservada** (*Networking › IP Management › Reserved Public IPs*) asignada a la VM.
- [ ] Security List: entrada **solo** TCP 22, 80 y 443 (sin 3000, 3306 ni 33060).
- [ ] DuckDNS: el subdominio apunta a la IP reservada (`getent hosts <dominio>` desde la laptop la devuelve).
- [ ] `ssh ubuntu@<dominio>` entra con tu llave.

## 2. Instalar desde cero o actualizar

Antes, desde la laptop, si el servidor ya existe: `~/Documentos/TBC_AQR_Backend/deploy/traer-respaldos.sh ubuntu@<dominio>`.

**VM nueva** (README, sección 4):

- [ ] `git clone` de los dos repos en `~/TBC_AQR_Backend` y `~/TBC_AQR_Frontend` (rama `main`).
- [ ] `~/TBC_AQR_Backend/deploy/01-sistema.sh` (si pide reiniciar: `sudo reboot`).
- [ ] `~/TBC_AQR_Backend/deploy/02-mysql.sh`
- [ ] `~/TBC_AQR_Backend/deploy/03-backend.sh <dominio>` (pide el token del bot de producción; acepta el `pm2 startup`).
- [ ] `cd ~/TBC_AQR_Backend && npm run crear-admin -- "Nombre de la Directora" correo@escuela.com`
- [ ] `~/TBC_AQR_Backend/deploy/04-frontend-nginx.sh <dominio> tu-correo@ejemplo.com`
- [ ] `~/TBC_AQR_Backend/deploy/05-respaldo.sh --instalar-cron`

**Servidor que ya existe**:

- [ ] Revisa que el `.env` tenga las 6 variables obligatorias (debe decir `6`; no muestra valores):
      `grep -cE '^(JWT_SECRET|DB_USER|DB_PASSWORD|PUBLIC_URL|ALLOWED_ORIGINS|TELEGRAM_BOT_TOKEN)=.+' ~/TBC_AQR_Backend/.env`
      Si dice menos, haz primero el paso 3.
- [ ] `~/TBC_AQR_Backend/deploy/actualizar.sh` (respalda, aplica las 5 migraciones pendientes en orden y reinicia).
- [ ] `~/TBC_AQR_Backend/deploy/04-frontend-nginx.sh <dominio>` (cambió Nginx: `robots.txt`, `X-Robots-Tag` y caché de los íconos).

## 3. Llenar el `.env` del servidor

Los secretos se generan **en el servidor** y no se copian de la laptop. Ningún comando muestra el valor
(`printf` es interno de bash: no aparece en `ps` ni en el historial).

```bash
cd ~/TBC_AQR_Backend && umask 077
poner() { sed -i "/^$1=/d" .env; printf '%s=%s\n' "$1" "$2" >> .env; }

# JWT_SECRET y ALUMNO_QR_SECRET nuevos y distintos (cambiar JWT_SECRET cierra todas las sesiones).
poner JWT_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
poner ALUMNO_QR_SECRET "$(openssl rand -base64 48 | tr -d '\n')"

# Token del bot de PRODUCCIÓN (@BotFather), sin mostrarlo:
read -rsp 'TELEGRAM_BOT_TOKEN: ' T; echo; poner TELEGRAM_BOT_TOKEN "$T"; unset T

# Correo para recuperar contraseñas (Gmail con contraseña de aplicación; README, sección 3.1):
poner SMTP_HOST smtp.gmail.com
poner SMTP_PORT 465
read -rp 'SMTP_USER (correo completo): ' U; poner SMTP_USER "$U"
read -rsp 'SMTP_PASS (contraseña de aplicación): ' P; echo; poner SMTP_PASS "$P"; unset P
poner SMTP_FROM "Nombre corto de la escuela <$U>"; unset U

# Ya no se usa: el nombre de la escuela vive en la BD.
sed -i '/^SCHOOL_NAME=/d' .env
chmod 600 .env && cut -d= -f1 .env | tr '\n' ' '; echo
```

- [ ] Los nombres que imprime el último comando incluyen las 6 obligatorias y `ALUMNO_QR_SECRET` y `SMTP_*`.

## 4. Arrancar y comprobar

- [ ] `pm2 restart aqr-api --update-env`
- [ ] `curl -s http://127.0.0.1:3000/api/health` → `"status":"ok"` (si no arranca, `pm2 logs aqr-api --lines 30` dice qué variable falta).
- [ ] `pm2 save` y `systemctl is-enabled pm2-ubuntu` → `enabled`.
- [ ] Desde la laptop: `~/Documentos/TBC_AQR_Backend/deploy/verificar-seguridad.sh <dominio>` sin **FALLA**.
- [ ] `sudo certbot renew --dry-run` sin errores.

## 5. Respaldos y monitor

- [ ] Desde la laptop: `~/Documentos/TBC_AQR_Backend/deploy/traer-respaldos.sh ubuntu@<dominio>` (después, cada semana).
- [ ] UptimeRobot (plan gratis): monitor HTTP(s) a `https://<dominio>/api/health` cada 5 min, con aviso a tu correo.

## 6. Datos en el panel (como directora)

- [ ] *Cuentas › Datos de la escuela*: nombre, nombre corto, CCT, dirección, turno y logo.
- [ ] *Grupos* y luego *Alumnos* (con foto).
- [ ] *Tutores*: cada tutor con su enlace o QR de Telegram (que lo abra y pulse *Iniciar*).
- [ ] *Cuentas*: una cuenta de escáner **por celular** de la entrada.
- [ ] *Mi cuenta*: vincula tu Telegram (recuperación de contraseña).

## 7. Pruebas en la escuela (red y celulares reales)

- [ ] Credencial **impresa** escaneada: registra la entrada y llega el aviso real de Telegram.
- [ ] QR **del celular** del alumno (portal) escaneado; una captura vieja se rechaza.
- [ ] "No llegó": un alumno de prueba sin escanear recibe el aviso al pasar la tolerancia (una sola vez).
- [ ] Salida **después de las 18:00**: se registra como salida con la fecha de hoy.
- [ ] Salida anticipada: pregunta y confirma "¿Registrar SALIDA anticipada…?".
- [ ] Foto de **más de 1 MB** tomada con el celular: se sube y se ve en la credencial.
- [ ] PDF de un grupo (con "1°" y acentos) se abre bien e imprime a tamaño real.
- [ ] Calificaciones como alumno: solo se ven los parciales cerrados.
- [ ] Instalación en **iPhone** (Safari › Compartir › Agregar a inicio) y **Android** (Chrome › Instalar app):
      borra antes el ícono viejo y vuelve a agregarlo; debe salir el ícono nuevo de la escuela.
- [ ] Borra o desactiva los alumnos y tutores de prueba y desvincula tu Telegram.

## 8. Antes de repartir las hojas de acceso

- [ ] Aviso de privacidad completo: llena los `[PENDIENTE: ...]` de `TBC_AQR_Frontend/src/screens/AvisoPrivacidad.jsx`
      (responsable, domicilio, correo de contacto, región del servidor y tiempo de conservación), súbelo y corre
      `actualizar.sh`. Se ve en `https://<dominio>/privacidad`.
- [ ] Aviso a los padres: qué es el sistema, que los avisos llegan por Telegram, cómo vincularse y el enlace al aviso de privacidad.
