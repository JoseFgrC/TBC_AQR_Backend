import GruposService from './grupos.service.js';
import { success } from '../../utils/responses.js';

export const list = async (_req, res) => success(res, await GruposService.list(), 'Grupos');
export const get = async (req, res) => success(res, await GruposService.findById(req.params.id), 'Grupo');
export const create = async (req, res) => success(res, await GruposService.create(req.validated), 'Grupo creado', 201);
export const update = async (req, res) => success(res, await GruposService.update(req.params.id, req.validated), 'Grupo actualizado');
export const setEstado = async (req, res) => success(res, await GruposService.setEstado(req.params.id, req.validated.activo), 'Estado del grupo actualizado');
export const mover = async (req, res) => success(res, await GruposService.mover(req.validated), 'Alumnos movidos');
export const promover = async (req, res) => success(res, await GruposService.promover(req.params.id, req.validated), 'Grupo promovido');
