import { z } from 'zod';
import { objectIdSchema } from '../utils/objectId.js';

/** Deliberately has no time fields: the server decides when a clock-in happens. */
export const clockInSchema = z.object({
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  isTailgate: z.boolean().default(false),
  identityId: objectIdSchema.optional(),
});

export const syncEventsSchema = z.object({ accountId: objectIdSchema, events: z.array(z.object({
  eventId: z.string().uuid(),
  deviceId: z.string().uuid(),
  sessionId: z.string().uuid(),
  serverEntryId: objectIdSchema.optional(),
  sequence: z.number().int().nonnegative().safe(),
  action: z.enum(['in', 'out', 'discard']),
  identityId: objectIdSchema,
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  isTailgate: z.boolean(),
  recordedAt: z.string().datetime({ offset: true }),
}).strict()).min(1).max(100) }).strict();
