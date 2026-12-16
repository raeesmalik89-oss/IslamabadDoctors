import { CLINIC_TZ } from '../config.js';
import { pool } from '../db.js';
import { logger } from '../logger.js';
import { sms } from '../sms/provider.js';

/**
 * Transactional-outbox worker. Bookings write their SMS jobs in the same DB
 * transaction; this loop delivers them with retries and exponential backoff.
 *
 * Safe to run on several instances at once: FOR UPDATE SKIP LOCKED hands each
 * job to exactly one worker, and locked_until releases jobs from a crashed worker.
 */
const BATCH = 20;
const MAX_ATTEMPTS = 8;
const POLL_MS = 5_000;

const fmt = new Intl.DateTimeFormat('en-PK', {
  timeZone: CLINIC_TZ, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true,
});

interface Job { id: number; kind: string; appointment_id: string | null; attempts: number }

/**
 * Message bodies deliberately omit specialty and visit reason: SMS previews
 * appear on lock screens and shared family phones, and "your Psychiatrist
 * appointment" is health information.
 */
async function render(job: Job): Promise<{ to: string; text: string } | 'skip'> {
  const { rows } = await pool.query(
    `SELECT a.status, lower(a.slot) AS start_at, upper(a.slot) <= now() AS past,
            d.full_name AS doctor, c.name AS clinic, s.code AS sector, u.phone_e164 AS phone,
            upper(substr(a.id::text, 1, 6)) AS ref
     FROM appointments a
     JOIN doctors d ON d.id = a.doctor_id JOIN clinics c ON c.id = a.clinic_id
     JOIN sectors s ON s.id = c.sector_id JOIN users u ON u.id = a.patient_id
     WHERE a.id = $1`,
    [job.appointment_id],
  );
  const a = rows[0];
  if (!a) return 'skip';
  const when = fmt.format(a.start_at);
  const where = `${a.clinic}, ${a.sector}`;

  switch (job.kind) {
    case 'sms.booking_received':
      if (a.status !== 'pending') return 'skip';
      return { to: a.phone, text: `DocBook: Request received for ${a.doctor} at ${where} on ${when}. The clinic will confirm by SMS. Ref ${a.ref}` };
    case 'sms.confirmed':
      if (a.status !== 'confirmed' || a.past) return 'skip';
      return { to: a.phone, text: `DocBook: CONFIRMED with ${a.doctor} at ${where}, ${when}. Please arrive 10 minutes early. Ref ${a.ref}` };
    case 'sms.reminder':
      if (a.status !== 'confirmed' || a.past) return 'skip';
      return { to: a.phone, text: `Reminder: ${a.doctor} at ${where}, ${when}. Can't make it? Cancel in DocBook so someone else can use the slot. Ref ${a.ref}` };
    case 'sms.cancelled':
      if (a.status !== 'cancelled') return 'skip';
      return { to: a.phone, text: `DocBook: Your appointment with ${a.doctor} on ${when} was cancelled by the clinic. Please book another time. Ref ${a.ref}` };
    default:
      logger.warn({ kind: job.kind }, 'unknown outbox kind');
      return 'skip';
  }
}

export async function processOutboxBatch(): Promise<number> {
  const { rows: jobs } = await pool.query<Job>(
    `UPDATE outbox SET locked_until = now() + interval '2 minutes', attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM outbox
       WHERE sent_at IS NULL AND cancelled_at IS NULL AND run_at <= now()
         AND attempts < $1 AND (locked_until IS NULL OR locked_until < now())
       ORDER BY run_at LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING id, kind, appointment_id, attempts`,
    [MAX_ATTEMPTS, BATCH],
  );

  for (const job of jobs) {
    try {
      const msg = await render(job);
      if (msg === 'skip') {
        await pool.query(`UPDATE outbox SET cancelled_at = now(), locked_until = NULL WHERE id = $1`, [job.id]);
        continue;
      }
      await sms.send(msg.to, msg.text);
      await pool.query(`UPDATE outbox SET sent_at = now(), locked_until = NULL, last_error = NULL WHERE id = $1`, [job.id]);
    } catch (err) {
      // 30s, 1m, 2m, 4m … capped at 1h.
      const delaySec = Math.min(3600, 15 * 2 ** job.attempts);
      await pool.query(
        `UPDATE outbox SET last_error = $2, locked_until = NULL, run_at = now() + make_interval(secs => $3) WHERE id = $1`,
        [job.id, String((err as Error).message).slice(0, 500), delaySec],
      );
      logger.warn({ jobId: job.id, attempts: job.attempts, err }, 'outbox delivery failed; will retry');
    }
  }
  return jobs.length;
}

export function startOutboxWorker(): () => Promise<void> {
  let stopped = false;
  let current: Promise<unknown> = Promise.resolve();
  const loop = async () => {
    while (!stopped) {
      current = processOutboxBatch().catch((err) => logger.error({ err }, 'outbox batch failed'));
      const n = await current;
      if (stopped) break;
      // Drain quickly when busy, poll gently when idle.
      await new Promise((r) => setTimeout(r, n === BATCH ? 0 : POLL_MS));
    }
  };
  void loop();
  logger.info({ provider: sms.name }, 'outbox worker started');
  return async () => { stopped = true; await current; };
}
