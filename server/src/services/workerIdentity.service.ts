import { User } from '../models/User.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { AppError } from '../utils/AppError.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';

const dto = (i: InstanceType<typeof WorkerIdentity>) => ({
  id: i.id as string, accountId: i.accountId.toString(), name: i.name, label: i.label ?? '',
  hourlyRate: i.hourlyRateCents == null ? null : i.hourlyRateCents / 100, isActive: i.isActive, isLegacy: i.isLegacy,
});
const cents = (rate: number | null) => rate == null ? null : Math.round(rate * 100);

async function account(id: string) {
  const user = await User.findOne({ _id: id, role: 'worker' });
  if (!user) throw AppError.notFound('Worker not found');
  return user;
}

export async function listIdentities(accountId: string) {
  await account(accountId);
  return (await WorkerIdentity.find({ accountId }).sort({ isLegacy: -1, name: 1 })).map(dto);
}

export async function createIdentity(accountId: string, input: { name: string; label: string; hourlyRate: number | null }) {
  return withAttendanceTransaction(accountId, async () => {
    const rate = cents(input.hourlyRate);
    const identity = await WorkerIdentity.create({ accountId, name: input.name, label: input.label, hourlyRateCents: rate,
      rateHistory: [{ effectiveAt: new Date(), hourlyRateCents: rate }] });
    return dto(identity);
  });
}

export async function updateIdentity(accountId: string, identityId: string, input: { name?: string; label?: string; hourlyRate?: number | null; isActive?: boolean }) {
  return withAttendanceTransaction(accountId, async () => {
  const identity = await WorkerIdentity.findOne({ _id: identityId, accountId });
  if (!identity) throw AppError.notFound('Worker identity not found');
  if (input.name !== undefined) identity.name = input.name;
  if (input.label !== undefined) identity.label = input.label;
  if (input.isActive !== undefined) identity.isActive = input.isActive;
  if (input.hourlyRate !== undefined) {
    const rate = cents(input.hourlyRate);
    if (rate !== identity.hourlyRateCents) {
      const now = new Date();
      const latest = identity.rateHistory.reduce((n, v) => Math.max(n, v.effectiveAt.getTime()), -Infinity);
      if (latest >= now.getTime()) throw AppError.conflict('Rate changed recently; retry');
      identity.rateHistory.push({ effectiveAt: now, hourlyRateCents: rate });
      identity.hourlyRateCents = rate;
      if (identity.isLegacy) await User.updateOne({ _id: accountId, role: 'worker' }, { $set: { hourlyRateCents: rate } });
    }
  }
  try { await identity.save(); } catch (err) {
    if ((err as { name?: string }).name === 'VersionError') throw AppError.conflict('Identity changed concurrently; reload and retry');
    throw err;
  }
  return dto(identity);
  });
}

export async function deleteIdentity(accountId: string, identityId: string) {
  return withAttendanceTransaction(accountId, async () => {
  const identity = await WorkerIdentity.findOne({ _id: identityId, accountId });
  if (!identity) throw AppError.notFound('Worker identity not found');
  // Retain identities and their history once created; deactivation preserves auditability.
  if (identity.isLegacy || await TimeEntry.exists({ identityId: identity._id })) throw AppError.conflict('Identity has history; deactivate it instead');
  await identity.deleteOne();
  });
}
