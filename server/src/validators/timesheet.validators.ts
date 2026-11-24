import { z } from 'zod';
import { objectIdSchema } from '../utils/objectId.js';

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date');
/** Wall-clock time in the organization timezone, e.g. "2026-10-28T14:30". */
const localDateTimeStr = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Use YYYY-MM-DDTHH:mm');
const travel = z.number().int().min(0).max(1440);

export const timesheetQuerySchema = z.object({
  workerId: objectIdSchema.optional(),
  jobId: objectIdSchema.optional(),
  workTypeId: objectIdSchema.optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  edited: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export const reportQuerySchema = z.object({
  type: z.enum(['job', 'timecard', 'entries']),
  format: z.enum(['csv', 'xlsx']).default('csv'),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  jobId: objectIdSchema.optional(),
  workerId: objectIdSchema.optional(),
  workTypeId: objectIdSchema.optional(),
});

export const entryCreateSchema = z.object({
  workerId: objectIdSchema,
  identityId: objectIdSchema.optional(),
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  startedAt: localDateTimeStr,
  endedAt: localDateTimeStr,
  isTailgate: z.boolean().default(false),
  travelMinutes: travel.default(0),
});

export const entryUpdateSchema = z
  .object({
    jobId: objectIdSchema.optional(),
    workTypeId: objectIdSchema.optional(),
    startedAt: localDateTimeStr.optional(),
    endedAt: localDateTimeStr.optional(),
    isTailgate: z.boolean().optional(),
    travelMinutes: travel.optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .refine((v) => Object.keys(v).filter((k) => k !== 'reason').length > 0, 'Nothing to update');

export const historyQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(366).default(90) });
