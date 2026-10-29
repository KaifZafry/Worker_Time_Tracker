import type { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { parseId } from '../utils/objectId.js';
import { buildReport } from '../services/reports/index.js';
import * as timesheet from '../services/timesheet.service.js';
import { reportQuerySchema, timesheetQuerySchema } from '../validators/timesheet.validators.js';

const id = (req: Request) => parseId(req.params.id);

export const timesheetCtrl = {
  list: asyncHandler(async (req, res) => res.json(await timesheet.queryTimesheet(timesheetQuerySchema.parse(req.query)))),

  create: asyncHandler(async (req, res) =>
    res.status(201).json({ entry: await timesheet.createEntry(req.user!.id, req.body) })),

  update: asyncHandler(async (req, res) =>
    res.json({ entry: await timesheet.updateEntry(req.user!.id, id(req), req.body) })),

  audit: asyncHandler(async (req, res) => res.json({ audit: await timesheet.listAudit(id(req)) })),

  /** Downloads one of the three reports (job, time card, flat entries) as CSV or Excel. */
  report: asyncHandler(async (req, res) => {
    const file = await buildReport(reportQuerySchema.parse(req.query));
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.body);
  }),
};
