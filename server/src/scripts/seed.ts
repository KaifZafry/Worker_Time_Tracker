import { connectDb, disconnectDb } from '../config/db.js';
import { env } from '../config/env.js';
import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { hashPassword } from '../services/auth.service.js';

if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
  console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (min 10 chars) in server/.env');
  process.exit(1);
}

await connectDb(env.MONGODB_URI);

if (!(await Organization.exists({}))) {
  await Organization.create({ name: env.SEED_ORG_NAME, timezone: env.SEED_ORG_TIMEZONE });
  console.log(`Created organization "${env.SEED_ORG_NAME}" (${env.SEED_ORG_TIMEZONE})`);
}

const email = env.SEED_ADMIN_EMAIL.toLowerCase();
if (await User.exists({ email })) {
  console.log(`Admin ${email} already exists; nothing to do`);
} else {
  await User.create({
    name: env.SEED_ADMIN_NAME,
    email,
    role: 'admin',
    passwordHash: await hashPassword(env.SEED_ADMIN_PASSWORD),
  });
  console.log(`Created admin ${email}`);
}

await disconnectDb();
