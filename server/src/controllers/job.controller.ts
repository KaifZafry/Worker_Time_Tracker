import type { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { parseId } from '../utils/objectId.js';
import * as jobs from '../services/job.service.js';
import { jobListQuerySchema } from '../validators/job.validators.js';

const id = (req: Request) => parseId(req.params.id);

export const jobCtrl = {
  list: asyncHandler(async (req, res) => {
    const query = jobListQuerySchema.parse(req.query);
    res.json({ jobs: await jobs.listJobs(query) });
  }),
  create: asyncHandler(async (req, res) => res.status(201).json({ job: await jobs.createJob(req.body) })),
  update: asyncHandler(async (req, res) => res.json({ job: await jobs.updateJob(id(req), req.body) })),
  complete: asyncHandler(async (req, res) => res.json({ job: await jobs.setJobStatus(id(req), 'completed') })),
  reopen: asyncHandler(async (req, res) => res.json({ job: await jobs.setJobStatus(id(req), 'active') })),
};
