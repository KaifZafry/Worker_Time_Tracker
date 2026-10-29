import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { isProd } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

export const notFoundHandler: RequestHandler = (_req, _res, next) => next(AppError.notFound('Route not found'));

/** Every error leaves the API as { error: { code, message, details? } }. */
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.flatten().fieldErrors },
    });
    return;
  }
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err?.name === 'MulterError') {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be 5 MB or smaller' : err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT' ? 'You can attach up to 5 photos' : 'Invalid upload';
    res.status(400).json({ error: { code: 'UPLOAD_ERROR', message: msg } });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed JSON body' } });
    return;
  }
  if (err?.code === 11000) {
    res.status(409).json({ error: { code: 'CONFLICT', message: 'Duplicate value' } });
    return;
  }
  console.error(err);
  res.status(500).json({
    error: { code: 'INTERNAL', message: isProd ? 'Internal server error' : String(err?.message ?? err) },
  });
};
