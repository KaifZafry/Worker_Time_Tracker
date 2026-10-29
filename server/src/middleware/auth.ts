import type { RequestHandler } from 'express';
import { SESSION_COOKIE, verifySession } from '../services/session.service.js';
import { User, type Role, type UserDoc } from '../models/User.js';
import { AppError } from '../utils/AppError.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: UserDoc;
  }
}

/**
 * Authenticates from the HTTP-only cookie, then re-loads the user so that deactivation,
 * role changes and password resets (tokenVersion bump) take effect immediately.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  try {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) throw AppError.unauthorized();
    const claims = verifySession(token);
    const user = await User.findById(claims.sub);
    if (!user || !user.isActive || user.tokenVersion !== claims.tv) throw AppError.unauthorized('Session expired');
    req.user = user;
    next();
  } catch (err) {
    next(err instanceof AppError ? err : AppError.unauthorized('Session expired'));
  }
};

/** Must run after requireAuth. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) return next(AppError.unauthorized());
    if (!roles.includes(req.user.role)) return next(AppError.forbidden());
    next();
  };
