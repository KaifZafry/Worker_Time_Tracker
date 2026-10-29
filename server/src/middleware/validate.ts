import type { RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';

/** Parses req.body with the schema and replaces it with the parsed (stripped, coerced) value. */
export const validateBody =
  (schema: ZodTypeAny): RequestHandler =>
  (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) return next(result.error);
    req.body = result.data;
    next();
  };
