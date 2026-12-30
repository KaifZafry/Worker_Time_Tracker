import mongoose from 'mongoose';
import { Job, type JobStatus } from '../models/Job.js';
import { Zone } from '../models/Zone.js';
import { AppError } from '../utils/AppError.js';

const toCents = (dollars: number | null | undefined) => (dollars == null ? null : Math.round(dollars * 100));
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface JobStats {
  labourHours: number;
  labourMinutes: number;
  travelHours: number;
  loads: number;
  workers: number;
}

/**
 * Labour hours and distinct workers come from time entries (jobId, workerId, startedAt, endedAt).
 * Open entries (endedAt null) are excluded until they finish.
 * Travel hours are the sum of each entry's travelMinutes (set at clock-in). Loads are 0 until Q5 is defined.
 */
async function statsByJob(jobIds: mongoose.Types.ObjectId[]): Promise<Map<string, JobStats>> {
  const rows = await mongoose.connection
    .collection('timeentries')
    .aggregate<{ _id: mongoose.Types.ObjectId; ms: number; travelMin: number; workers: mongoose.Types.ObjectId[] }>([
      { $match: { jobId: { $in: jobIds }, voidedAt: null, endedAt: { $type: 'date' } } },
      {
        $group: {
          _id: '$jobId',
          ms: { $sum: { $subtract: ['$endedAt', '$startedAt'] } },
          travelMin: { $sum: '$travelMinutes' },
          workers: { $addToSet: '$workerId' },
        },
      },
    ])
    .toArray();
  return new Map(
    rows.map((r) => [
      r._id.toString(),
      {
        labourHours: Math.round((r.ms / 3_600_000) * 10) / 10,
        labourMinutes: Math.round(r.ms / 60_000),
        travelHours: Math.round((r.travelMin / 60) * 10) / 10,
        loads: 0,
        workers: r.workers.length,
      },
    ]),
  );
}

type JobLean = {
  _id: mongoose.Types.ObjectId;
  name: string;
  address?: string;
  zoneId: mongoose.Types.ObjectId;
  contractValueCents?: number | null;
  isCamp?: boolean;
  status: JobStatus;
};

function toDto(j: JobLean, zoneNames: Map<string, string>, stats: Map<string, JobStats>) {
  return {
    id: j._id.toString(),
    name: j.name,
    address: j.address ?? '',
    zone: { id: j.zoneId.toString(), name: zoneNames.get(j.zoneId.toString()) ?? '' },
    contractValue: j.contractValueCents == null ? null : j.contractValueCents / 100,
    isCamp: !!j.isCamp,
    status: j.status,
    stats: stats.get(j._id.toString()) ?? { labourHours: 0, labourMinutes: 0, travelHours: 0, loads: 0, workers: 0 },
  };
}

async function hydrate(jobs: JobLean[]) {
  const [zones, stats] = await Promise.all([
    Zone.find({ _id: { $in: [...new Set(jobs.map((j) => j.zoneId.toString()))] } }).lean(),
    statsByJob(jobs.map((j) => j._id)),
  ]);
  const zoneNames = new Map(zones.map((z) => [z._id.toString(), z.name]));
  return jobs.map((j) => toDto(j, zoneNames, stats));
}

async function assertZone(zoneId: string) {
  if (!(await Zone.exists({ _id: zoneId }))) throw AppError.badRequest('Zone does not exist');
}

export async function listJobs(opts: { status: JobStatus | 'all'; q?: string }) {
  const filter: Record<string, unknown> = {};
  if (opts.status !== 'all') filter.status = opts.status;
  if (opts.q?.trim()) {
    const rx = new RegExp(escapeRegex(opts.q.trim()), 'i');
    filter.$or = [{ name: rx }, { address: rx }];
  }
  const jobs = await Job.find(filter).collation({ locale: 'en', strength: 2 }).sort({ name: 1 }).lean();
  return hydrate(jobs as JobLean[]);
}

export async function getJob(id: string) {
  const job = await Job.findById(id).lean();
  if (!job) throw AppError.notFound('Job not found');
  return (await hydrate([job as JobLean]))[0]!;
}

export async function createJob(input: {
  name: string; address?: string; zoneId: string; contractValue?: number | null; isCamp?: boolean;
}) {
  await assertZone(input.zoneId);
  const job = await Job.create({
    name: input.name,
    address: input.address ?? '',
    zoneId: input.zoneId,
    contractValueCents: toCents(input.contractValue),
    isCamp: input.isCamp ?? false,
  });
  return getJob(job.id);
}

export async function updateJob(
  id: string,
  patch: { name?: string; address?: string; zoneId?: string; contractValue?: number | null; isCamp?: boolean },
) {
  const job = await Job.findById(id);
  if (!job) throw AppError.notFound('Job not found');
  if (patch.zoneId !== undefined) {
    await assertZone(patch.zoneId);
    job.zoneId = new mongoose.Types.ObjectId(patch.zoneId);
  }
  if (patch.name !== undefined) job.name = patch.name;
  if (patch.address !== undefined) job.address = patch.address;
  if (patch.contractValue !== undefined) job.contractValueCents = toCents(patch.contractValue);
  if (patch.isCamp !== undefined) job.isCamp = patch.isCamp;
  await job.save();
  return getJob(id);
}

export async function setJobStatus(id: string, status: JobStatus) {
  const res = await Job.updateOne(
    { _id: id },
    { $set: { status, completedAt: status === 'completed' ? new Date() : null } },
  );
  if (res.matchedCount === 0) throw AppError.notFound('Job not found');
  return getJob(id);
}
