import type { CookieOptions } from 'express';
import jwt from 'jsonwebtoken';
import { env, isProd } from '../config/env.js';

export const SESSION_COOKIE = 'wt_session';

interface SessionClaims {
  sub: string;
  tv: number;
}

export function signSession(userId: string, tokenVersion: number): string {
  return jwt.sign({ tv: tokenVersion }, env.JWT_SECRET, {
    subject: userId,
    expiresIn: `${env.SESSION_HOURS}h`,
    algorithm: 'HS256',
  });
}

export function verifySession(token: string): SessionClaims {
  const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
  if (typeof payload === 'string' || typeof payload.sub !== 'string' || typeof payload.tv !== 'number') {
    throw new Error('Malformed session token');
  }
  return { sub: payload.sub, tv: payload.tv };
}

export const sessionCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax',
  path: '/',
};

export const sessionCookieMaxAgeMs = env.SESSION_HOURS * 3600 * 1000;
