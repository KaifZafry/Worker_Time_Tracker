import { asyncHandler } from '../utils/asyncHandler.js';
import { authenticate, toPublicUser } from '../services/auth.service.js';
import {
  SESSION_COOKIE,
  sessionCookieMaxAgeMs,
  sessionCookieOptions,
  signSession,
} from '../services/session.service.js';
import type { LoginInput } from '../validators/auth.validators.js';

export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body as LoginInput;
  const user = await authenticate(email, password);
  res.cookie(SESSION_COOKIE, signSession(user.id, user.tokenVersion), {
    ...sessionCookieOptions,
    maxAge: sessionCookieMaxAgeMs,
  });
  res.json({ user: toPublicUser(user) });
});

export const logout = asyncHandler(async (_req, res) => {
  res.clearCookie(SESSION_COOKIE, sessionCookieOptions);
  res.status(204).end();
});

export const me = asyncHandler(async (req, res) => {
  res.json({ user: toPublicUser(req.user!) });
});
