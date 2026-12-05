import rateLimit from 'express-rate-limit';

/**
 * Responsibility: Provide standardized rate-limiting middlewares for API, auth, OTP, and webhook routes.
 * Inputs: Window duration, max requests, and optional keyGenerator.
 * Outputs: Express rate-limit middleware returning PaySplit's standard 429 error envelope.
 * Dependencies: express-rate-limit.
 */
export function createRateLimiter({ windowMs, max, message = 'Too many requests, please try again later', skip } = {}) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip,
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMITED',
          message
        }
      });
    }
  });
}

export function createRateLimiters(isTest = process.env.NODE_ENV === 'test') {
  return {
    api: createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: isTest ? 10000 : 300
    }),
    auth: createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: isTest ? 1000 : 20,
      message: 'Too many authentication attempts, please try again later'
    }),
    otp: createRateLimiter({
      windowMs: 10 * 60 * 1000,
      max: isTest ? 1000 : 5,
      message: 'Too many verification code requests, please wait before retrying'
    }),
    sensitive: createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: isTest ? 1000 : 30,
      message: 'Too many sensitive action requests, please try again later'
    }),
    webhook: createRateLimiter({
      windowMs: 60 * 1000,
      max: isTest ? 10000 : 200
    })
  };
}
