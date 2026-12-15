import pg from 'pg';
import { config } from './config.js';
import { logger } from './logger.js';

// Return Postgres bigint/int8 as JS numbers for counts (safe below 2^53).
pg.types.setTypeParser(20, (v) => Number(v));
// Keep DATE columns as 'YYYY-MM-DD' strings — never let JS reinterpret them in the server's local TZ.
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  ssl: config.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
  max: config.DATABASE_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  // Kill runaway queries instead of letting one slow search exhaust the pool.
  statement_timeout: 10_000,
  idle_in_transaction_session_timeout: 15_000,
  application_name: 'docbook-api',
});

pool.on('error', (err) => logger.error({ err }, 'idle postgres client error'));

export type Db = pg.Pool | pg.PoolClient;

/**
 * Run fn inside a transaction. Retries automatically on serialization
 * failures / deadlocks (40001, 40P01), which are expected under concurrency
 * and safe to retry because the whole transaction rolled back.
 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const code = (err as { code?: string }).code;
      if ((code === '40001' || code === '40P01') && attempt < retries) {
        await new Promise((r) => setTimeout(r, 20 * 2 ** attempt + Math.random() * 20));
        continue;
      }
      throw err;
    } finally {
      client.release();
    }
  }
}

export function pgErrorInfo(err: unknown): { code?: string; constraint?: string } {
  const e = err as { code?: string; constraint?: string };
  return { code: e?.code, constraint: e?.constraint };
}
