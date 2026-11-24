import mongoose from 'mongoose';
import { connectDb, disconnectDb } from '../config/db.js';
import { env } from '../config/env.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { User } from '../models/User.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { migrateLegacyIdentity } from '../services/identityMigration.service.js';

const apply = process.argv.includes('--apply');
// Loading models must not make the dry run create indexes.
mongoose.set('autoIndex', false);
await connectDb(env.MONGODB_URI);
try {
  // Index creation is deliberate, before processing; duplicate legacy records
  // must be resolved before migration rather than silently selected.
  if (apply) await WorkerIdentity.createIndexes();
  const accounts = await User.find({ role: 'worker' }, '_id').sort({ _id: 1 }).lean();
  const missing = await TimeEntry.countDocuments({ identityId: null });
  console.log(`${accounts.length} worker accounts; ${missing} entries without an identity. ${apply ? 'Applying migration.' : 'Dry run only.'}`);
  if (apply) {
    let updated = 0;
    for (const account of accounts) updated += (await migrateLegacyIdentity(account._id.toString())).entriesUpdated;
    const remaining = await TimeEntry.countDocuments({ identityId: null });
    console.log(`Updated ${updated} entries; ${remaining} remain without an identity.`);
    if (remaining) {
      console.error('Entries remain unassigned. Investigate orphaned worker references before enabling identity-aware attendance.');
      process.exitCode = 1;
    }
  }
} finally {
  await disconnectDb();
}
