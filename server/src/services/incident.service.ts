import type { Readable } from 'node:stream';
import { Incident } from '../models/Incident.js';
import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { User, type UserDoc } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { dayStartOf, localDate, shiftDate } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';
import { emitToAdmins } from './realtime.service.js';
import { deletePhotos, openPhoto, savePhoto, sniffImage } from './storage.service.js';

export async function createIncident(
  worker: UserDoc,
  input: { description: string; jobId?: string },
  files: { buffer: Buffer }[],
) {
  // Validate every file by content before writing anything.
  const kinds = files.map((f) => sniffImage(f.buffer));
  if (kinds.some((k) => !k)) throw AppError.badRequest('Only JPEG, PNG or WebP photos are allowed');

  let jobId = input.jobId ?? null;
  if (jobId) {
    if (!(await Job.exists({ _id: jobId }))) throw AppError.badRequest('Job does not exist');
  } else {
    // Default to the job the worker is currently clocked into, if any.
    jobId = (await TimeEntry.findOne({ workerId: worker._id, endedAt: null }, 'jobId').lean())?.jobId.toString() ?? null;
  }

  const saved: string[] = [];
  try {
    const photos = [];
    for (const [i, f] of files.entries()) {
      const kind = kinds[i]!;
      const key = await savePhoto(f.buffer, kind);
      saved.push(key);
      photos.push({ key, contentType: kind.contentType, size: f.buffer.length });
    }
    const incident = await Incident.create({ workerId: worker._id, jobId, description: input.description, photos });
    emitToAdmins();
    return { id: incident.id as string, photoCount: photos.length };
  } catch (err) {
    await deletePhotos(saved).catch((cleanupError: unknown) => console.error('Incident photo cleanup failed', cleanupError));
    throw err;
  }
}

export async function listIncidents(range: { from?: string; to?: string }) {
  const tz = await getOrgTimezone();
  const to = range.to ?? localDate(new Date(), tz);
  const from = range.from ?? to;
  if (from > to) throw AppError.badRequest('"from" must not be after "to"');
  const incidents = await Incident.find({ createdAt: { $gte: dayStartOf(from, tz), $lt: dayStartOf(shiftDate(to, 1), tz) } })
    .sort({ createdAt: -1 })
    .lean();
  return { timezone: tz, range: { from, to }, incidents: await toDtos(incidents) };
}

async function toDtos(incidents: Record<string, any>[]) {
  const userIds = [...new Set(incidents.flatMap((i) => [i.workerId, i.acknowledgedBy].filter(Boolean).map(String)))];
  const jobIds = [...new Set(incidents.map((i) => i.jobId).filter(Boolean).map(String))];
  const [users, jobs] = await Promise.all([User.find({ _id: { $in: userIds } }, 'name').lean(), Job.find({ _id: { $in: jobIds } }, 'name').lean()]);
  const uName = new Map(users.map((u) => [u._id.toString(), u.name]));
  const jName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  return incidents.map((i) => ({
    id: String(i._id),
    worker: { id: String(i.workerId), name: uName.get(String(i.workerId)) ?? '' },
    job: i.jobId ? { id: String(i.jobId), name: jName.get(String(i.jobId)) ?? '' } : null,
    description: i.description as string,
    createdAt: (i.createdAt as Date).toISOString(),
    status: i.status as 'open' | 'acknowledged',
    acknowledgedBy: i.acknowledgedBy ? uName.get(String(i.acknowledgedBy)) ?? null : null,
    photos: (i.photos as { contentType: string }[]).map((_, n) => `/api/admin/incidents/${i._id}/photos/${n}`),
  }));
}

export async function acknowledgeIncident(id: string, adminId: string) {
  const res = await Incident.updateOne(
    { _id: id, status: 'open' },
    { $set: { status: 'acknowledged', acknowledgedBy: adminId, acknowledgedAt: new Date() } },
  );
  if (res.matchedCount === 0 && !(await Incident.exists({ _id: id }))) throw AppError.notFound('Incident not found');
  emitToAdmins(); // idempotent: acknowledging twice is harmless
}

export async function getPhotoStream(id: string, index: number): Promise<{ stream: Readable; contentType: string }> {
  const incident = await Incident.findById(id, 'photos').lean();
  const photo = incident?.photos[index];
  if (!photo) throw AppError.notFound('Photo not found');
  const stream = await openPhoto(photo.key);
  if (!stream) throw AppError.notFound('Photo not found');
  return { stream, contentType: photo.contentType };
}
