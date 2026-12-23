// Arma la guía de uso (HTML -> PDF carta con Playwright) a partir de las capturas de capturas.js.
// Uso: node scripts/guia/guia.js   (GUIA_SALIDA = carpeta de capturas, GUIA_PDF = PDF de salida,
// GUIA_ESCUELA = nombre de la escuela para la portada)
// Dos pasadas: la primera ubica en qué página cae cada sección (pdftotext) y la segunda escribe esos
// números en el índice.
import 'dotenv/config';
import { verificarEntorno } from './seguridad.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Solo lee las capturas (no toca la BD), pero tampoco corre en producción ni con una BD remota.
verificarEntorno({ escribe: false });

const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const CAPTURAS = process.env.GUIA_SALIDA || path.join(os.homedir(), 'Descargas', 'guia-capturas');
const PDF = process.env.GUIA_PDF || path.join(os.homedir(), 'Descargas', 'Guia_Sistema_Asistencias_TBC_AQR.pdf');
// Nombre de la escuela: GUIA_ESCUELA (la guía no consulta la BD) o un texto genérico.
const ESCUELA = process.env.GUIA_ESCUELA || 'la escuela';
const BOT = process.env.GUIA_BOT_USERNAME || 'AsistenciaEscuela_bot';

const manifiesto = JSON.parse(await fs.readFile(path.join(CAPTURAS, 'capturas.json'), 'utf8'));
const mensajes = JSON.parse(await fs.readFile(path.join(CAPTURAS, 'telegram.json'), 'utf8'));
const existe = new Set(manifiesto.map(m => m.archivo.replace(/\.png$/, '')));

const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
let figura = 0;
// Las capturas del panel en computadora repiten la barra lateral: para la guía se recorta (las
// capturas sueltas quedan completas). Así la parte importante se ve más grande al imprimir.
const { default: sharp } = await import('sharp');
const RECORTES = await fs.mkdtemp(path.join(os.tmpdir(), 'guia-recortes-'));
const SIN_RECORTE = /^(01|02|7\d)-/;
for (const { archivo } of manifiesto) {
	const origen = path.join(CAPTURAS, archivo);
	const { width, height } = await sharp(origen).metadata();
	if (width !== 1366) { await fs.copyFile(origen, path.join(RECORTES, archivo)); continue; }
	const sinBarra = SIN_RECORTE.test(archivo) ? await sharp(origen).toBuffer() : await sharp(origen).extract({ left: 272, top: 0, width: 1366 - 272, height }).toBuffer();
	// Quita el fondo vacío alrededor (sobre todo abajo) y deja un margen parejo del mismo color.
	const { data } = await sharp(sinBarra).raw().toBuffer({ resolveWithObject: true });
	const fondo = { r: data[0], g: data[1], b: data[2] };
	await sharp(await sharp(sinBarra).trim({ background: fondo, threshold: 8 }).toBuffer())
		.extend({ top: 16, bottom: 16, left: 16, right: 16, background: fondo })
		.toFile(path.join(RECORTES, archivo));
}
const img = (nombre, pie, clase = '') => {
	if (!existe.has(nombre)) throw new Error(`Falta la captura ${nombre}`);
	figura++;
	return `<figure class="${clase}"><img src="${pathToFileURL(path.join(RECORTES, `${nombre}.png`))}" alt=""><figcaption>Figura ${figura}. ${esc(pie)}</figcaption></figure>`;
};

// Recuadro que imita un chat, con el texto REAL que generó el código (bot falso, ver servidor-demo.js).
const mensaje = (buscar, { de = 'Bot de la escuela', nota } = {}) => {
	const m = mensajes.find(item => buscar.test(item.text));
	if (!m) throw new Error(`No hay mensaje de Telegram que coincida con ${buscar}`);
	return `<div class="chat"><div class="chat__label">Ejemplo de mensaje</div><div class="chat__head">${esc(de)}</div>
		<div class="chat__bubble">${esc(m.text).replace(/\n/g, '<br>')}</div>${nota ? `<p class="chat__nota">${esc(nota)}</p>` : ''}</div>`;
};
const chats = (...items) => `<div class="chats">${items.join('')}</div>`;
const pasos = (...items) => `<ol class="pasos">${items.map(i => `<li>${i}</li>`).join('')}</ol>`;
const nota = (texto, tipo = 'info') => `<div class="nota nota--${tipo}">${texto}</div>`;

const SECCIONES = [
	['que-es', '1. Qué es el sistema y cómo funciona'],
	['roles', '2. Quién usa el sistema'],
	['directora', '3. Primeros pasos de la directora'],
	['entrada', '4. Guía del personal de entrada'],
	['papas', '5. Guía para mamás, papás y tutores'],
	['reportes', '6. Reportes de asistencia'],
	['password', '7. Recuperar la contraseña'],
	['problemas', '8. Problemas frecuentes'],
	['limitaciones', '9. Lo que el sistema todavía no hace'],
	['practicas', '10. Buenas prácticas'],
];
const titulo = id => SECCIONES.find(([s]) => s === id)[1];
// La 10 es corta: sigue a la 9 en la misma hoja.
const h2 = id => `<h2 id="${id}" class="seccion${id === 'practicas' ? ' seccion--seguida' : ''}">${titulo(id)}</h2>`;

