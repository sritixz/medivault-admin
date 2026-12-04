import crypto from 'crypto';
import { z } from 'zod';

/** Error carrying an HTTP status; the error handler turns it into JSON. */
export class HttpError extends Error {
  constructor(status, message, extra = undefined) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const badRequest = (msg, extra) => new HttpError(400, msg, extra);
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found.`);
export const forbidden = (msg = 'You do not have access to this resource.') => new HttpError(403, msg);
export const conflict = (msg, extra) => new HttpError(409, msg, extra);

/** Wraps an async route handler so rejected promises reach the error middleware (Express 4). */
export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Parses req[source] with a zod schema and replaces it with the parsed value.
 * Errors become a 400 with a list of field issues.
 */
export function parse(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    throw new HttpError(400, 'Validation failed.', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}

/** Escapes user input for safe use inside a RegExp. */
export function escapeRegex(s = '') {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function ciRegex(s) {
  return new RegExp(escapeRegex(String(s).trim()), 'i');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Short human-readable code, e.g. REC-7F3K9Q. */
export function shortCode(prefix, len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${prefix}-${out}`;
}

export function initialsOf(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  const letters = parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
  return letters || '?';
}

export function pageParams(query, { defaultLimit = 50, maxLimit = 200 } = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || defaultLimit, 1), maxLimit);
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
}

// ---- Shared zod pieces -------------------------------------------------------

export const zDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), 'Invalid date');

/** 24 h time. The app's "HH:MM" text fields may send "9:00"; it is stored as "09:00". */
export const zTime = z
  .string()
  .trim()
  .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Use HH:mm (24h)')
  .transform((t) => t.padStart(5, '0'));

export const zObjectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const zBool = z.union([z.boolean(), z.enum(['true', 'false', '1', '0'])]).transform((v) => v === true || v === 'true' || v === '1');

/** Accepts a comma-separated string or an array and returns a trimmed string array. */
export const zStringList = z
  .union([z.array(z.string()), z.string()])
  .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean));
