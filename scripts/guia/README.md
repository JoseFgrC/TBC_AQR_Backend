# Guía de uso: capturas y PDF

Regeneran la guía en PDF (`Guia_Sistema_Asistencias_TBC_AQR.pdf`) con capturas reales de la app y datos **de ejemplo**.

> ⚠️ `capturas.js` **escribe en la BD** del `.env` (cuentas demo, alumnos, tutores, asistencias, días especiales).
> Úsalo solo en tu BD **local de pruebas**. Se niega a correr si `NODE_ENV=production` o si `DB_HOST` no es
> `127.0.0.1`/`localhost`, exige `--bd-de-pruebas` y hace un respaldo automático antes de escribir.

## Requisitos

- MySQL local con la BD del `.env` y `mysqldump`/`pdftoppm`/`pdftotext` (paquetes `mysql-client` y `poppler-utils`).
- El frontend corriendo: `npm run dev` en `TBC_AQR_Frontend` (https://localhost:5173).
- **El backend detenido**: el script arranca el suyo en el puerto 3000 **sin token de Telegram**, con un bot
  falso que no se conecta a nada y solo registra el texto de los mensajes (`servidor-demo.js`).
- Playwright, fuera del proyecto (no es dependencia del backend):
  ```sh
  mkdir -p /tmp/pw && cd /tmp/pw && npm i playwright
  # navegador: npx playwright install chromium, o usa tu Chrome con CHROME_PATH=/usr/bin/google-chrome
  ```

## Pasos (desde la carpeta del backend)

```sh
export PLAYWRIGHT_PATH=/tmp/pw/node_modules/playwright/index.mjs
export CHROME_PATH=/usr/bin/google-chrome   # opcional
export TMPDIR=/tmp/g && mkdir -p $TMPDIR    # ruta corta: Chrome falla si la carpeta temporal es muy larga

node scripts/guia/capturas.js --bd-de-pruebas   # respaldo + datos demo + capturas (unos 4 minutos)
node scripts/guia/guia.js                       # arma el PDF con índice y números de página
```

- Al empezar, `capturas.js` imprime dónde quedó el respaldo y **el comando exacto para restaurarlo**
  (`mysql -u <usuario> -p < .../TBC_AQR.sql` y la copia de `uploads/`).
- Salidas: capturas en `~/Descargas/guia-capturas/` (`GUIA_SALIDA`) y el PDF en
  `~/Descargas/Guia_Sistema_Asistencias_TBC_AQR.pdf` (`GUIA_PDF`). El respaldo va a
  `../respaldo-antes-guia-<fecha>` (`GUIA_RESPALDO_DIR`).
- Cada corrida borra primero lo que dejó la anterior (solo los nombres y correos demo de `entorno.js`).
- Los datos reales que haya en la BD **no se tocan** y se ocultan en las capturas, pero el aviso de "no
  llegó" los recorre (con el bot falso no sale ningún mensaje) y el script borra lo que haya reservado.

## Variables opcionales

No van en el `.env` del servidor; se pasan al correr los scripts.

| Variable | Por defecto | Para qué |
|---|---|---|
| `PLAYWRIGHT_PATH` | `playwright` | Ruta a `playwright/index.mjs` si no está instalado en el proyecto |
| `CHROME_PATH` | (Chromium de Playwright) | Usar otro navegador, p. ej. `/usr/bin/google-chrome` |
| `GUIA_WEB` | `https://localhost:5173` | Dónde corre el frontend |
| `GUIA_API` | `http://localhost:3000` | Dónde escucha el backend de demo |
| `GUIA_SALIDA` | `~/Descargas/guia-capturas` | Carpeta de capturas |
| `GUIA_PDF` | `~/Descargas/Guia_Sistema_Asistencias_TBC_AQR.pdf` | PDF de salida |
| `GUIA_RESPALDO_DIR` | `../respaldo-antes-guia-<fecha>` | Carpeta del respaldo automático |
| `GUIA_BOT_USERNAME` | `AsistenciaEscuela_bot` | Nombre del bot que aparece en los enlaces y en la guía |
| `GUIA_DEBUG` | (vacío) | Con cualquier valor, muestra el log completo del backend de demo |

## Al terminar

Revisa las capturas y el PDF página por página (por ejemplo `pdftoppm -r 60 -png guia.pdf p`). Después,
restaura el respaldo o borra los datos demo: los usuarios `demo.directora@ejemplo.com` y
`demo.escaner@ejemplo.com` quedan en la BD hasta que los borres.

| Archivo | Qué hace |
|---|---|
| `seguridad.js` | Protecciones (producción, BD local, `--bd-de-pruebas`) y respaldo automático |
| `servidor-demo.js` | Backend sin Telegram real, con bot falso |
| `entorno.js` | Cuentas demo, datos de ejemplo y limpieza de corridas anteriores |
| `recursos.js` | Avatares genéricos (siluetas) y video `.y4m` con el QR para la cámara falsa |
| `capturas.js` | Recorre la app con Playwright y guarda las capturas y los mensajes |
| `guia.js` | HTML → PDF carta (dos pasadas para que el índice coincida) |