const cuerpo = paginas => `
<section class="portada">
	<p class="portada__escuela">${esc(ESCUELA)}</p>
	<h1>Guía de uso del sistema de asistencia con credencial QR</h1>
	<p class="portada__sub">Para la directora, el personal de entrada y las familias</p>
	<div class="flujo flujo--grande">
		<div class="flujo__paso"><span class="flujo__icono">🪪</span><b>Credencial</b><small>cada alumno tiene una con su foto y un código QR</small></div>
		<div class="flujo__flecha">→</div>
		<div class="flujo__paso"><span class="flujo__icono">📱</span><b>Escaneo</b><small>en la entrada, con el celular de la escuela</small></div>
		<div class="flujo__flecha">→</div>
		<div class="flujo__paso"><span class="flujo__icono">💬</span><b>Aviso al tutor</b><small>llega un mensaje por Telegram al momento</small></div>
	</div>
	<p class="portada__fecha">Versión de noviembre de 2026</p>
</section>

<section class="indice">
	<h2>Contenido</h2>
	<ol>${SECCIONES.map(([id, t]) => `<li><a href="#${id}"><span>${t.replace(/^\d+\.\s*/, '')}</span><span class="indice__pag">${paginas[id] ?? ''}</span></a></li>`).join('')}</ol>
	${nota('<b>Cómo leer esta guía.</b> La directora debe leer todo. El personal de entrada solo necesita la sección 4. La sección 5 está pensada para imprimirse aparte y entregarse a las familias. Los nombres, fotos y datos que se ven en las imágenes son <b>de ejemplo</b>.')}
</section>

<section>
${h2('que-es')}
<p>El sistema registra a qué hora entra y sale cada alumno de la escuela y avisa a su familia en ese momento, sin papel y sin costo para nadie.</p>
<div class="flujo">
	<div class="flujo__paso"><span class="flujo__icono">🪪</span><b>1. Credencial</b><small>Cada alumno trae su credencial con foto y un código QR único.</small></div>
	<div class="flujo__flecha">→</div>
	<div class="flujo__paso"><span class="flujo__icono">📱</span><b>2. Escaneo</b><small>En la puerta, el personal acerca la credencial a la cámara del celular.</small></div>
	<div class="flujo__flecha">→</div>
	<div class="flujo__paso"><span class="flujo__icono">💬</span><b>3. Aviso</b><small>Mamá, papá o tutor recibe un mensaje de Telegram con la hora.</small></div>
</div>
<h3>Un día normal</h3>
${pasos(
	'<b>Antes de la entrada</b>, el personal abre la app en el celular de la escuela. La pantalla dice <i>Entradas</i> y la hora límite para llegar a tiempo.',
	'<b>Cada alumno</b> muestra su credencial. Se escucha un sonido, aparece su foto y su nombre, y en ese momento su familia recibe el aviso.',
	'Si el alumno llega después de la <b>tolerancia</b> (15 minutos, se puede cambiar), queda como <b>retardo</b>.',
	'Si un alumno no ha llegado cuando termina la tolerancia, sus tutores reciben un aviso de que <b>no ha registrado su entrada</b>.',
	'<b>A la salida</b> se vuelve a escanear. Si sale antes de la hora, queda como <b>salida anticipada</b>.',
	'Los días sin clases (fines de semana, festivos, Consejo Técnico) el escáner no registra nada y lo indica en pantalla.',
)}
${nota('Cada alumno puede registrar <b>una entrada y una salida al día</b>, con al menos 10 minutos entre ellas. Así se evitan registros dobles por escanear dos veces.')}
</section>

<section>
${h2('roles')}
<table class="tabla">
	<thead><tr><th></th><th>Directora</th><th>Personal de entrada</th></tr></thead>
	<tbody>
		<tr><td>Escanear credenciales</td><td>Sí</td><td>Sí</td></tr>
		<tr><td>Ver el horario del día</td><td>Sí</td><td>Sí</td></tr>
		<tr><td>Dar de alta alumnos, fotos y tutores</td><td>Sí</td><td>No</td></tr>
		<tr><td>Imprimir y reponer credenciales</td><td>Sí</td><td>No</td></tr>
		<tr><td>Configurar horarios y días sin clases</td><td>Sí</td><td>No</td></tr>
		<tr><td>Ver historial y reportes, descargarlos</td><td>Sí</td><td>No</td></tr>
		<tr><td>Crear y desactivar cuentas del personal</td><td>Sí</td><td>No</td></tr>
	</tbody>
</table>
<p>La <b>directora</b> tiene el control completo desde el <b>panel</b> (en computadora o celular). El <b>personal de entrada</b> solo ve el escáner: no puede ver datos de los alumnos ni de las familias, salvo la foto y el nombre del alumno que acaba de escanear.</p>
${nota('La cuenta de directora no se crea desde el panel: la crea la persona que instaló el sistema. Las cuentas del personal de entrada las crea la directora (sección 3.8).')}
</section>

<section>
${h2('directora')}
<h3>3.1 Iniciar sesión</h3>
<p>Abre la dirección del sistema en el navegador (Chrome, Edge o Safari), escribe tu correo y tu contraseña y toca <b>Entrar</b>.</p>
<div class="dos">${img('01-login', 'Pantalla de inicio de sesión.')}${img('02-panel-inicio', 'Inicio del panel: cada tarjeta lleva a una sección.')}</div>
<p>En la computadora, las secciones están siempre a la izquierda. En el celular, el botón de menú (arriba a la izquierda) las muestra.</p>
${img('03-panel-menu', 'En el celular, el menú se abre con el botón ☰.', 'cel')}

<h3>3.2 Configurar el horario</h3>
${pasos(
	'Entra a <b>Horarios</b>.',
	'En <b>Semana</b>, marca qué días hay clases y escribe la hora de entrada y de salida de cada uno. Toca <b>Guardar</b>.',
	'En <b>Reglas</b> elige la <b>tolerancia</b> (minutos después de la entrada que todavía cuentan como a tiempo), si el <b>último viernes de cada mes</b> es Consejo Técnico (sin clases) y si se envía el aviso de <b>"no llegó"</b>.',
	'En <b>Días especiales</b> marca los festivos, suspensiones o días con horario distinto. Toca un día del calendario para agregarlo o cambiarlo.',
)}
${img('50-horarios', 'Horario de la semana y reglas.')}
<div class="dos">${img('51-horarios-dias', 'Calendario de días especiales.')}${img('52-horarios-dia-especial', 'Marcar un día sin clases con su motivo.')}</div>
${nota('Un día marcado como <b>sin clases</b> no cuenta como falta para nadie en los reportes, y ese día el escáner no registra.')}

<h3>3.3 Dar de alta alumnos</h3>
${pasos(
	'Entra a <b>Alumnos</b> y toca <b>Nuevo alumno</b>.',
	'Escribe el <b>nombre completo</b> y elige su <b>grupo</b> de la lista (por ejemplo <i>1°A</i>). Si el grupo no aparece, créalo primero en <b>Grupos</b> (o con <i>¿No está? Crear grupo</i>).',
	'Toca <b>Guardar</b>. Se abre la ficha del alumno.',
)}
<div class="dos">${img('10-alumnos-lista', 'Lista de alumnos con buscador y filtros.')}${img('11-alumnos-alta', 'Alta de un alumno.')}</div>

<h3>3.4 Subir la foto</h3>
<p>En la ficha del alumno toca <b>Subir foto</b> y elige una foto JPG o PNG (máximo 5 MB). Usa una foto de frente, con buena luz: es la que verá el personal de entrada al escanear y la que sale en la credencial. Puedes tomarla con el celular desde la misma pantalla.</p>
${img('13-alumnos-foto', 'Foto del alumno (en esta guía se usan siluetas de ejemplo).', 'media')}

<h3>3.5 Registrar a los tutores</h3>
${pasos(
	'Entra a <b>Tutores</b> y toca <b>Nuevo tutor</b>.',
	'Escribe el nombre completo y, si quieres, el teléfono. Toca <b>Guardar</b>.',
)}
<div class="dos">${img('20-tutores-lista', 'Lista de tutores: el punto de color indica si recibe avisos.')}${img('21-tutores-alta', 'Alta de un tutor.')}</div>

<h3>3.6 Vincular al tutor con Telegram</h3>
<p>Para que un tutor reciba avisos necesita tener Telegram y vincularse <b>una sola vez</b>:</p>
${pasos(
	'Abre la ficha del tutor y toca <b>Generar enlace</b>.',
	'Aparecen un <b>enlace</b> y un <b>código QR</b>. Puedes mandarle el enlace por WhatsApp o mensaje (botón <b>Copiar enlace</b>), o pedirle que escanee el QR con su celular si está en la escuela.',
	'El tutor lo abre, toca <b>Iniciar</b> en Telegram y queda vinculado. Recarga la ficha: dirá <b>Vinculado</b>.',
)}
<div class="dos">${img('22-tutores-sin-vincular', 'Tutor todavía sin Telegram.')}${img('23-tutores-enlace-qr', 'Enlace y QR para vincularse.')}</div>
<div class="dos">${img('24-tutores-vinculado', 'Tutor vinculado.')}${img('25-tutores-avisos-pausados', 'Avisos en pausa: sigue vinculado pero no recibe mensajes.')}</div>
${nota('El enlace sirve <b>una sola vez</b> y vence. Si el tutor no lo usó a tiempo, toca <b>Generar otro</b>. Con el interruptor <b>Avisos</b> puedes pausar los mensajes sin desvincularlo.', 'aviso')}

<h3>3.7 Asignar tutores a cada alumno</h3>
<p>En la ficha del alumno, en <b>Tutores</b>, elige al tutor de la lista, escribe el parentesco (opcional) y toca <b>Asignar</b>. Un alumno puede tener varios tutores y un tutor puede tener varios alumnos (hermanos).</p>
${img('14-alumnos-asignar-tutor', 'Asignar un tutor desde la ficha del alumno.', 'media')}
${nota('Si un alumno no tiene tutores, su asistencia se registra igual, pero nadie recibe avisos.')}

<h3>3.8 Cuentas del personal de entrada</h3>
${pasos(
	'Entra a <b>Cuentas</b> y toca <b>Nueva cuenta</b>.',
	'Escribe nombre, correo y una contraseña (mínimo 8 caracteres). Toca <b>Crear</b> y entrégale sus datos a la persona.',
	'Para que alguien ya no pueda entrar (por ejemplo, si deja de trabajar en la escuela), abre su cuenta y apaga el interruptor <b>Activa</b>. Puedes volver a activarla después.',
)}
<div class="dos">${img('40-cuentas-nueva', 'Nueva cuenta de personal de entrada.')}${img('42-cuentas-lista', 'Lista de cuentas.')}</div>
<div class="dos">${img('43-cuentas-desactivar', 'Desactivar una cuenta pide confirmación.')}${img('44-cuentas-restablecer', 'Restablecer la contraseña de una cuenta.')}</div>

<h3>3.9 Generar e imprimir las credenciales</h3>
${pasos(
	'Entra a <b>Credenciales</b>.',
	'Para un grupo completo: elige el grupo en <b>Imprimir un grupo</b> y toca <b>Descargar PDF</b>. Salen <b>8 credenciales por hoja carta</b>.',
	'Para un solo alumno: búscalo y toca <b>Descargar PDF</b> en su credencial.',
	'Al imprimir elige <b>tamaño real</b> o <b>100 %</b>. <b>No</b> uses "Ajustar a la página": la credencial saldría más chica.',
	'Recorta por la línea punteada con tijeras, o con guillotina siguiendo las <b>marcas de corte</b> de los márgenes. Cada credencial mide 85.6 × 54 mm, como una tarjeta bancaria; se puede enmicar.',
)}
<div class="dos">${img('30-credenciales', 'Credenciales: imprimir un grupo o un alumno.')}${img('31-credencial-alumno', 'Credencial de un alumno: QR actual e historial.')}</div>
<div class="dos">${img('34-credencial-pdf-recorte', 'Así se ve una credencial impresa.')}${img('35-credenciales-pdf-grupo', 'Hoja del PDF por grupo, con marcas de corte.')}</div>
${nota('Después de imprimir, <b>prueba una credencial con el escáner</b> antes de repartirlas todas.', 'aviso')}

<h3>3.10 Mi cuenta: vincular tu Telegram (hazlo el primer día)</h3>
<p>Si vinculas tu Telegram y algún día olvidas tu contraseña, el sistema te manda un código para cambiarla tú misma (sección 7).</p>
${pasos(
	'Entra a <b>Cuentas</b>. Arriba está <b>Mi cuenta</b>.',
	'Toca <b>Vincular</b>, confirma tu contraseña y toca <b>Generar enlace</b>.',
	'Abre el enlace en tu celular (o escanea el QR) y toca <b>Iniciar</b>. En unos segundos el panel dice que quedó vinculado.',
)}
<div class="dos">${img('46-mi-cuenta-enlace', 'Enlace y QR para vincular tu Telegram.')}${img('47-mi-cuenta-vinculada', 'Telegram vinculado.')}</div>
${chats(mensaje(/Aquí te llegarán los códigos/))}
<p>Para cambiar tu contraseña cuando quieras: <b>Cuentas › Cambiar mi contraseña</b>.</p>
${img('48-cambiar-password', 'Cambiar mi contraseña.', 'media')}
</section>

<section>
${h2('entrada')}
<h3>4.1 Instalar la app en el celular</h3>
<p>No se descarga de ninguna tienda: se abre en el navegador y se agrega a la pantalla de inicio. La directora te da la dirección, tu correo y tu contraseña.</p>
<div class="dos dos--texto">
	<div><h4>Android (Chrome)</h4>${pasos('Abre la dirección del sistema en <b>Chrome</b>.', 'Toca el menú <b>⋮</b> (arriba a la derecha).', 'Toca <b>Instalar app</b> o <b>Agregar a la pantalla principal</b>.', 'Abre la app desde el ícono nuevo e inicia sesión.')}</div>
	<div><h4>iPhone (Safari)</h4>${pasos('Abre la dirección del sistema en <b>Safari</b>.', 'Toca el botón <b>Compartir</b> (cuadro con flecha).', 'Toca <b>Agregar a inicio</b> y luego <b>Agregar</b>.', 'Abre la app desde el ícono nuevo e inicia sesión.')}</div>
</div>
<p>La primera vez que escanees, el celular pregunta si la app puede usar la cámara: toca <b>Permitir</b>.</p>
<div class="tres">${img('80-escaner-login', 'Inicio de sesión en el celular.', 'cel')}${img('82-escaner-listo', 'Escáner listo para entradas.', 'cel')}${img('81-escaner-sin-clases', 'Hoy no hay clases.', 'cel')}</div>

<h3>4.2 Escanear</h3>
${pasos(
	'Abre la app. Arriba dice si es momento de <b>Entradas</b> o <b>Salidas</b> y la hora límite para llegar a tiempo.',
	'Acerca la credencial a la cámara, a unos 15–20 cm, hasta que suene.',
	'<b>Mira la foto</b> que aparece: comprueba que sea el alumno que tienes enfrente.',
	'La tarjeta de resultado se cierra sola; puedes escanear al siguiente. Abajo aparecen los últimos registrados.',
)}
<h3>4.3 Qué significa cada resultado</h3>
<div class="tres">${img('83-escaneo-entrada', 'Verde: entrada a tiempo.', 'cel')}${img('85-escaneo-retardo', 'Naranja: entrada con retardo.', 'cel')}${img('88-escaneo-salida', 'Salida normal.', 'cel')}</div>
<div class="tres">${img('86-escaneo-salida-anticipada', 'Salida antes de la hora.', 'cel')}${img('84-escaneo-ya-registrada', 'Ya registró su entrada hace poco.', 'cel')}${img('87-escaneo-ya-salio', 'Ya registró entrada y salida hoy.', 'cel')}</div>
<div class="tres">${img('89-escaneo-no-reconocido', 'QR que no es una credencial válida.', 'cel')}${img('90-escaneo-inactivo', 'Credencial de un alumno dado de baja.', 'cel')}${img('91-escaner-sin-clases-directora', 'La directora ve "sin clases" y puede habilitar el día.', 'cel')}</div>
<table class="tabla">
	<thead><tr><th>Resultado</th><th>Qué significa</th><th>Qué hacer</th></tr></thead>
	<tbody>
		<tr><td><b>Entrada</b> (a tiempo)</td><td>Llegó antes de que terminara la tolerancia. Se avisó a su familia.</td><td>Nada, que pase.</td></tr>
		<tr><td><b>Entrada con retardo</b></td><td>Llegó después de la tolerancia. Queda como retardo en los reportes.</td><td>Que pase; avisa a la dirección si es la regla de la escuela.</td></tr>
		<tr><td><b>Salida</b></td><td>Se registró su salida a la hora o después.</td><td>Nada.</td></tr>
		<tr><td><b>Salida anticipada</b></td><td>Salió antes de la hora de salida. Su familia recibe el aviso.</td><td>Confirma que tenga permiso para salir.</td></tr>
		<tr><td><b>Ya registrado</b></td><td>Ya tenía entrada hace menos de 10 minutos, o ya tiene entrada y salida hoy.</td><td>Nada: no se duplica el registro.</td></tr>
		<tr><td><b>QR no reconocido</b></td><td>No es una credencial de la escuela o es una credencial vieja que se repuso.</td><td>Pide su credencial vigente o avisa a la dirección.</td></tr>
		<tr><td><b>Alumno inactivo</b></td><td>El alumno está dado de baja.</td><td>Avisa a la dirección.</td></tr>
		<tr><td><b>Hoy no hay clases</b></td><td>Fin de semana, festivo o día marcado sin clases.</td><td>Si sí hay clases, avisa a la directora: ella puede habilitar el día.</td></tr>
	</tbody>
</table>
${nota('Si no hay internet, aparece un aviso de <b>Sin conexión</b> y el registro <b>no se guarda</b>. Revisa la señal o el Wi-Fi y vuelve a escanear.', 'aviso')}
</section>

<section class="papas">
${h2('papas')}
<p class="papas__intro">La escuela ${esc(ESCUELA)} le avisará por <b>Telegram</b>, sin costo, cada vez que su hijo o hija <b>entre</b> o <b>salga</b> de la escuela, y si <b>no ha llegado</b> después de la hora de entrada.</p>
<h3>Cómo activar los avisos</h3>
${pasos(
	'<b>Instale Telegram</b> en su celular desde Play Store (Android) o App Store (iPhone). Es gratis. Regístrese con su número.',
	'<b>Abra el enlace</b> que le mandó la escuela, o <b>escanee el código QR</b> con la cámara de su celular.',
	`Se abre el chat del bot de la escuela (<b>@${esc(BOT)}</b>). Toque <b>Iniciar</b>.`,
	'Le llegará un mensaje de confirmación. ¡Listo! No tiene que hacer nada más.',
)}
<p class="papas__importante"><b>Importante:</b> el enlace sirve una sola vez y vence. Si no le funciona, pida uno nuevo en la dirección. No borre ni bloquee el chat de la escuela: si lo hace, dejará de recibir avisos.</p>
<h3>Mensajes que va a recibir</h3>
<div class="chats chats--papas">${[/Te avisaremos aquí cada vez/, /ENTRÓ a la escuela/, /ENTRÓ CON RETARDO/, /NO ha registrado su entrada/, /SALIÓ ANTES/, /SALIÓ de la escuela/].map(r => mensaje(r)).join('')}</div>
<p class="papas__pie">¿Dudas? Acuda a la dirección de la escuela. La escuela solo usa Telegram para estos avisos: <b>nunca</b> le pedirá contraseñas ni pagos por este medio.</p>
</section>

<section>
${h2('reportes')}
<h3>6.1 Consultar</h3>
${pasos(
	'Entra a <b>Asistencias</b>.',
	'En <b>Retardos y faltas</b> elige las fechas (por omisión, el mes actual), el grupo y, si quieres, un solo alumno. Toca <b>Consultar</b>.',
	'Arriba ves el resumen; abajo, cada alumno con sus asistencias, faltas, retardos y salidas anticipadas. Puedes ordenar por más faltas, más retardos, nombre o grupo.',
	'En <b>Historial</b> ves cada entrada y salida, día por día.',
)}
${img('61-asistencias-reporte', 'Reporte de retardos y faltas.')}
${img('60-asistencias-historial', 'Historial de entradas y salidas.')}
<h3>6.2 Descargar en PDF o Excel</h3>
<p>Con los filtros que estés viendo, toca <b>Descargar PDF</b> (para imprimir o entregar a supervisión) o <b>Descargar Excel</b> (para hacer tus propias cuentas). El archivo se guarda en <b>Descargas</b> con el grupo y las fechas en el nombre, por ejemplo <i>reporte-asistencia-1A-2026-11-01-al-2026-11-30.pdf</i>. El rango puede ser de hasta un ciclo escolar.</p>
${img('62-asistencias-botones', 'Botones de descarga.', 'media')}
<h3>6.3 Cómo leer el reporte en PDF</h3>
${img('63-reporte-pdf', 'Primera página del reporte en PDF.')}<div>
<ul class="lista">
	<li><b>Encabezado:</b> escuela, periodo, grupo y fecha en que se generó.</li>
	<li><b>Días hábiles:</b> días con clases del periodo. No cuentan fines de semana, festivos, días sin clases ni Consejo Técnico.</li>
	<li><b>Asistencia del grupo:</b> porcentaje de días con entrada registrada del total de días hábiles de todos los alumnos.</li>
	<li><b>Tabla por alumno</b> en orden alfabético. Los alumnos con <b>menos del 80 %</b> de asistencia aparecen <b>resaltados en rojo</b>.</li>
	<li>Si eliges <b>un solo alumno</b>, se agrega su detalle día por día: hora de entrada, hora de salida y estado.</li>
	<li>Cada hoja lleva al pie su número y una <b>línea para tu firma</b>.</li>
	<li>Un alumno dado de alta a mitad del periodo solo cuenta desde su alta.</li>
</ul></div>
${nota('En Excel cada fila es un alumno, con las mismas columnas que el PDF. El porcentaje viene como número (por ejemplo 95.2), para que puedas ordenar o promediar.')}
</section>

<section>
${h2('password')}
<h3>7.1 Directora con Telegram vinculado</h3>
${pasos(
	'En la pantalla de inicio de sesión toca <b>¿Olvidaste tu contraseña?</b>',
	'Escribe tu correo y toca <b>Enviar código</b>.',
	'Te llega por Telegram un <b>código de 6 dígitos</b> (vence en pocos minutos y sirve una sola vez).',
	'Escribe el código y tu contraseña nueva dos veces. Toca <b>Cambiar contraseña</b>.',
	'Vuelves al inicio de sesión con tu correo ya escrito. Entra con la contraseña nueva.',
)}
<div class="dos">${img('70-recuperar-correo', 'Paso 1: tu correo.')}${img('71-recuperar-codigo', 'Paso 2: el código que llegó por Telegram.')}</div>
<div class="dos">${img('72-recuperar-nueva', 'Paso 3: la contraseña nueva.')}${img('73-recuperar-listo', 'Listo: entra con tu contraseña nueva.')}</div>
${chats(mensaje(/código para recuperar/), mensaje(/Se cambió tu contraseña/))}
<h3>7.2 Directora SIN Telegram vinculado</h3>
<p>Por seguridad, el sistema no manda códigos por correo. Si no tenías tu Telegram vinculado, <b>la contraseña solo se puede cambiar desde el servidor</b>. Pídele a la persona que administra el servidor que entre por SSH y ejecute:</p>
<pre>cd /home/ubuntu/TBC_AQR_Backend
npm run restablecer-password -- correo@escuela.com</pre>
<p>Cambia <i>correo@escuela.com</i> por tu correo. El comando pide la contraseña nueva dos veces sin mostrarla (mínimo 8 caracteres). El comando cierra las sesiones abiertas de esa cuenta y, si estaba desactivada, la vuelve a activar. Al entrar, cámbiala desde <b>Cuentas › Cambiar mi contraseña</b> por una que solo tú conozcas.</p>
<h3>7.3 Personal de entrada</h3>
<p>El personal de entrada no puede recuperar su contraseña solo. La directora entra a <b>Cuentas</b>, abre la cuenta de esa persona, escribe una contraseña nueva en <b>Restablecer contraseña</b> y se la entrega. Sus sesiones abiertas se cierran.</p>
<h3>7.4 Recomendación</h3>
${nota('<b>Vincula tu Telegram el primer día</b> (sección 3.10). Es la única forma de recuperar tu contraseña sin depender de otra persona.', 'aviso')}
</section>

<section>
${h2('problemas')}
<dl class="problemas">
	<dt>Un alumno perdió su credencial</dt>
	<dd>En <b>Credenciales</b>, abre al alumno y toca <b>Regenerar QR</b>; escribe el motivo (por ejemplo "Credencial extraviada"). La credencial perdida <b>deja de funcionar</b> en ese momento, así nadie más puede usarla. Descarga el PDF e imprime la nueva. El cambio queda en el historial.
	<div class="dos">${img('32-credencial-regenerar', 'Regenerar el QR con motivo.', 'media')}${img('33-credencial-historial', 'El historial guarda cada reposición.', 'media')}</div></dd>
	<dt>Un alumno olvidó su credencial en casa</dt>
	<dd>Todavía no hay registro manual (sección 9). Mientras: la directora puede abrir la credencial del alumno en el panel (<b>Credenciales</b> › alumno) y el personal escanear el QR <b>desde la pantalla</b>; o imprimir otra copia con <b>Descargar PDF</b> (sin regenerar, el QR es el mismo). Si se regenera, la credencial que está en casa deja de servir.</dd>
	<dt>Un papá no recibe avisos</dt>
	<dd>Revisa en <b>Tutores</b> que diga <b>Vinculado</b> y que <b>Avisos</b> esté encendido, y en la ficha del alumno que ese tutor esté asignado. Si dice <b>Sin Telegram</b>, genera un enlace nuevo. Pídele que revise que no haya silenciado, borrado o bloqueado el chat del bot.</dd>
	<dt>El escáner no abre la cámara</dt>
	<dd>Revisa que el navegador tenga permiso de cámara (Android: mantén presionado el ícono de la app › Información › Permisos › Cámara; iPhone: Configuración › Safari › Cámara › Permitir). Cierra otras apps que usen la cámara y vuelve a abrir la app. Si sigue igual, reinicia el celular.</dd>
	<dt>Un papá bloqueó el bot o borró el chat</dt>
	<dd>Telegram ya no deja enviarle mensajes. Cuando el sistema lo detecta, lo desvincula y en <b>Tutores</b> aparece como <b>Sin Telegram</b>. Para volver a recibir avisos debe desbloquear el bot y la directora generarle un <b>enlace nuevo</b>.</dd>
	<dt>Cambio de celular</dt>
	<dd><b>Papá o tutor:</b> si usa la misma cuenta de Telegram (mismo número), no tiene que hacer nada. Si cambió de número o de cuenta, la directora toca <b>Desvincular</b> en su ficha y le genera un enlace nuevo.<br>
	<b>Personal de entrada:</b> instala la app en el celular nuevo e inicia sesión. Cierra la sesión en el celular anterior (botón <b>Salir</b>).<br>
	<b>Directora:</b> si tu Telegram sigue siendo la misma cuenta, no cambia nada. Si no, vuelve a vincularlo desde <b>Mi cuenta</b>.</dd>
</dl>
</section>

<section>
${h2('limitaciones')}
<p>Para que nadie se lleve una sorpresa, esto es lo que el sistema <b>todavía no hace</b>:</p>
<ul class="lista">
	<li><b>Registro manual sin QR.</b> Si un alumno no trae credencial, no hay forma de registrarlo a mano (ver Problemas frecuentes).</li>
	<li><b>Editar o borrar un tutor.</b> No se puede cambiar el nombre o teléfono de un tutor ya registrado. Si hay un error, crea uno nuevo, asígnalo al alumno y quita el anterior.</li>
	<li><b>Justificar faltas.</b> Una falta justificada sigue contando como falta en los reportes.</li>
	<li><b>Quitar la foto</b> de un alumno (solo se puede cambiar por otra).</li>
	<li><b>Bitácora de cambios:</b> no queda registro de quién cambió datos en el panel; solo se sabe qué cuenta registró cada entrada o salida.</li>
	<li><b>Sin internet no se registra</b> nada: la app no guarda escaneos para enviarlos después.</li>
	<li>El aviso de <b>"no llegó"</b> se manda una sola vez por alumno y día; si Telegram falla varias veces seguidas, ese día ya no se reintenta.</li>
	<li>Los avisos llegan solo por <b>Telegram</b> (no por WhatsApp, SMS ni correo).</li>
</ul>
</section>

<section>
${h2('practicas')}
<ul class="lista">
	<li><b>Una cuenta por persona.</b> No compartas tu contraseña. Si alguien nuevo cubre la entrada, crea su propia cuenta y desactívala cuando ya no la necesite.</li>
	<li><b>Cierra sesión</b> en celulares o computadoras compartidas: botón <b>Salir</b> en el escáner o <b>Cerrar sesión</b> en el panel.</li>
	<li><b>Mira la foto al escanear.</b> Comprueba que el alumno que tienes enfrente sea el de la foto; así nadie puede registrar a otro con una credencial prestada.</li>
	<li><b>Repón de inmediato</b> una credencial perdida (Regenerar QR) para que no la use otra persona.</li>
	<li><b>Quién ve los datos:</b> solo la directora ve nombres, fotos, tutores, teléfonos e historial. El personal de entrada solo ve al alumno que escanea. Las familias solo reciben avisos de sus propios hijos.</li>
	<li>Descarga los reportes en equipos de la escuela y no los compartas por grupos de mensajería: contienen datos de menores.</li>
	<li>Mantén los tutores al día: cuando un alumno se da de baja, márcalo como <b>dado de baja</b> en su ficha (su credencial deja de funcionar y deja de contar en los reportes).</li>
</ul>
</section>`;

