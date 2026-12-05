import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './database/mongodb.js';
import { logger } from './utils/logger.js';

async function startServer() {
  const env = loadEnv();
  await connectDatabase(env.MONGODB_URI);
  logger.info('Connected to MongoDB');

  const app = createApp({ env });
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, nodeEnv: env.NODE_ENV }, 'PaySplit API server listening');
  });

  async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down gracefully');
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

startServer().catch((err) => {
  logger.error({ err: { message: err.message } }, 'Fatal error during server startup');
  process.exit(1);
});
