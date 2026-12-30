import { Router } from 'express';
import { clockCtrl, historyCtrl } from '../controllers/worker.controller.js';
import rateLimit from 'express-rate-limit';
import { incidentCtrl } from '../controllers/incident.controller.js';
import { photoUpload } from '../middleware/upload.js';
import { validateBody } from '../middleware/validate.js';
import { clockInSchema, switchTaskSchema, syncEventsSchema, taskCorrectionSchema } from '../validators/worker.validators.js';

/** Mounted under /api/worker behind requireAuth + requireRole('worker'). */
export const workerRoutes = Router();

workerRoutes.get('/clock', clockCtrl.status);
workerRoutes.post('/clock/in', validateBody(clockInSchema), clockCtrl.in);
workerRoutes.post('/clock/switch-task', validateBody(switchTaskSchema), clockCtrl.switchTask);
workerRoutes.post('/clock/out', clockCtrl.out);
workerRoutes.post('/clock/sync', validateBody(syncEventsSchema), clockCtrl.sync);
workerRoutes.post('/clock/resolutions', clockCtrl.resolutionStatus);
workerRoutes.post('/clock/discard', clockCtrl.discard);
workerRoutes.get('/jobs', clockCtrl.jobs);
workerRoutes.get('/work-types', clockCtrl.workTypes);
workerRoutes.post('/sick-days', clockCtrl.recordSick);
workerRoutes.get('/history', historyCtrl.get);
workerRoutes.patch('/history/:entryId/task', validateBody(taskCorrectionSchema), historyCtrl.correctTask);

const incidentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: { code: 'RATE_LIMITED', message: 'Too many reports, try again later' } },
});
workerRoutes.post('/incidents', incidentLimiter, photoUpload, incidentCtrl.create);
