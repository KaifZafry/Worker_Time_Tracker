import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { adminRoutes } from './admin.routes.js';
import { authRouter } from './auth.routes.js';
import { workerRoutes } from './worker.routes.js';

export const apiRouter = Router();

apiRouter.get('/health', (_req, res) => res.json({ ok: true }));
apiRouter.use('/auth', authRouter);

// Role gates are enforced once, server-side, for every route mounted below.
apiRouter.use('/admin', requireAuth, requireRole('admin'), adminRoutes);
apiRouter.use('/worker', requireAuth, requireRole('worker'), workerRoutes);
