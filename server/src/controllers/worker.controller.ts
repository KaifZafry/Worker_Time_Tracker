import { asyncHandler } from '../utils/asyncHandler.js';
import * as clock from '../services/clock.service.js';
import * as sick from '../services/sick.service.js';
import { workerHistory } from '../services/history.service.js';
import { historyQuerySchema } from '../validators/timesheet.validators.js';
import { syncAttendance } from '../services/attendanceSync.service.js';
import { correctTask } from '../services/taskCorrection.service.js';
import { parseId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';
import { OfflineResolution } from '../models/OfflineResolution.js';
import { z } from 'zod';

export const clockCtrl = {
  status: asyncHandler(async (req, res) => res.json(await clock.getClockStatus(req.user!))),
  in: asyncHandler(async (req, res) => res.status(201).json(await clock.clockIn(req.user!, req.body))),
  out: asyncHandler(async (req, res) => res.json(await clock.clockOut(req.user!))),
  switchTask: asyncHandler(async (req, res) => res.json(await clock.switchTask(req.user!, req.body))),
  sync: asyncHandler(async (req, res) => {
    if (req.body.accountId !== req.user!.id) throw AppError.forbidden('Queued attendance belongs to another account');
    res.json(await syncAttendance(req.user!, req.body.events));
  }),
  resolutionStatus: asyncHandler(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string().regex(/^[0-9a-f]{24}$/i)).max(100) }).strict().parse(req.body);
    const resolutions = await OfflineResolution.find({ _id: { $in: ids }, accountId: req.user!._id }).lean();
    res.json({ resolutions: resolutions.map(r => ({ id: r._id.toString(), entryId: r.reversedAt ? null : r.entryId.toString(), reversed: !!r.reversedAt })) });
  }),
  discard: asyncHandler(async (req, res) => res.json(await clock.discardSession(req.user!))),
  jobs: asyncHandler(async (req, res) => res.json({ jobs: await clock.pickerJobs(req.user!) })),
  workTypes: asyncHandler(async (_req, res) => res.json({ workTypes: await clock.pickerWorkTypes() })),
  recordSick: asyncHandler(async (req, res) => res.status(201).json({ sick: await sick.recordSickDay(req.user!) })),
};

export const historyCtrl = {
  get: asyncHandler(async (req, res) => {
    const { days } = historyQuerySchema.parse(req.query);
    res.json(await workerHistory(req.user!, days));
  }),
  /** 200 when applied; 202 when it needs an admin because the period is finalized. */
  correctTask: asyncHandler(async (req, res) => {
    const result = await correctTask(req.user!, parseId(req.params.entryId), req.body);
    res.status(result.status === 'pending' ? 202 : 200).json(result);
  }),
};
