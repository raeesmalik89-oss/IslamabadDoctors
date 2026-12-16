import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { logger } from './logger.js';
import { startOutboxWorker } from './outbox/worker.js';

const app = createApp();
const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, 'DocBook API listening'));
server.keepAliveTimeout = 65_000;  // longer than typical load-balancer idle timeout (60 s)
server.headersTimeout = 66_000;
server.requestTimeout = 30_000;

const stopWorker = config.RUN_OUTBOX_WORKER ? startOutboxWorker() : async () => undefined;

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down: finishing in-flight requests');
  const force = setTimeout(() => process.exit(1), 20_000).unref();
  server.close(async () => {
    await stopWorker();
    await pool.end();
    clearTimeout(force);
    process.exit(0);
  });
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
