import CuentasAlumnoService from './cuentas.service.js';
import PortalService from './portal.service.js';
import { generateBoletaPdf, generateHojasPdf } from './portal.pdf.js';
import { success } from '../../utils/responses.js';
import { contentDisposition } from '../../utils/content-disposition.js';

// Descargas con datos de alumnos: attachment y sin caché.
const sendPdf = (res, buffer, filename) => res
	.type('application/pdf')
	.set('Content-Disposition', contentDisposition(filename, 'attachment'))
	.set('Cache-Control', 'no-store')
	.send(buffer);

// "Semestre 2026-B" -> "Semestre-2026-B"
const limpio = text => String(text ?? '').normalize('NFC').replace(/[°º]/g, '').trim().replace(/\s+/g, '-');

// ---------- Alumno ----------
export const activar = async (req, res) => success(res, await CuentasAlumnoService.activar(req.validated), 'Cuenta activada');
export const login = async (req, res) => success(res, await CuentasAlumnoService.login(req.validated), 'Inicio de sesión correcto');
export const me = async (req, res) => success(res, { nombre: req.alumno.nombre, numero: req.alumno.numero, grupo: req.alumno.grupo, foto_url: req.alumno.foto_url }, 'Sesión activa');
export const logout = async (req, res) => success(res, await CuentasAlumnoService.logout(req.alumno), 'Sesión cerrada en todos tus dispositivos');
export const cambiarPassword = async (req, res) => success(res, await CuentasAlumnoService.cambiarPassword(req.alumno, req.validated), 'Contraseña actualizada');
export const credencial = async (req, res) => success(res, await PortalService.credencial(req.alumno), 'Credencial');
export const calificaciones = async (req, res) => success(res, await PortalService.calificaciones(req.alumno, req.validated), 'Calificaciones');
export const asistencia = async (req, res) => success(res, await PortalService.asistencia(req.alumno, req.validated), 'Asistencia');
export const boletaPdf = async (req, res) => {
	const data = await PortalService.calificaciones(req.alumno, req.validated);
	// Encabezado con el grupo de ESE semestre (data.grupo), no el de hoy.
	sendPdf(res, await generateBoletaPdf({ ...req.alumno, grupo: data.grupo }, data), `boleta-${limpio(data.semestre?.nombre) || 'semestre'}.pdf`);
};

// ---------- Directora ----------
export const generarCodigo = async (req, res) => success(res, await CuentasAlumnoService.generarCodigo(req.params.id), 'Código de acceso generado', 201);
export const estadoAcceso = async (req, res) => success(res, await CuentasAlumnoService.estado(req.params.id), 'Acceso al portal');
export const estadosAcceso = async (req, res) => success(res, await CuentasAlumnoService.estados(req.validated), 'Acceso al portal');
export const setAcceso = async (req, res) => success(res, await CuentasAlumnoService.setActivo(req.params.id, req.validated.activo), 'Acceso actualizado');
export const hojasPdf = async (req, res) => {
	const { grupo, hojas, pdf } = await CuentasAlumnoService.generarHojas(req.validated, generateHojasPdf);
	sendPdf(res, pdf, grupo ? `hojas-acceso-${limpio(grupo)}.pdf` : `hoja-acceso-${hojas[0].id_alumno}.pdf`);
};