const ESTILOS = `
@page { size: Letter; margin: 16mm 16mm 18mm; }
* { box-sizing: border-box; }
body { font-family: "Noto Sans", "DejaVu Sans", Arial, sans-serif; color: #1f2937; font-size: 10.5pt; line-height: 1.45; margin: 0; }
h1, h2, h3, h4 { color: #14532d; line-height: 1.2; break-after: avoid; }
h2.seccion--seguida { break-before: auto !important; margin-top: 26px !important; }
h2.seccion { font-size: 18pt; border-bottom: 3px solid #15803d; padding-bottom: 4px; margin: 0 0 10px; break-before: page; }
h3 { font-size: 12.5pt; margin: 16px 0 6px; }
h4 { font-size: 11pt; margin: 6px 0; }
p { margin: 6px 0; }
figure { margin: 8px 0 12px; break-inside: avoid; text-align: center; }
figure img { max-width: 100%; max-height: 112mm; border: 1px solid #9ca3af; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
figure.media img { max-width: 75%; max-height: 85mm; }
figure.chica img { max-width: 55%; }
figure.cel img { max-height: 100mm; }
.tres figure.cel img { max-height: 92mm; }
figcaption { font-size: 8.5pt; color: #4b5563; margin-top: 4px; font-style: italic; }
.dos { display: block; }
.dos--texto { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
.tres { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; align-items: start; break-inside: avoid; }
ol.pasos { counter-reset: paso; list-style: none; padding: 0; margin: 6px 0 10px; }
ol.pasos > li { counter-increment: paso; position: relative; padding-left: 30px; margin: 5px 0; break-inside: avoid; }
ol.pasos > li::before { content: counter(paso); position: absolute; left: 0; top: 0; width: 21px; height: 21px; border-radius: 50%; background: #15803d; color: #fff; font-weight: 700; font-size: 9.5pt; text-align: center; line-height: 21px; }
.nota { border-left: 4px solid #2563eb; background: #eff6ff; padding: 7px 10px; margin: 10px 0; border-radius: 3px; break-inside: avoid; }
.nota--aviso { border-color: #d97706; background: #fffbeb; }
.tabla { width: 100%; border-collapse: collapse; margin: 8px 0 12px; font-size: 9.5pt; break-inside: avoid; }
.tabla th, .tabla td { border: 1px solid #d1d5db; padding: 5px 7px; text-align: left; vertical-align: top; }
.tabla th { background: #dcfce7; }
.tabla tbody tr:nth-child(even) td { background: #f9fafb; }
.lista li { margin: 5px 0; }
pre { background: #111827; color: #f9fafb; padding: 10px 12px; border-radius: 4px; font-size: 9.5pt; white-space: pre-wrap; }
.portada { height: 240mm; display: flex; flex-direction: column; justify-content: center; text-align: center; break-after: page; }
.portada h1 { font-size: 27pt; margin: 8px 30px; }
.portada__escuela { font-size: 13pt; color: #15803d; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; }
.portada__sub { font-size: 13pt; color: #4b5563; }
.portada__fecha { color: #6b7280; margin-top: 40px; }
.indice h2 { font-size: 20pt; color: #14532d; }
.indice ol { list-style: none; padding: 0; counter-reset: idx; font-size: 12pt; }
.indice li { counter-increment: idx; margin: 9px 0; }
.indice a { display: flex; color: inherit; text-decoration: none; border-bottom: 1px dotted #9ca3af; }
.indice a span:first-child::before { content: counter(idx) ". "; font-weight: 700; color: #15803d; }
.indice__pag { margin-left: auto; font-weight: 700; }
.flujo { display: flex; align-items: stretch; justify-content: center; gap: 8px; margin: 14px 0; break-inside: avoid; }
.flujo__paso { flex: 1; max-width: 165px; border: 2px solid #15803d; border-radius: 10px; padding: 10px; text-align: center; background: #f0fdf4; display: flex; flex-direction: column; gap: 3px; }
.flujo__paso small { color: #4b5563; font-size: 8.5pt; }
.flujo__icono { font-size: 24pt; line-height: 1; }
.flujo__flecha { align-self: center; font-size: 22pt; color: #15803d; font-weight: 700; }
.flujo--grande .flujo__paso { max-width: 190px; }
.chats { display: grid; grid-template-columns: repeat(auto-fit, minmax(58mm, 1fr)); gap: 10px; margin: 10px 0; break-inside: avoid; }
.chat { background: #dbe8d4; border-radius: 10px; padding: 8px 10px 10px; break-inside: avoid; margin: 8px 0; border: 1px solid #b7c9ae; font-size: 9.5pt; }
.chat__label { display: inline-block; background: #fff; color: #92400e; border: 1px solid #f59e0b; border-radius: 10px; font-size: 7.5pt; padding: 1px 7px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; }
.chat__head { font-weight: 700; color: #1d4ed8; margin: 5px 0 4px; font-size: 9pt; }
.chat__bubble { background: #fff; border-radius: 4px 12px 12px 12px; padding: 7px 10px; box-shadow: 0 1px 1px rgba(0,0,0,.12); line-height: 1.4; }
.chat__nota { font-size: 8pt; color: #4b5563; margin: 4px 0 0; }
.papas { break-before: page; break-after: page; }
.papas__intro { font-size: 11.5pt; }
.papas__importante { background: #fffbeb; border: 1px solid #f59e0b; border-radius: 6px; padding: 8px 10px; }
.papas__pie { font-size: 9.5pt; color: #4b5563; border-top: 1px solid #d1d5db; padding-top: 6px; }
.papas .chat { margin: 0; font-size: 8.5pt; padding: 6px 8px 8px; }
.chats--papas { grid-template-columns: repeat(3, 1fr); gap: 8px; }
.papas ol.pasos > li { margin: 3px 0; }
.problemas dt { font-weight: 700; color: #14532d; font-size: 11.5pt; margin-top: 12px; break-after: avoid; }
.problemas dd { margin: 4px 0 8px 0; }
`;

