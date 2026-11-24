import type { Types } from 'mongoose';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { AppError } from '../utils/AppError.js';

export type RateVersion = { effectiveAt: Date; hourlyRateCents: number | null };

/** Null is a known unset rate; undefined means the period is not known. */
export function rateAt(history: readonly RateVersion[], instant: Date): number | null | undefined {
  const at = instant.getTime();
  if (!Number.isFinite(at)) throw new Error('Invalid rate lookup timestamp');
  let chosen: RateVersion | undefined;
  for (const version of history) {
    if (version.effectiveAt.getTime() <= at && (!chosen || version.effectiveAt > chosen.effectiveAt)) chosen = version;
  }
  return chosen?.hourlyRateCents;
}

/**
 * Updates the current rate and history in one document write. Mongoose's
 * optimistic concurrency rejects a concurrent administrator's stale update.
 * Effective dates are server-generated; callers cannot backdate a rate.
 */
export async function changeIdentityRate(identityId: string | Types.ObjectId, cents: number | null) {
  if (cents !== null && (!Number.isSafeInteger(cents) || cents < 0)) throw AppError.badRequest('Invalid hourly rate');
  const identity = await WorkerIdentity.findById(identityId);
  if (!identity) throw AppError.notFound('Worker identity not found');
  const now = new Date();
  const latest = identity.rateHistory.reduce((n, v) => Math.max(n, v.effectiveAt.getTime()), -Infinity);
  if (latest >= now.getTime()) throw AppError.conflict('Rate changed recently; retry');
  identity.rateHistory.push({ effectiveAt: now, hourlyRateCents: cents });
  identity.hourlyRateCents = cents;
  try {
    await identity.save();
  } catch (err) {
    if ((err as { name?: string }).name === 'VersionError') throw AppError.conflict('Rate changed concurrently; reload and retry');
    throw err;
  }
  return identity;
}
