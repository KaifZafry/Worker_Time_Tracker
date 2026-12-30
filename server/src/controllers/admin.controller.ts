import type { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler.js';
import { parseId } from '../utils/objectId.js';
import * as workTypes from '../services/workType.service.js';
import * as workers from '../services/worker.service.js';
import * as zones from '../services/zone.service.js';
import * as holidays from '../services/holiday.service.js';
import * as identities from '../services/workerIdentity.service.js';
import { z } from 'zod';
import * as corrections from '../services/taskCorrection.service.js';
import * as payrollLock from '../services/payrollLock.service.js';
import * as offlineReview from '../services/offlineReview.service.js';

const id = (req: Request) => parseId(req.params.id);

export const offlineReviewCtrl = {
  list: asyncHandler(async (req, res) => {
    const objectId = z.string().regex(/^[0-9a-f]{24}$/i);
    const filters = z.object({ page: z.coerce.number().int().min(1).max(100000).optional(), status: z.enum(['outstanding', 'all', 'pending', 'reviewed', 'resolved', 'reversed', 'synced', 'closed']).optional(), workerId: objectId.optional(), identityId: objectId.optional(), from: z.string().datetime().optional(), to: z.string().datetime().optional() }).strict().parse(req.query);
    res.json(await offlineReview.listOfflineReview(filters));
  }),
  review: asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().min(1).max(500), correctionEntryId: z.string().regex(/^[0-9a-f]{24}$/i).optional() }).strict().parse(req.body);
    res.json(await offlineReview.reviewOfflineItem(id(req), req.user!.id, body.note, body.correctionEntryId));
  }),
  resolve: asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().min(1).max(500), correctionEntryId: z.string().regex(/^[0-9a-f]{24}$/i) }).strict().parse(req.body);
    res.json(await offlineReview.resolveOfflineItem(id(req), req.user!.id, body.note, body.correctionEntryId));
  }),
  close: asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().min(1).max(500), wholeWorkday: z.boolean().optional() }).strict().parse(req.body);
    res.json(await offlineReview.closeOfflineItem(id(req), req.user!.id, body.note, body.wholeWorkday));
  }),
  reverse: asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().min(1).max(500), expectedEntryId: z.string().regex(/^[0-9a-f]{24}$/i) }).strict().parse(req.body);
    res.json(await offlineReview.reverseOfflineResolution(id(req), req.user!.id, body.note, body.expectedEntryId));
  }),
  replace: asyncHandler(async (req, res) => {
    const body = z.object({ note: z.string().trim().min(1).max(500), correctionEntryId: z.string().regex(/^[0-9a-f]{24}$/i) }).strict().parse(req.body);
    res.json(await offlineReview.replaceOfflineResolution(id(req), req.user!.id, body.note, body.correctionEntryId));
  }),
};

const lockDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date');
export const payrollCtrl = {
  getLock: asyncHandler(async (_req, res) => res.json(await payrollLock.describePayrollLock())),
  setLock: asyncHandler(async (req, res) => {
    const body = z.object({ lockedThrough: lockDate.nullable(), note: z.string().trim().min(1).max(200) }).strict().parse(req.body);
    res.json(await payrollLock.setPayrollLock(req.user!.id, body.lockedThrough, body.note));
  }),
};

const decision = z.object({ note: z.string().trim().min(1).max(200) }).strict();
export const correctionCtrl = {
  list: asyncHandler(async (_req, res) => res.json({ corrections: await corrections.listPendingCorrections() })),
  approve: asyncHandler(async (req, res) => res.json(await corrections.decideCorrection(id(req), req.user!.id, 'approved', decision.parse(req.body).note))),
  reject: asyncHandler(async (req, res) => res.json(await corrections.decideCorrection(id(req), req.user!.id, 'rejected', decision.parse(req.body).note))),
};

export const workTypeCtrl = {
  list: asyncHandler(async (_req, res) => res.json({ workTypes: await workTypes.listWorkTypes() })),
  create: asyncHandler(async (req, res) =>
    res.status(201).json({ workType: await workTypes.createWorkType(req.body.name) })),
  update: asyncHandler(async (req, res) => res.json({ workType: await workTypes.updateWorkType(id(req), req.body) })),
};

export const workerCtrl = {
  list: asyncHandler(async (_req, res) => res.json({ workers: await workers.listWorkers() })),
  create: asyncHandler(async (req, res) => res.status(201).json({ worker: await workers.createWorker(req.body) })),
  update: asyncHandler(async (req, res) => res.json({ worker: await workers.updateWorker(id(req), req.body) })),
  resetPassword: asyncHandler(async (req, res) => {
    await workers.resetPassword(id(req), req.body.password);
    res.status(204).end();
  }),
  deactivate: asyncHandler(async (req, res) => res.json({ worker: await workers.setActive(id(req), false) })),
  activate: asyncHandler(async (req, res) => res.json({ worker: await workers.setActive(id(req), true) })),
  remove: asyncHandler(async (req, res) => {
    await workers.deleteWorker(id(req));
    res.status(204).end();
  }),
};

export const identityCtrl = {
  verifyLegacy: asyncHandler(async (req, res) => {
    const body = z.object({ hourlyRate: z.number().min(0).max(100000).nullable() }).strict().parse(req.body);
    res.json(await identities.verifyLegacyBaseline(id(req), req.user!.id, body.hourlyRate));
  }),
  list: asyncHandler(async (req, res) => res.json({ identities: await identities.listIdentities(id(req)) })),
  create: asyncHandler(async (req, res) => res.status(201).json({ identity: await identities.createIdentity(id(req), req.body) })),
  update: asyncHandler(async (req, res) => res.json({ identity: await identities.updateIdentity(id(req), parseId(req.params.identityId), req.body) })),
  remove: asyncHandler(async (req, res) => { await identities.deleteIdentity(id(req), parseId(req.params.identityId)); res.status(204).end(); }),
};

export const zoneCtrl = {
  list: asyncHandler(async (_req, res) => res.json(await zones.listZonesWithTravel())),
  create: asyncHandler(async (req, res) => res.status(201).json({ zone: await zones.createZone(req.body.name) })),
  rename: asyncHandler(async (req, res) => res.json({ zone: await zones.renameZone(id(req), req.body.name) })),
  remove: asyncHandler(async (req, res) => {
    await zones.deleteZone(id(req));
    res.status(204).end();
  }),
  setTravel: asyncHandler(async (req, res) => {
    const { zoneAId, zoneBId, minutes } = req.body;
    res.json({ travelTime: await zones.setTravelTime(zoneAId, zoneBId, minutes) });
  }),
};

export const holidayCtrl = {
  list: asyncHandler(async (_req, res) => res.json({ holidays: await holidays.listHolidays() })),
  create: asyncHandler(async (req, res) =>
    res.status(201).json({ holiday: await holidays.createHoliday(req.body.date, req.body.label) })),
  remove: asyncHandler(async (req, res) => {
    await holidays.deleteHoliday(id(req));
    res.status(204).end();
  }),
  prefillBc: asyncHandler(async (req, res) => res.json({ holidays: await holidays.prefillBc(req.body.year) })),
};
