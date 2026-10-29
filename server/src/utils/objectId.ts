import { z } from 'zod';
import { AppError } from './AppError.js';

export const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');

export function parseId(value: unknown): string {
  const r = objectIdSchema.safeParse(value);
  if (!r.success) throw AppError.badRequest('Invalid id');
  return r.data;
}
