import { z } from 'zod';
import { objectIdSchema } from '../utils/objectId.js';

const name = z.string().trim().min(1, 'Required').max(120);
const address = z.string().trim().max(200);
const contractValue = z.number().min(0).max(1_000_000_000).multipleOf(0.01).nullable();

export const jobCreateSchema = z.object({
  name,
  address: address.optional(),
  zoneId: objectIdSchema,
  contractValue: contractValue.optional(),
  isCamp: z.boolean().optional(),
});

export const jobUpdateSchema = z
  .object({
    name: name.optional(),
    address: address.optional(),
    zoneId: objectIdSchema.optional(),
    contractValue: contractValue.optional(),
    isCamp: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const jobListQuerySchema = z.object({
  status: z.enum(['active', 'completed', 'all']).default('active'),
  q: z.string().max(100).optional(),
});
