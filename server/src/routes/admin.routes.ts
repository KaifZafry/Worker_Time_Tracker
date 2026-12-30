import { Router } from 'express';
import { holidayCtrl, identityCtrl, workerCtrl, workTypeCtrl, zoneCtrl, offlineReviewCtrl, correctionCtrl, payrollCtrl } from '../controllers/admin.controller.js';
import { dashboardCtrl, incidentCtrl } from '../controllers/incident.controller.js';
import { jobCtrl } from '../controllers/job.controller.js';
import { timesheetCtrl } from '../controllers/timesheet.controller.js';
import { validateBody as v } from '../middleware/validate.js';
import * as jobSchemas from '../validators/job.validators.js';
import * as tsSchemas from '../validators/timesheet.validators.js';
import * as s from '../validators/admin.validators.js';

/** Mounted under /api/admin behind requireAuth + requireRole('admin'). */
export const adminRoutes = Router();
adminRoutes.get('/offline-review', offlineReviewCtrl.list);
adminRoutes.post('/offline-review/:id/review', offlineReviewCtrl.review);
adminRoutes.post('/offline-review/:id/resolve', offlineReviewCtrl.resolve);
adminRoutes.post('/offline-review/:id/close', offlineReviewCtrl.close);
adminRoutes.post('/offline-resolutions/:id/reverse', offlineReviewCtrl.reverse);
adminRoutes.post('/offline-resolutions/:id/replace', offlineReviewCtrl.replace);

adminRoutes.get('/task-corrections', correctionCtrl.list);
adminRoutes.post('/task-corrections/:id/approve', correctionCtrl.approve);
adminRoutes.post('/task-corrections/:id/reject', correctionCtrl.reject);
adminRoutes.get('/payroll-lock', payrollCtrl.getLock);
adminRoutes.put('/payroll-lock', payrollCtrl.setLock);

adminRoutes.get('/work-types', workTypeCtrl.list);
adminRoutes.post('/work-types', v(s.workTypeCreateSchema), workTypeCtrl.create);
adminRoutes.patch('/work-types/:id', v(s.workTypeUpdateSchema), workTypeCtrl.update);

adminRoutes.get('/workers', workerCtrl.list);
adminRoutes.post('/workers', v(s.workerCreateSchema), workerCtrl.create);
adminRoutes.patch('/workers/:id', v(s.workerUpdateSchema), workerCtrl.update);
adminRoutes.post('/workers/:id/reset-password', v(s.resetPasswordSchema), workerCtrl.resetPassword);
adminRoutes.post('/workers/:id/deactivate', workerCtrl.deactivate);
adminRoutes.post('/workers/:id/activate', workerCtrl.activate);
adminRoutes.delete('/workers/:id', workerCtrl.remove);
adminRoutes.get('/workers/:id/identities', identityCtrl.list);
adminRoutes.post('/workers/:id/identities/verify-legacy', identityCtrl.verifyLegacy);
adminRoutes.post('/workers/:id/identities', v(s.identityCreateSchema), identityCtrl.create);
adminRoutes.patch('/workers/:id/identities/:identityId', v(s.identityUpdateSchema), identityCtrl.update);
adminRoutes.delete('/workers/:id/identities/:identityId', identityCtrl.remove);

adminRoutes.get('/zones', zoneCtrl.list);
adminRoutes.post('/zones', v(s.zoneSchema), zoneCtrl.create);
adminRoutes.patch('/zones/:id', v(s.zoneSchema), zoneCtrl.rename);
adminRoutes.delete('/zones/:id', zoneCtrl.remove);
adminRoutes.put('/travel-times', v(s.travelTimeSchema), zoneCtrl.setTravel);

adminRoutes.get('/jobs', jobCtrl.list);
adminRoutes.post('/jobs', v(jobSchemas.jobCreateSchema), jobCtrl.create);
adminRoutes.patch('/jobs/:id', v(jobSchemas.jobUpdateSchema), jobCtrl.update);
adminRoutes.post('/jobs/:id/complete', jobCtrl.complete);
adminRoutes.post('/jobs/:id/reopen', jobCtrl.reopen);

adminRoutes.get('/timesheets', timesheetCtrl.list);
adminRoutes.post('/timesheets', v(tsSchemas.entryCreateSchema), timesheetCtrl.create);
adminRoutes.patch('/timesheets/:id', v(tsSchemas.entryUpdateSchema), timesheetCtrl.update);
adminRoutes.get('/timesheets/:id/audit', timesheetCtrl.audit);
adminRoutes.get('/reports/export', timesheetCtrl.report);

adminRoutes.get('/dashboard', dashboardCtrl.get);
adminRoutes.post('/alerts/dismiss', dashboardCtrl.dismissAlert);
adminRoutes.get('/incidents', incidentCtrl.list);
adminRoutes.get('/incidents/:id/photos/:index', incidentCtrl.photo);
adminRoutes.post('/incidents/:id/acknowledge', incidentCtrl.acknowledge);

adminRoutes.get('/holidays', holidayCtrl.list);
adminRoutes.post('/holidays', v(s.holidayCreateSchema), holidayCtrl.create);
adminRoutes.post('/holidays/prefill-bc', v(s.holidayPrefillSchema), holidayCtrl.prefillBc);
adminRoutes.delete('/holidays/:id', holidayCtrl.remove);
