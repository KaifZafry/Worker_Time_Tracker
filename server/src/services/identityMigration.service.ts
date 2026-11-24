import { TimeEntry } from '../models/TimeEntry.js';
import { User } from '../models/User.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';

/** Run with all application writers stopped. The legacy rate before this instant is unknown. */
export async function migrateLegacyIdentity(accountId: string): Promise<{ identityId: string; entriesUpdated: number }> {
  return withAttendanceTransaction(accountId, async () => {
    const user = await User.findOne({ _id: accountId, role: 'worker' }).orFail();
    let identity = await WorkerIdentity.findOne({ accountId: user._id, isLegacy: true });
    if (!identity) {
      const now = new Date();
      identity = await WorkerIdentity.create({
        accountId: user._id,
        name: user.name,
        hourlyRateCents: user.hourlyRateCents ?? null,
        isActive: user.isActive,
        isLegacy: true,
        rateHistory: [{ effectiveAt: now, hourlyRateCents: user.hourlyRateCents ?? null }],
      });
    }
    const updated = await TimeEntry.updateMany(
      { workerId: user._id, identityId: null },
      { $set: { identityId: identity._id } },
      { timestamps: false },
    );
    return { identityId: identity.id as string, entriesUpdated: updated.modifiedCount };
  });
}
