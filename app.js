import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { LIMITS } from './config/constants.js';
import { getEnv } from './config/env.js';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler.js';
import { createRateLimiters } from './middlewares/rateLimit.js';
import { requestIdMiddleware } from './middlewares/requestId.js';
import { createHealthRouter } from './routes/health.js';
import { createApiRouter } from './routes/index.js';

function loadOpenApiSpec() {
  const specPath = path.resolve(process.cwd(), 'docs/openapi.yaml');
  const raw = fs.readFileSync(specPath, 'utf8');
  return YAML.parse(raw);
}

export function createApp(options = {}) {
  const env = options.env || getEnv();
  const app = express();

  // Render and reverse proxies terminate TLS before forwarding requests to Node.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(requestIdMiddleware);

  const openApiSpec = loadOpenApiSpec();
  // Swagger UI relies on inline assets; keep strict CSP everywhere except /docs.
  app.use(
    '/docs',
    helmet({ contentSecurityPolicy: false }),
    swaggerUi.serve,
    swaggerUi.setup(openApiSpec)
  );

  app.use(helmet());

  const allowedOrigins = new Set(env.CLIENT_URLS);
  app.use(
    cors({
      origin(origin, callback) {
        // Non-browser clients (webhooks, server-to-server, curl, tests) omit the Origin header.
        if (!origin || allowedOrigins.has(origin)) {
          return callback(null, true);
        }
        return callback(new Error('CORS_ORIGIN_DENIED'));
      },
      credentials: true
    })
  );

  // Paystack and QoreID sign raw request bytes, so preserve buf on req.rawBody before JSON parsing.
  app.use(
    express.json({
      limit: LIMITS.BODY_LIMIT,
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      }
    })
  );

  const limiters = options.limiters || createRateLimiters(env.NODE_ENV === 'test');
  app.use('/api/v1', limiters.api);

  app.use(createHealthRouter({ checkDatabaseReady: options.checkDatabaseReady }));
  app.use(
    '/api/v1',
    createApiRouter({
      env,
      checkDatabaseReady: options.checkDatabaseReady,
      limiters,
      providers: options.providers
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
