import mongoose from 'mongoose';
import { User, type UserDoc } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { hashPassword } from './auth.service.js';
import { currentYear, sickDaysUsed } from './sick.service.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { OfflineReview } from '../models/OfflineReview.js';

export function toWorkerDto(u: UserDoc, sickDaysUsed = 0) {
  return {
    sickDaysUsed,
    id: u.id as string,
    name: u.name,
    email: u.email,
    phone: u.phone ?? '',
    hourlyRate: u.hourlyRateCents == null ? null : u.hourlyRateCents / 100,
    sickDaysAllowed: u.sickDaysAllowed,
    isActive: u.isActive,
  };
}

const toCents = (dollars: number | null | undefined) => (dollars == null ? null : Math.round(dollars * 100));

async function findWorker(id: string): Promise<UserDoc> {
  // Scoped to role=worker so these endpoints can never touch an admin account.
  const u = await User.findOne({ _id: id, role: 'worker' });
  if (!u) throw AppError.notFound('Worker not found');
  return u;
}

async function assertEmailFree(email: string, exceptId?: string) {
  const clash = await User.exists({ email: email.toLowerCase(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) });
  if (clash) throw AppError.conflict('A user with that email already exists');
}

export async function listWorkers() {
  const docs = await User.find({ role: 'worker' }).collation({ locale: 'en', strength: 2 }).sort({ name: 1 });
  const used = await sickDaysUsed(docs.map((d) => d._id), await currentYear());
  return docs.map((d) => toWorkerDto(d, used.get(d.id) ?? 0));
}

export async function createWorker(input: {
  name: string;
  email: string;
  password: string;
  phone?: string;
  hourlyRate?: number | null;
}) {
  await assertEmailFree(input.email);
  const u = await User.create({
    name: input.name,
    email: input.email,
    phone: input.phone || undefined,
    role: 'worker',
    hourlyRateCents: toCents(input.hourlyRate),
    passwordHash: await hashPassword(input.password),
  });
  return toWorkerDto(u);
}

export async function updateWorker(
  id: string,
  patch: { name?: string; email?: string; phone?: string; hourlyRate?: number | null; sickDaysAllowed?: number },
) {
  return withAttendanceTransaction(id, async () => {
  const u = await findWorker(id);
  if (patch.email !== undefined) {
    await assertEmailFree(patch.email, id);
    u.email = patch.email;
  }
  if (patch.name !== undefined) u.name = patch.name;
  if (patch.phone !== undefined) u.phone = patch.phone || undefined;
  if (patch.hourlyRate !== undefined) {
    const rate = toCents(patch.hourlyRate);
    const legacy = await WorkerIdentity.findOne({ accountId: u._id, isLegacy: true });
    if (legacy && rate !== legacy.hourlyRateCents) {
      const now = new Date();
      const latest = legacy.rateHistory.reduce((n, v) => Math.max(n, v.effectiveAt.getTime()), -Infinity);
      if (latest >= now.getTime()) throw AppError.conflict('Rate changed recently; retry');
      legacy.hourlyRateCents = rate;
      legacy.rateHistory.push({ effectiveAt: now, hourlyRateCents: rate });
      await legacy.save();
    }
    u.hourlyRateCents = rate;
  }
  if (patch.sickDaysAllowed !== undefined) u.sickDaysAllowed = patch.sickDaysAllowed;
  await u.save();
  return toWorkerDto(u);
  });
}

export async function resetPassword(id: string, password: string) {
  const u = await findWorker(id);
  u.passwordHash = await hashPassword(password);
  u.tokenVersion += 1; // signs the worker out everywhere
  await u.save();
}

export async function setActive(id: string, isActive: boolean) {
  const u = await findWorker(id);
  u.isActive = isActive;
  if (!isActive) u.tokenVersion += 1;
  await u.save();
  return toWorkerDto(u);
}

/** Hard delete only while the worker has no recorded time; otherwise deactivate instead. */
export async function deleteWorker(id: string) {
  return withAttendanceTransaction(id, async (session) => {
  const u = await findWorker(id);
  const entries = await mongoose.connection.collection('timeentries').countDocuments({ workerId: u._id }, { limit: 1, session });
  if (entries > 0) throw AppError.conflict('Worker has time entries; deactivate instead of deleting');
  if (await WorkerIdentity.exists({ accountId: u._id })) throw AppError.conflict('Worker has identities; deactivate instead of deleting');
  if (await OfflineReview.exists({ accountId: u._id })) throw AppError.conflict('Worker has offline attendance reviews; deactivate instead of deleting');
  await u.deleteOne();
  });
}
