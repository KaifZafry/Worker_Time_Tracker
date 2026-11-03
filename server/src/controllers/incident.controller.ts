import type { Request } from 'express';
import { z } from 'zod';
import * as dashboard from '../services/dashboard.service.js';
import * as incidents from '../services/incident.service.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { objectIdSchema, parseId } from '../utils/objectId.js';

const createSchema = z.object({
  description: z.string().trim().min(1, 'Describe what happened').max(2000),
  jobId: objectIdSchema.optional().or(z.literal('').transform(() => undefined)),
});
const rangeSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
const dismissSchema = z.object({ kind: z.enum(dashboard.DISMISSIBLE_KINDS), refId: objectIdSchema });

const id = (req: Request) => parseId(req.params.id);

export const incidentCtrl = {
  /** Worker: multipart form with `description`, optional `jobId`, and up to 5 `photos`. */
  create: asyncHandler(async (req, res) => {
    const input = createSchema.parse(req.body);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    res.status(201).json({ incident: await incidents.createIncident(req.user!, input, files) });
  }),

  list: asyncHandler(async (req, res) => res.json(await incidents.listIncidents(rangeSchema.parse(req.query)))),

  acknowledge: asyncHandler(async (req, res) => {
    await incidents.acknowledgeIncident(id(req), req.user!.id);
    res.status(204).end();
  }),

  photo: asyncHandler(async (req, res) => {
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index > 9) throw AppError.notFound('Photo not found');
    const { stream, contentType } = await incidents.getPhotoStream(id(req), index);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }),
};

export const dashboardCtrl = {
  get: asyncHandler(async (_req, res) => res.json(await dashboard.getDashboard())),
  dismissAlert: asyncHandler(async (req, res) => {
    const { kind, refId } = dismissSchema.parse(req.body);
    await dashboard.dismissAlert(req.user!.id, kind, refId);
    res.status(204).end();
  }),
};
