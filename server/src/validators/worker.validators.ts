import { z } from 'zod';
import { objectIdSchema } from '../utils/objectId.js';

/** Deliberately has no time fields: the server decides when a clock-in happens. */
export const clockInSchema = z.object({
  jobId: objectIdSchema,
  workTypeId: objectIdSchema,
  isTailgate: z.boolean().default(false),
});
