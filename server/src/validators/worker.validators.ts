import { z } from 'zod';
import { objectIdSchema } from '../utils/objectId.js';

/** Deliberately has no time fields: the server decides when a clock-in happens. */
export const clockInSchema = z.object({
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  isTailgate: z.boolean().default(false),
  identityId: objectIdSchema.optional(),
});

/** No times, identity or rate: the server keeps those from the running workday. */
export const switchTaskSchema = z.object({
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  expectedEntryId: objectIdSchema,
  transitionId: z.string().uuid(),
}).strict();

export const taskCorrectionSchema = z.object({
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  reason: z.string().trim().min(3, 'Explain the correction').max(200),
  // The `version` returned with the history entry; guards against correcting a record that has since changed.
  expectedVersion: z.string().datetime(),
}).strict();

export const syncEventsSchema = z.object({ accountId: objectIdSchema, events: z.array(z.object({
  eventId: z.string().uuid(),
  deviceId: z.string().uuid(),
  sessionId: z.string().uuid(),
  serverEntryId: objectIdSchema.optional(),
  sequence: z.number().int().nonnegative().safe(),
  action: z.enum(['in', 'switch', 'out', 'discard']),
  identityId: objectIdSchema,
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  isTailgate: z.boolean(),
  recordedAt: z.string().datetime({ offset: true }),
  predecessorId: z.string().uuid().optional(),
}).strict().refine((e) => (e.action === 'switch' ? !!e.predecessorId !== !!e.serverEntryId : !e.predecessorId), 'A task switch must reference exactly one preceding task')).min(1).max(100) }).strict();
