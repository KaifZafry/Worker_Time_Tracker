import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { User } from '../src/models/User.js';
import { WorkerIdentity } from '../src/models/WorkerIdentity.js';
import { TimeEntry } from '../src/models/TimeEntry.js';
import { withAttendanceTransaction } from '../src/services/attendanceTransaction.service.js';
import { changeIdentityRate, rateAt } from '../src/services/identityRate.service.js';
import { migrateLegacyIdentity } from '../src/services/identityMigration.service.js';

let replica: MongoMemoryReplSet;
beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri());
  await Promise.all([User.init(), WorkerIdentity.init()]);
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await replica?.stop();
});

describe('attendance transaction primitive', () => {
  it('serializes concurrent transactions for the same account', async () => {
    const user = await User.create({ name: 'Worker', email: 'lock@example.test', role: 'worker', passwordHash: 'unused', hourlyRateCents: 0 });
    const update = () => withAttendanceTransaction(user._id, async (session) => {
      const current = await User.findById(user._id).session(session).orFail();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await User.updateOne({ _id: user._id }, { $set: { hourlyRateCents: (current.hourlyRateCents ?? 0) + 1 } }, { session });
    });
    await Promise.all([update(), update()]);
    expect((await User.findById(user._id))?.hourlyRateCents).toBe(2);
  }, 30_000);

  it('rolls back a failed transaction', async () => {
    const user = await User.create({ name: 'Worker', email: 'rollback@example.test', role: 'worker', passwordHash: 'unused', hourlyRateCents: 100 });
    await expect(withAttendanceTransaction(user._id, async (session) => {
      await User.updateOne({ _id: user._id }, { $set: { hourlyRateCents: 200 } }, { session });
      throw new Error('interrupted');
    })).rejects.toThrow('interrupted');
    expect((await User.findById(user._id))?.hourlyRateCents).toBe(100);
  });
});

describe('identity rate storage', () => {
  it('retains the old rate after an update', async () => {
    const identity = await WorkerIdentity.create({ accountId: new mongoose.Types.ObjectId(), name: 'Carpenter', hourlyRateCents: 3000,
      rateHistory: [{ effectiveAt: new Date('2025-01-01T00:00:00Z'), hourlyRateCents: 3000 }] });
    const before = new Date();
    const updated = await changeIdentityRate(identity._id, 4500);
    const history = updated.rateHistory.map((version) => ({ effectiveAt: version.effectiveAt, hourlyRateCents: version.hourlyRateCents ?? null }));
    expect(rateAt(history, new Date('2025-06-01T00:00:00Z'))).toBe(3000);
    expect(rateAt(history, new Date(Date.now() + 1000))).toBe(4500);
    expect(updated.rateHistory[1]!.effectiveAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  });
});

describe('legacy identity migration', () => {
  it('is idempotent and preserves timestamps and rate snapshots', async () => {
    const user = await User.create({ name: 'Legacy', email: 'migration@example.test', role: 'worker', passwordHash: 'unused', hourlyRateCents: 4500 });
    const start = new Date('2025-03-01T08:00:00Z');
    const end = new Date('2025-03-01T12:00:00Z');
    const entry = await TimeEntry.create({ workerId: user._id, jobId: new mongoose.Types.ObjectId(), workTypeId: new mongoose.Types.ObjectId(),
      zoneId: new mongoose.Types.ObjectId(), startedAt: start, endedAt: end, hourlyRateCentsSnapshot: 3000 });
    const first = await migrateLegacyIdentity(user.id);
    const second = await migrateLegacyIdentity(user.id);
    expect(first.entriesUpdated).toBe(1);
    expect(second).toEqual({ identityId: first.identityId, entriesUpdated: 0 });
    const saved = await TimeEntry.findById(entry._id).orFail();
    expect(saved.identityId?.toString()).toBe(first.identityId);
    expect(saved.startedAt).toEqual(start);
    expect(saved.endedAt).toEqual(end);
    expect(saved.hourlyRateCentsSnapshot).toBe(3000);
    const identity = await WorkerIdentity.findById(first.identityId).orFail();
    expect(identity.rateHistory[0]?.hourlyRateCents).toBe(4500);
    expect(identity.rateHistory[0]!.effectiveAt.getTime()).toBeGreaterThan(start.getTime());
  });
});
