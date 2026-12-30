import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  SESSION_HOURS: z.coerce.number().int().positive().default(168),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  // Legacy discard/alert threshold. It never restricts clocking out or switching tasks.
  SHORT_ENTRY_MINUTES: z.coerce.number().int().min(0).max(240).default(15),
  // Employee task switching. Defaults to on for development/test and OFF in production until rollout is approved.
  // Turning it off only stops NEW switches: accepted workdays and already-queued offline switches still complete.
  TASK_SWITCH_ENABLED: z.enum(['true', 'false']).optional(),
  // First organization-local workday priced from exact elapsed time. Earlier days (and every day while this is
  // unset) keep the original pricing, so regenerating an old report never changes its amounts.
  PAYROLL_EXACT_FROM: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date').optional().or(z.literal('').transform(() => undefined)),
  // Legacy incident photo directory. New photos are stored in MongoDB.
  UPLOAD_DIR: z.string().default('./uploads'),
  SEED_ORG_NAME: z.string().default('WSN'),
  SEED_ORG_TIMEZONE: z.string().default('America/Vancouver'),
  SEED_ADMIN_NAME: z.string().default('Admin'),
  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().min(10).optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
/** Read at call time so the capability always matches the current configuration. */
export const taskSwitchEnabled = () => (env.TASK_SWITCH_ENABLED ? env.TASK_SWITCH_ENABLED === 'true' : !isProd);
