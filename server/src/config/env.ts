import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  SESSION_HOURS: z.coerce.number().int().positive().default(168),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  // Sessions shorter than this cannot be closed; they must be continued or discarded. 0 disables the rule.
  SHORT_ENTRY_MINUTES: z.coerce.number().int().min(0).max(240).default(15),
  // Where incident photos are stored (local disk). Keep outside any publicly served directory.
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
