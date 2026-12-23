import { booleanField, objectSchema, stringField } from '../../middlewares/validate.middlewares.js';
import { passwordField } from '../../utils/password-policy.js';

export const loginSchema = objectSchema({
  email: stringField('email', { email: true, max: 150 }),
  password: stringField('password', { max: 100 }),
});

export const registerSchema = objectSchema({
  nombre: stringField('nombre', { max: 100 }),
  email: stringField('email', { email: true, max: 150 }),
  password: passwordField('password'),
});

export const changePasswordSchema = objectSchema({
  password_actual: stringField('password_actual', { max: 100 }),
  password_nueva: passwordField('password_nueva'),
});

// Recuperación por Telegram o por correo (sin sesión).
export const RECOVERY_CHANNELS = ['telegram', 'correo'];
export const recoveryRequestSchema = objectSchema({
  email: stringField('email', { email: true, max: 150 }),
  canal: (value, errors) => { if (value != null && !RECOVERY_CHANNELS.includes(value)) errors.push({ field: 'canal', message: 'Canal inválido' }); },
});
export const recoveryConfirmSchema = objectSchema({
  email: stringField('email', { email: true, max: 150 }),
  codigo: (value, errors) => { if (typeof value !== 'string' || !/^\d{6}$/.test(value)) errors.push({ field: 'codigo', message: 'El código son 6 dígitos' }); },
  password: passwordField('password'),
});

export const telegramLinkSchema = objectSchema({ password: stringField('password', { max: 100 }) });

// Sin password: el servidor genera una temporal (lo normal desde el panel). Con password: la que elija la
// directora, con la misma política. En los dos casos la cuenta debe cambiarla al entrar.
export const resetPasswordSchema = objectSchema({ password: (value, errors) => { if (value != null) passwordField('password')(value, errors); } });
export const nombreCuentaSchema = objectSchema({ nombre: stringField('nombre', { max: 100 }) });
export const statusSchema = objectSchema({ activo: booleanField('activo') });

export const perfilSchema = objectSchema({ nombre: stringField('nombre', { max: 100 }) });
