// Standalone worker process (use when running several API instances).
import { pool } from '../db.js';
import { logger } from '../logger.js';
import { startOutboxWorker } from './worker.js';

const stop = startOutboxWorker();
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    logger.info({ sig }, 'worker shutting down');
    await stop();
    await pool.end();
    process.exit(0);
  });
}
