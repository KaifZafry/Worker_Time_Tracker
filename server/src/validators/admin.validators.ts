import { z } from 'zod';
import { objectIdSchema } from '../utils/objectId.js';

const name = z.string().trim().min(1, 'Required').max(80);

export const workTypeCreateSchema = z.object({ name });
export const workTypeUpdateSchema = z
  .object({ name: name.optional(), isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

const rate = z.number().min(0).max(10_000).multipleOf(0.01);
const phone = z.string().trim().max(40);
export const identityCreateSchema = z.object({ name, label: z.string().trim().max(80).default(''), hourlyRate: rate.nullable().default(null) });
export const identityUpdateSchema = z.object({ name: name.optional(), label: z.string().trim().max(80).optional(), hourlyRate: rate.nullable().optional(), isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const workerCreateSchema = z.object({
  name,
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(200),
  phone: phone.optional(),
  hourlyRate: rate.nullable().optional(),
});
export const workerUpdateSchema = z
  .object({
    name: name.optional(),
    email: z.string().trim().email().max(254).optional(),
    phone: phone.optional(),
    hourlyRate: rate.nullable().optional(),
    sickDaysAllowed: z.number().int().min(0).max(366).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export const resetPasswordSchema = z.object({ password: z.string().min(8).max(200) });

export const zoneSchema = z.object({ name });
export const travelTimeSchema = z.object({
  zoneAId: objectIdSchema,
  zoneBId: objectIdSchema,
  minutes: z.number().int().min(0).max(1440).nullable(),
});

export const holidayCreateSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date'),
  label: z.string().trim().min(1).max(100),
});
export const holidayPrefillSchema = z.object({ year: z.number().int().min(2000).max(2100) });
