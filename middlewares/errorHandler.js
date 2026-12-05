import { ApiError } from '../utils/ApiError.js';
import { logger } from '../utils/logger.js';

/**
 * Responsibility: Convert unmatched routes and thrown errors into uniform JSON error responses.
 * Inputs: Express error/request/response objects.
 * Outputs: JSON error envelope { success: false, error: { code, message, details? } }.
 * Dependencies: utils/ApiError.js, utils/logger.js.
 */
export function notFoundHandler(req, _res, next) {
  next(ApiError.notFound(`Route ${req.method} ${req.originalUrl} not found`, 'ROUTE_NOT_FOUND'));
}

export function errorHandler(err, req, res, _next) {
  const log = req.log || logger;
  let apiError = err;

  if (!(apiError instanceof ApiError)) {
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      apiError = ApiError.badRequest('Malformed JSON request body', 'INVALID_JSON');
    } else if (err?.type === 'entity.too.large') {
      apiError = ApiError.badRequest('Request body exceeds allowed size limit', 'PAYLOAD_TOO_LARGE');
    } else if (err?.name === 'ValidationError') {
      const details = Object.values(err.errors || {}).map((item) => ({
        path: item.path,
        message: item.message
      }));
      apiError = ApiError.badRequest('Database validation failed', 'VALIDATION_ERROR', details);
    } else if (err?.name === 'CastError') {
      apiError = ApiError.badRequest(`Invalid identifier for ${err.path || 'field'}`, 'INVALID_ID');
    } else if (err?.code === 11000) {
      const fields = Object.keys(err.keyPattern || {});
      apiError = ApiError.conflict(
        `Duplicate value for ${fields.join(', ') || 'unique field'}`,
        'DUPLICATE_RESOURCE'
      );
    } else if (err?.message === 'CORS_ORIGIN_DENIED') {
      apiError = ApiError.forbidden('Origin is not permitted by CORS policy', 'CORS_FORBIDDEN');
    } else {
      apiError = new ApiError(500, 'INTERNAL_ERROR', 'An unexpected internal error occurred');
    }
  }

  if (apiError.statusCode >= 500) {
    log.error(
      {
        err: {
          name: err?.name,
          message: err?.message,
          stack: process.env.NODE_ENV === 'production' ? undefined : err?.stack
        },
        method: req.method,
        path: req.originalUrl
      },
      'Unhandled server error'
    );
  } else {
    log.warn(
      {
        code: apiError.code,
        statusCode: apiError.statusCode,
        method: req.method,
        path: req.originalUrl
      },
      apiError.message
    );
  }

  const body = {
    success: false,
    error: {
      code: apiError.code,
      message: apiError.message
    }
  };

  if (apiError.details !== undefined) {
    body.error.details = apiError.details;
  }

  return res.status(apiError.statusCode).json(body);
}
