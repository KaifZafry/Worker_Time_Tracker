type Segment = { _id: unknown; startedAt: Date; workdayId?: unknown; workdayStartedAt?: Date | null };

/** Stable workday identifier. A legacy or single-task entry is its own workday. */
export const workdayKey = (e: Segment) => String(e.workdayId ?? e._id);

/** When the worker clocked in for the workday this segment belongs to. Decides its payroll day. */
export const workdayStart = (e: Pick<Segment, 'startedAt' | 'workdayStartedAt'>) => e.workdayStartedAt ?? e.startedAt;

/**
 * Entries whose WORKDAY started in the range. An overnight workday therefore stays whole on the day it
 * began, exactly as an unswitched overnight entry always has.
 */
export function workdayStartedIn(range: { $gte?: Date; $lt?: Date }) {
  return { $or: [{ workdayStartedAt: null, startedAt: range }, { workdayStartedAt: range }] };
}
