import type { Request } from 'express';
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { pool, pgErrorInfo, withTransaction } from '../db.js';
import { HttpError, conflict, forbidden, notFound } from '../errors.js';
import { audit } from '../lib/audit.js';
import { decryptField, encryptField } from '../lib/crypto.js';
import { adminClinicIds, doctorIdForUser } from '../auth/middleware.js';
import type { AuthUser } from '../auth/tokens.js';

export type Status = 'pending' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'no_show';
export const ACTIVE_STATUSES: Status[] = ['pending', 'confirmed', 'checked_in'];

/** Legal state machine. Anything not listed here is rejected. */
const TRANSITIONS: Record<Status, Status[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['checked_in', 'cancelled', 'no_show'],
  checked_in: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

const MAX_ACTIVE_FUTURE_PER_PATIENT = 5;
const reasonAad = (appointmentId: string) => `appointment:${appointmentId}:reason`;

export interface BookInput {
  patient: AuthUser;
  practiceId: string;
  start: string;              // ISO-8601 instant, e.g. 2026-12-20T10:15:00+05:00
  reason?: string;
  idempotencyKey: string;     // UUID chosen by the client once per booking attempt
}

const APPOINTMENT_VIEW = `
  SELECT a.id, a.status, lower(a.slot) AS start_at, upper(a.slot) AS end_at, a.local_date, a.fee_pkr,
         a.created_at, a.practice_id, a.doctor_id, a.clinic_id, a.patient_id,
         d.full_name AS doctor_name, s.name AS specialty,
         c.name AS clinic_name, c.address AS clinic_address, c.phone_e164 AS clinic_phone, sec.code AS sector,
         h.short_name AS hospital
  FROM appointments a
  JOIN doctors d ON d.id = a.doctor_id
  JOIN specialties s ON s.id = d.specialty_id
  JOIN clinics c ON c.id = a.clinic_id
  JOIN sectors sec ON sec.id = c.sector_id
  LEFT JOIN hospitals h ON h.id = c.hospital_id`;

export function toAppointmentDto(r: Record<string, any>) {
  return {
    id: r.id, status: r.status, start: r.start_at, end: r.end_at, date: r.local_date, feePkr: r.fee_pkr,
    createdAt: r.created_at,
    doctor: { id: r.doctor_id, name: r.doctor_name, specialty: r.specialty },
    clinic: { id: r.clinic_id, name: r.clinic_name, address: r.clinic_address, phone: r.clinic_phone, sector: r.sector, hospital: r.hospital },
  };
}

async function loadAppointment(db: pg.Pool | pg.PoolClient, id: string) {
  const { rows } = await db.query(`${APPOINTMENT_VIEW} WHERE a.id = $1`, [id]);
  return rows[0];
}

/**
 * Book a slot.
 *
 * Race-condition strategy (two patients, same doctor, same second):
 *  1. available_slots() check inside the transaction rejects slots outside
 *     clinic hours or already taken — the common case, with a friendly error.
 *  2. If two transactions both pass step 1 concurrently, the GiST exclusion
 *     constraint appt_no_double_booking lets exactly one INSERT commit; the
 *     other fails with SQLSTATE 23P01 and the patient is told to pick another
 *     slot. No locks held across network round-trips, no Redis lock to expire.
 *  3. Idempotency key: if the patient's network drops after we committed and
 *     the app retries, the UNIQUE(patient_id, idempotency_key) returns the
 *     original booking instead of creating a second one.
 */
export async function bookAppointment(req: Request, input: BookInput) {
  const replay = await pool.query(
    `SELECT id FROM appointments WHERE patient_id = $1 AND idempotency_key = $2`,
    [input.patient.id, input.idempotencyKey],
  );
  if (replay.rows[0]) return { appointment: toAppointmentDto(await loadAppointment(pool, replay.rows[0].id)), replayed: true };

  const active = await pool.query(
    `SELECT count(*) AS n FROM appointments
     WHERE patient_id = $1 AND status = ANY($2) AND upper(slot) > now()`,
    [input.patient.id, ACTIVE_STATUSES],
  );
  if (active.rows[0].n >= MAX_ACTIVE_FUTURE_PER_PATIENT) {
    throw conflict('TOO_MANY_ACTIVE', `You already have ${MAX_ACTIVE_FUTURE_PER_PATIENT} upcoming appointments. Please cancel one first.`);
  }

  const id = randomUUID();
  try {
    await withTransaction(async (c) => {
      const slot = await c.query(
        `SELECT s.slot_start, s.slot_end, p.doctor_id, p.clinic_id, p.fee_pkr, p.auto_confirm
         FROM practices p,
              LATERAL available_slots(p.id, ($2::timestamptz AT TIME ZONE 'Asia/Karachi')::date) s
         WHERE p.id = $1 AND s.slot_start = $2::timestamptz`,
        [input.practiceId, input.start],
      );
      const s = slot.rows[0];
      if (!s) throw conflict('SLOT_UNAVAILABLE', 'This time is no longer available. Please choose another slot.');

      const status: Status = s.auto_confirm ? 'confirmed' : 'pending';
      const reason = input.reason?.trim();
      await c.query(
        `INSERT INTO appointments (id, practice_id, doctor_id, clinic_id, patient_id, slot, status, fee_pkr, reason_ciphertext, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, tstzrange($6, $7, '[)'), $8, $9, $10, $11)`,
        [id, input.practiceId, s.doctor_id, s.clinic_id, input.patient.id, s.slot_start, s.slot_end, status,
          s.fee_pkr, reason ? encryptField(reason, reasonAad(id)) : null, input.idempotencyKey],
      );
      await enqueueForStatus(c, id, status, s.slot_start);
      await audit(req, 'appointment.create', 'appointment', id, { practiceId: input.practiceId, status }, c);
    });
  } catch (err) {
    const { code, constraint } = pgErrorInfo(err);
    if (code === '23P01') throw conflict('SLOT_TAKEN', 'Someone just booked this slot. Please choose another time.');
    if (code === '23505' && constraint === 'appt_idempotency') {
      const again = await pool.query(`SELECT id FROM appointments WHERE patient_id = $1 AND idempotency_key = $2`, [input.patient.id, input.idempotencyKey]);
      return { appointment: toAppointmentDto(await loadAppointment(pool, again.rows[0].id)), replayed: true };
    }
    if (code === '23505' && constraint === 'appt_one_per_patient_doctor_day') {
      throw conflict('ALREADY_BOOKED_SAME_DAY', 'You already have an appointment with this doctor on that day.');
    }
    if (code === '22007' || code === '22008') throw new HttpError(400, 'INVALID_TIME', 'Invalid appointment time');
    throw err;
  }
  return { appointment: toAppointmentDto(await loadAppointment(pool, id)), replayed: false };
}

/** Queue the SMS side-effects of a status, in the caller's transaction. */
async function enqueueForStatus(c: pg.PoolClient, appointmentId: string, status: Status, startAt: Date) {
  if (status === 'pending') {
    await c.query(`INSERT INTO outbox (kind, appointment_id) VALUES ('sms.booking_received', $1)`, [appointmentId]);
  }
  if (status === 'confirmed') {
    await c.query(
      `INSERT INTO outbox (kind, appointment_id, run_at)
       SELECT k, $1, t FROM (VALUES
         ('sms.confirmed', now()),
         ('sms.reminder',  $2::timestamptz - interval '24 hours'),
         ('sms.reminder',  $2::timestamptz - interval '2 hours')) v(k, t)
       WHERE k = 'sms.confirmed' OR t > now() + interval '10 minutes'`,
      [appointmentId, startAt],
    );
  }
  if (status === 'cancelled' || status === 'no_show' || status === 'completed') {
    await c.query(
      `UPDATE outbox SET cancelled_at = now() WHERE appointment_id = $1 AND sent_at IS NULL AND cancelled_at IS NULL`,
      [appointmentId],
    );
  }
}

/** Which appointments can this user act on? Returns a predicate evaluated on a locked row. */
async function scopeFor(user: AuthUser) {
  if (user.role === 'super_admin') return () => true;
  if (user.role === 'patient') return (row: { patient_id: string }) => row.patient_id === user.id;
  if (user.role === 'doctor') {
    const doctorId = await doctorIdForUser(user.id);
    return (row: { doctor_id: string }) => doctorId !== null && row.doctor_id === doctorId;
  }
  const clinics = new Set(await adminClinicIds(user.id));
  return (row: { clinic_id: string }) => clinics.has(row.clinic_id);
}

export async function transitionAppointment(req: Request, appointmentId: string, to: Status, cancelReason?: string) {
  const user = req.user!;
  const inScope = await scopeFor(user);

  await withTransaction(async (c) => {
    // Row lock: a doctor marking "checked in" and a receptionist cancelling at
    // the same moment are serialised; the second sees the new status and gets a 409.
    const { rows } = await c.query(
      `SELECT id, status, patient_id, doctor_id, clinic_id, lower(slot) AS start_at, lower(slot) > now() AS in_future
       FROM appointments WHERE id = $1 FOR UPDATE`,
      [appointmentId],
    );
    const row = rows[0];
    // Out-of-scope rows are reported as 404, not 403, so IDs can't be probed.
    if (!row || !inScope(row)) throw notFound('Appointment');

    if (user.role === 'patient') {
      if (to !== 'cancelled') throw forbidden('Patients can only cancel appointments');
      if (!row.in_future) throw conflict('TOO_LATE', 'This appointment has already started');
    }
    if (!TRANSITIONS[row.status as Status].includes(to)) {
      throw conflict('INVALID_TRANSITION', `Cannot change an appointment from ${row.status} to ${to}`);
    }

    await c.query(
      `UPDATE appointments SET status = $2::appointment_status,
              cancelled_by = CASE WHEN $2::appointment_status = 'cancelled' THEN $3::uuid ELSE cancelled_by END,
              cancel_reason = CASE WHEN $2::appointment_status = 'cancelled' THEN $4::text ELSE cancel_reason END
       WHERE id = $1`,
      [appointmentId, to, user.id, cancelReason ?? null],
    );
    await enqueueForStatus(c, appointmentId, to, row.start_at);
    if (to === 'cancelled' && user.role !== 'patient') {
      await c.query(`INSERT INTO outbox (kind, appointment_id) VALUES ('sms.cancelled', $1)`, [appointmentId]);
    }
    await audit(req, `appointment.${to}`, 'appointment', appointmentId, { from: row.status }, c);
  });

  return toAppointmentDto(await loadAppointment(pool, appointmentId));
}

export async function listPatientAppointments(patientId: string, scope: 'upcoming' | 'past') {
  const { rows } = await pool.query(
    `${APPOINTMENT_VIEW}
     WHERE a.patient_id = $1 AND ${scope === 'upcoming' ? 'upper(a.slot) > now()' : 'upper(a.slot) <= now()'}
     ORDER BY lower(a.slot) ${scope === 'upcoming' ? 'ASC' : 'DESC'}
     LIMIT 50`,
    [patientId],
  );
  return rows.map(toAppointmentDto);
}

/**
 * Staff day list. Minimum-necessary principle:
 *  - doctor:        sees patient name, phone and the decrypted visit reason (clinical need); each read is audited.
 *  - clinic_admin:  sees name and phone to call/confirm, NOT the medical reason.
 *  - super_admin:   sees operational metadata only.
 */
export async function listStaffAppointments(req: Request, date: string, clinicId?: string) {
  const user = req.user!;
  const params: unknown[] = [date];
  let where: string;
  if (user.role === 'doctor') {
    const doctorId = await doctorIdForUser(user.id);
    if (!doctorId) return [];
    params.push(doctorId);
    where = `a.doctor_id = $2`;
  } else if (user.role === 'clinic_admin') {
    const clinics = await adminClinicIds(user.id);
    const allowed = clinicId ? clinics.filter((c) => c === clinicId) : clinics;
    if (!allowed.length) return [];
    params.push(allowed);
    where = `a.clinic_id = ANY($2::uuid[])`;
  } else if (user.role === 'super_admin') {
    if (!clinicId) throw new HttpError(400, 'CLINIC_REQUIRED', 'clinicId is required');
    params.push(clinicId);
    where = `a.clinic_id = $2`;
  } else {
    throw forbidden();
  }

  const { rows } = await pool.query(
    `${APPOINTMENT_VIEW.replace('SELECT a.id,', 'SELECT a.reason_ciphertext, u.full_name AS patient_name, u.phone_e164 AS patient_phone, a.id,')}
     JOIN users u ON u.id = a.patient_id
     WHERE a.local_date = $1 AND ${where}
     ORDER BY lower(a.slot)`,
    params,
  );

  const canReadReason = user.role === 'doctor';
  const result = rows.map((r) => {
    const dto: Record<string, unknown> = { ...toAppointmentDto(r), patient: { name: r.patient_name, phone: r.patient_phone } };
    if (canReadReason) {
      try {
        dto.reason = r.reason_ciphertext ? decryptField(r.reason_ciphertext, reasonAad(r.id)) : null;
      } catch {
        dto.reason = null;
        dto.reasonError = 'Could not decrypt';
      }
    } else {
      dto.hasReason = r.reason_ciphertext !== null;
    }
    return dto;
  });

  const withReason = rows.filter((r) => r.reason_ciphertext).map((r) => r.id as string);
  if (canReadReason && withReason.length) {
    await audit(req, 'appointment.reason_read', 'appointment', null, { appointmentIds: withReason, date });
  }
  return result;
}

/** Patients may read their own visit reason. */
export async function readOwnReason(patientId: string, appointmentId: string): Promise<string | null> {
  const { rows } = await pool.query(
    `SELECT reason_ciphertext FROM appointments WHERE id = $1 AND patient_id = $2`, [appointmentId, patientId],
  );
  if (!rows[0]) throw notFound('Appointment');
  return rows[0].reason_ciphertext ? decryptField(rows[0].reason_ciphertext, reasonAad(appointmentId)) : null;
}
