import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { SESSION_COOKIE, verifySession } from './session.service.js';

/**
 * Live updates. Events carry no data: they only tell a client "refetch", so the REST API stays the
 * single source of truth and authorization is never bypassed by a socket payload.
 *   dashboard:changed -> room "admins"
 *   clock:changed     -> room "user:<id>" (keeps a worker's other devices in sync)
 */
let io: Server | null = null;

function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function initRealtime(server: HttpServer): Server {
  io = new Server(server, { cors: { origin: env.CLIENT_ORIGIN, credentials: true } });

  // Same session rules as the REST API: valid cookie, active user, current token version.
  io.use(async (socket, next) => {
    try {
      const token = readCookie(socket.handshake.headers.cookie, SESSION_COOKIE);
      if (!token) return next(new Error('unauthorized'));
      const claims = verifySession(token);
      const user = await User.findById(claims.sub, 'role isActive tokenVersion').lean();
      if (!user || !user.isActive || user.tokenVersion !== claims.tv) return next(new Error('unauthorized'));
      socket.data.userId = user._id.toString();
      socket.data.role = user.role;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    void socket.join(`user:${socket.data.userId}`);
    if (socket.data.role === 'admin') void socket.join('admins');
  });
  return io;
}

export async function closeRealtime(): Promise<void> {
  if (io) await io.close();
  io = null;
}

/** No-ops when realtime is not initialised (e.g. in unit tests). */
export const emitToAdmins = (event = 'dashboard:changed') => void io?.to('admins').emit(event);
export const emitToUser = (userId: string, event = 'clock:changed') => void io?.to(`user:${userId}`).emit(event);
