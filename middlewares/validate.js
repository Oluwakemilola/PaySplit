import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Validate request body, query, and params against Zod schemas and reject unknown fields.
 * Inputs: Object containing optional Zod schemas { body, query, params }.
 * Outputs: Attaches parsed data to req.validated and updates req.body when body schema is supplied.
 * Dependencies: utils/ApiError.js, zod.
 */
export function validate(schemas = {}) {
  return (req, _res, next) => {
    const validated = {};
    const errors = [];

    for (const part of ['params', 'query', 'body']) {
      const schema = schemas[part];
      if (!schema) {
        continue;
      }

      const result = schema.safeParse(req[part]);
      if (!result.success) {
        for (const issue of result.error.issues) {
          errors.push({
            location: part,
            path: issue.path.join('.'),
            message: issue.message,
            code: issue.code
          });
        }
      } else {
        validated[part] = result.data;
      }
    }

    if (errors.length > 0) {
      return next(ApiError.badRequest('Request validation failed', 'VALIDATION_ERROR', errors));
    }

    req.validated = validated;
    // Express 5 defines req.query as a read-only getter, so only req.body can be reassigned safely.
    if (validated.body !== undefined) {
      req.body = validated.body;
    }

    return next();
  };
}
