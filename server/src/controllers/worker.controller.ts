import { asyncHandler } from '../utils/asyncHandler.js';
import * as clock from '../services/clock.service.js';
import * as sick from '../services/sick.service.js';
import { workerHistory } from '../services/history.service.js';
import { historyQuerySchema } from '../validators/timesheet.validators.js';

export const clockCtrl = {
  status: asyncHandler(async (req, res) => res.json(await clock.getClockStatus(req.user!))),
  in: asyncHandler(async (req, res) => res.status(201).json(await clock.clockIn(req.user!, req.body))),
  out: asyncHandler(async (req, res) => res.json(await clock.clockOut(req.user!))),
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
};