const html = paginas => `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Guía del sistema de asistencia</title><style>${ESTILOS}</style></head><body>${(figura = 0, cuerpo(paginas))}</body></html>`;

const pie = `<div style="width:100%;font-size:8pt;color:#6b7280;padding:0 16mm;display:flex;justify-content:space-between;font-family:Arial,sans-serif">
	<span>Guía del sistema de asistencia</span><span>Página <span class="pageNumber"></span> de <span class="totalPages"></span></span></div>`;

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const render = async (paginas, destino) => {
	const page = await browser.newPage();
	const archivo = path.join(os.tmpdir(), `guia-${process.pid}.html`);
	await fs.writeFile(archivo, html(paginas));
	await page.goto(pathToFileURL(archivo).href, { waitUntil: 'networkidle' });
	await page.pdf({ path: destino, format: 'Letter', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: pie, margin: { top: '16mm', bottom: '18mm', left: '16mm', right: '16mm' } });
	await page.close();
	await fs.rm(archivo, { force: true });
};

// Página de cada sección: la primera página cuyo texto empieza con el título de la sección.
const ubicar = destino => {
	const texto = execFileSync('pdftotext', ['-layout', destino, '-'], { encoding: 'utf8' }).split('\f');
	const paginas = {};
	for (const [id, t] of SECCIONES) {
		const i = texto.findIndex((pagina, n) => n > 1 && pagina.split('\n').some(linea => linea.trim() === t));
		if (i >= 0) paginas[id] = i + 1;
	}
	return paginas;
};

let paginas = {};
for (let pasada = 1; pasada <= 3; pasada++) {
	await render(paginas, PDF);
	const nuevas = ubicar(PDF);
	const iguales = SECCIONES.every(([id]) => nuevas[id] === paginas[id]);
	paginas = nuevas;
	if (iguales) break;
}
await browser.close();
await fs.rm(RECORTES, { recursive: true, force: true });
const faltan = SECCIONES.filter(([id]) => !paginas[id]).map(([, t]) => t);
if (faltan.length) console.warn('No se ubicaron en el PDF:', faltan);
console.log(`Guía: ${PDF}`, paginas);
