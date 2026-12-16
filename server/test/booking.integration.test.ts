import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { migrate } from '../scripts/migrate.js';

// Imported lazily after the schema is rebuilt (they open a pool on import).
let app: import('express').Express;
let pool: pg.Pool;
let signAccessToken: typeof import('../src/auth/tokens.js').signAccessToken;
let processOutboxBatch: typeof import('../src/outbox/worker.js').processOutboxBatch;
let devSmsLog: typeof import('../src/sms/provider.js').devSmsLog;
let hashPassword: typeof import('../src/auth/password.js').hashPassword;

const fx = {} as {
  practiceId: string; doctorId: string; clinicA: string; clinicB: string;
  adminA: string; adminB: string; doctorUser: string; day: string; slots: { start: string }[];
};

async function makePatient(name = 'Test Patient') {
  const phone = `+9230${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const { rows } = await pool.query(
    `INSERT INTO users (role, full_name, phone_e164) VALUES ('patient', $1, $2) RETURNING id`, [name, phone],
  );
  return { id: rows[0].id as string, token: signAccessToken({ id: rows[0].id, role: 'patient' }).token };
}
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const staffToken = (id: string, role: 'doctor' | 'clinic_admin' | 'super_admin') => signAccessToken({ id, role }).token;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await admin.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(process.env.DATABASE_URL!, false, () => undefined);

  ({ pool } = await import('../src/db.js'));
  ({ createApp: (globalThis as any).__createApp } = await import('../src/app.js'));
  app = (globalThis as any).__createApp();
  ({ signAccessToken } = await import('../src/auth/tokens.js'));
  ({ processOutboxBatch } = await import('../src/outbox/worker.js'));
  ({ devSmsLog } = await import('../src/sms/provider.js'));
  ({ hashPassword } = await import('../src/auth/password.js'));

  const hash = await hashPassword('Str0ng-password');
  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
  fx.clinicA = (await q(`INSERT INTO clinics (name, sector_id, address) VALUES ('Clinic A', (SELECT id FROM sectors WHERE code='F-8'), 'F-8 Markaz') RETURNING id`)).id;
  fx.clinicB = (await q(`INSERT INTO clinics (name, sector_id, address) VALUES ('Clinic B', (SELECT id FROM sectors WHERE code='G-9'), 'G-9 Markaz') RETURNING id`)).id;
  fx.doctorId = (await q(`INSERT INTO doctors (full_name, gender, specialty_id, pmdc_number, verified_at, is_listed)
    VALUES ('Dr. Race Test', 'female', (SELECT id FROM specialties WHERE slug='psychiatrist'), 'T-1', now(), true) RETURNING id`)).id;
  fx.practiceId = (await q(`INSERT INTO practices (doctor_id, clinic_id, fee_pkr, slot_minutes) VALUES ($1, $2, 3000, 15) RETURNING id`,
    [fx.doctorId, fx.clinicA])).id;
  for (let wd = 0; wd < 7; wd++) {
    await pool.query(`INSERT INTO practice_hours (practice_id, weekday, start_time, end_time) VALUES ($1, $2, '09:00', '13:00')`, [fx.practiceId, wd]);
  }
  fx.adminA = (await q(`INSERT INTO users (role, full_name, email, phone_e164, password_hash) VALUES ('clinic_admin','Admin A','a@x.pk','+923009990001',$1) RETURNING id`, [hash])).id;
  fx.adminB = (await q(`INSERT INTO users (role, full_name, email, phone_e164, password_hash) VALUES ('clinic_admin','Admin B','b@x.pk','+923009990002',$1) RETURNING id`, [hash])).id;
  await pool.query(`INSERT INTO clinic_admins VALUES ($1, $2), ($3, $4)`, [fx.adminA, fx.clinicA, fx.adminB, fx.clinicB]);
  fx.doctorUser = (await q(`INSERT INTO users (role, full_name, email, phone_e164, password_hash) VALUES ('doctor','Dr. Race Test','dr@x.pk','+923009990003',$1) RETURNING id`, [hash])).id;
  await pool.query(`UPDATE doctors SET user_id = $1 WHERE id = $2`, [fx.doctorUser, fx.doctorId]);

  // Tomorrow in Islamabad always has all 16 morning slots free.
  fx.day = (await q(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date + 1, 'YYYY-MM-DD') AS d`)).d;
  const res = await request(app).get(`/v1/practices/${fx.practiceId}/slots?date=${fx.day}`);
  fx.slots = res.body.slots;
});

afterAll(async () => { await pool?.end(); });

describe('slot generation', () => {
  it('generates 15-minute slots in Asia/Karachi time', () => {
    expect(fx.slots).toHaveLength(16);
    // 09:00 PKT == 04:00 UTC
    expect(new Date(fx.slots[0]!.start).toISOString()).toBe(`${fx.day}T04:00:00.000Z`);
  });
});

describe('double-booking race condition', () => {
  it('lets exactly ONE of 25 simultaneous patients book the same slot', async () => {
    const patients = await Promise.all(Array.from({ length: 25 }, (_, i) => makePatient(`Racer ${i}`)));
    const start = fx.slots[0]!.start;
    const results = await Promise.all(patients.map((p) =>
      request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', randomUUID())
        .send({ practiceId: fx.practiceId, start })));

    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(24);
    for (const r of rejected) expect(['SLOT_TAKEN', 'SLOT_UNAVAILABLE']).toContain(r.body.error.code);

    const { rows } = await pool.query(`SELECT count(*) AS n FROM appointments WHERE doctor_id = $1 AND lower(slot) = $2`, [fx.doctorId, start]);
    expect(rows[0].n).toBe(1);
  });

  it('blocks the same doctor being double-booked through a different clinic', async () => {
    const otherPractice = (await pool.query(
      `INSERT INTO practices (doctor_id, clinic_id, fee_pkr, slot_minutes) VALUES ($1, $2, 2000, 15) RETURNING id`, [fx.doctorId, fx.clinicB])).rows[0].id;
    await pool.query(`INSERT INTO practice_hours (practice_id, weekday, start_time, end_time) SELECT $1, d, '09:00', '13:00' FROM generate_series(0,6) d`, [otherPractice]);
    const p = await makePatient();
    const res = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', randomUUID())
      .send({ practiceId: otherPractice, start: fx.slots[0]!.start });
    expect(res.status).toBe(409);
  });
});

describe('idempotency & limits', () => {
  it('a retried request (same Idempotency-Key) returns the original booking, not a second one', async () => {
    const p = await makePatient();
    const key = randomUUID();
    const body = { practiceId: fx.practiceId, start: fx.slots[1]!.start, reason: 'Follow-up' };
    const first = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', key).send(body);
    const retry = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', key).send(body);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.appointment.id).toBe(first.body.appointment.id);
  });

  it('one patient cannot hoard several slots with the same doctor on one day', async () => {
    const p = await makePatient();
    const a = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', randomUUID()).send({ practiceId: fx.practiceId, start: fx.slots[2]!.start });
    const b = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', randomUUID()).send({ practiceId: fx.practiceId, start: fx.slots[3]!.start });
    expect(a.status).toBe(201);
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe('ALREADY_BOOKED_SAME_DAY');
  });

  it('rejects a time that is not a real slot (outside hours / off-grid)', async () => {
    const p = await makePatient();
    const res = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', randomUUID())
      .send({ practiceId: fx.practiceId, start: `${fx.day}T09:07:00+05:00` });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOT_UNAVAILABLE');
  });
});

describe('RBAC and medical-data protection', () => {
  let apptId: string;
  let owner: { id: string; token: string };

  beforeAll(async () => {
    owner = await makePatient('Owner');
    const res = await request(app).post('/v1/appointments').set(bearer(owner.token)).set('Idempotency-Key', randomUUID())
      .send({ practiceId: fx.practiceId, start: fx.slots[5]!.start, reason: 'Anxiety, <script>alert(1)</script>' });
    apptId = res.body.appointment.id;
  });

  it('stores the visit reason encrypted, never as plaintext', async () => {
    const { rows } = await pool.query(`SELECT reason_ciphertext FROM appointments WHERE id = $1`, [apptId]);
    expect(Buffer.isBuffer(rows[0].reason_ciphertext)).toBe(true);
    expect(rows[0].reason_ciphertext.toString('utf8')).not.toContain('Anxiety');
  });

  it('another patient cannot see or cancel it (404, not 403)', async () => {
    const stranger = await makePatient();
    const res = await request(app).patch(`/v1/appointments/${apptId}/status`).set(bearer(stranger.token)).send({ status: 'cancelled' });
    expect(res.status).toBe(404);
  });

  it('a patient cannot confirm their own appointment', async () => {
    const res = await request(app).patch(`/v1/appointments/${apptId}/status`).set(bearer(owner.token)).send({ status: 'confirmed' });
    expect(res.status).toBe(403);
  });

  it("an admin of a different clinic cannot touch it", async () => {
    const res = await request(app).patch(`/v1/appointments/${apptId}/status`).set(bearer(staffToken(fx.adminB, 'clinic_admin'))).send({ status: 'confirmed' });
    expect(res.status).toBe(404);
  });

  it('clinic admin sees patient contact but NOT the medical reason', async () => {
    const res = await request(app).get(`/v1/appointments/staff?date=${fx.day}`).set(bearer(staffToken(fx.adminA, 'clinic_admin')));
    const row = res.body.appointments.find((a: any) => a.id === apptId);
    expect(row.patient.name).toBe('Owner');
    expect(row.reason).toBeUndefined();
    expect(row.hasReason).toBe(true);
  });

  it('the doctor sees the decrypted reason, and the read is audited', async () => {
    const res = await request(app).get(`/v1/appointments/staff?date=${fx.day}`).set(bearer(staffToken(fx.doctorUser, 'doctor')));
    const row = res.body.appointments.find((a: any) => a.id === apptId);
    expect(row.reason).toBe('Anxiety, <script>alert(1)</script>'); // stored as text; clients render with textContent
    const audit = await pool.query(`SELECT count(*) AS n FROM audit_log WHERE action = 'appointment.reason_read' AND meta->'appointmentIds' ? $1`, [apptId]);
    expect(audit.rows[0].n).toBeGreaterThan(0);
  });

  it('enforces the status state machine and sends a confirmation SMS without the specialty', async () => {
    const adminTok = staffToken(fx.adminA, 'clinic_admin');
    const bad = await request(app).patch(`/v1/appointments/${apptId}/status`).set(bearer(adminTok)).send({ status: 'completed' });
    expect(bad.status).toBe(409);
    const ok = await request(app).patch(`/v1/appointments/${apptId}/status`).set(bearer(adminTok)).send({ status: 'confirmed' });
    expect(ok.status).toBe(200);

    devSmsLog.length = 0;
    await processOutboxBatch();
    const texts = devSmsLog.map((m) => m.text);
    expect(texts.some((t) => t.includes('CONFIRMED'))).toBe(true);
    for (const t of texts) expect(t.toLowerCase()).not.toContain('psychiatr');
  });

  it('cancelling frees the slot and cancels pending reminders', async () => {
    const res = await request(app).patch(`/v1/appointments/${apptId}/status`).set(bearer(owner.token)).send({ status: 'cancelled' });
    expect(res.status).toBe(200);
    const slots = await request(app).get(`/v1/practices/${fx.practiceId}/slots?date=${fx.day}`);
    expect(slots.body.slots.map((s: any) => s.start)).toContain(fx.slots[5]!.start);
    const pending = await pool.query(`SELECT count(*) AS n FROM outbox WHERE appointment_id = $1 AND sent_at IS NULL AND cancelled_at IS NULL`, [apptId]);
    expect(pending.rows[0].n).toBe(0);
  });

  it('rejects requests with no token or a forged token', async () => {
    expect((await request(app).get('/v1/appointments/mine')).status).toBe(401);
    const forged = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url') + '.' +
      Buffer.from(JSON.stringify({ sub: owner.id, role: 'super_admin' })).toString('base64url') + '.';
    expect((await request(app).get('/v1/appointments/mine').set(bearer(forged))).status).toBe(401);
  });
});

describe('patient OTP login', () => {
  it('signs up a new patient with phone + OTP, normalising 03xx format', async () => {
    devSmsLog.length = 0;
    const r1 = await request(app).post('/auth/otp/request').send({ phone: '0321-555 0101' });
    expect(r1.status).toBe(200);
    expect(devSmsLog[0]!.to).toBe('+923215550101');
    const code = devSmsLog[0]!.text.match(/code: (\d{6})/)![1];

    const wrong = await request(app).post('/auth/otp/verify').send({ challengeId: r1.body.challengeId, code: code === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    const needsName = await request(app).post('/auth/otp/verify').send({ challengeId: r1.body.challengeId, code });
    expect(needsName.status).toBe(422);
    const ok = await request(app).post('/auth/otp/verify').send({ challengeId: r1.body.challengeId, code, fullName: 'Zainab Khan' });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
    expect(ok.headers['set-cookie']?.[0]).toMatch(/db_rt=.*HttpOnly/);
  });

  it('enforces a resend cooldown per phone number', async () => {
    await request(app).post('/auth/otp/request').send({ phone: '03335550102' });
    const again = await request(app).post('/auth/otp/request').send({ phone: '+92 333 5550102' });
    expect(again.status).toBe(429);
  });

  it('locks a challenge after 5 wrong codes', async () => {
    const r = await request(app).post('/auth/otp/request').send({ phone: '03455550103' });
    for (let i = 0; i < 5; i++) await request(app).post('/auth/otp/verify').send({ challengeId: r.body.challengeId, code: '999999' });
    const locked = await request(app).post('/auth/otp/verify').send({ challengeId: r.body.challengeId, code: '999999' });
    expect(locked.status).toBe(429);
  });

  it('detects refresh-token reuse and revokes the session family', async () => {
    devSmsLog.length = 0;
    const r = await request(app).post('/auth/otp/request').send({ phone: '03115550104' });
    const code = devSmsLog[0]!.text.match(/code: (\d{6})/)![1];
    const login = await request(app).post('/auth/otp/verify').send({ challengeId: r.body.challengeId, code, fullName: 'Ali' });
    const cookie1 = login.headers['set-cookie']![0]!.split(';')[0]!;
    const rot = await request(app).post('/auth/refresh').set('Cookie', cookie1).set('X-DocBook-CSRF', '1');
    expect(rot.status).toBe(200);
    const cookie2 = rot.headers['set-cookie']![0]!.split(';')[0]!;
    // Attacker replays the stolen old cookie later (outside the 30 s multi-tab grace window).
    await pool.query(`UPDATE refresh_tokens SET revoked_at = now() - interval '5 minutes' WHERE revoked_at IS NOT NULL`);
    expect((await request(app).post('/auth/refresh').set('Cookie', cookie1).set('X-DocBook-CSRF', '1')).status).toBe(401);
    // …and the legitimate user's newer token is now dead too.
    expect((await request(app).post('/auth/refresh').set('Cookie', cookie2).set('X-DocBook-CSRF', '1')).status).toBe(401);
  });

  it('refresh without the CSRF header is refused', async () => {
    expect((await request(app).post('/auth/refresh').set('Cookie', 'db_rt=whatever-long-enough-token')).status).toBe(403);
  });
});

describe('public directory', () => {
  it('filters by Islamabad sector and hides unverified doctors', async () => {
    await pool.query(`INSERT INTO doctors (full_name, gender, specialty_id) VALUES ('Dr. Unverified', 'male', 1)`);
    const res = await request(app).get('/v1/doctors?sector=F-8');
    expect(res.status).toBe(200);
    expect(res.body.doctors.map((d: any) => d.name)).toContain('Dr. Race Test');
    expect(res.body.doctors.map((d: any) => d.name)).not.toContain('Dr. Unverified');
    expect(res.headers['cache-control']).toMatch(/public/);
    const none = await request(app).get('/v1/doctors?sector=I-14');
    expect(none.body.total).toBe(0);
  });

  it('fuzzy-matches misspelled names and treats SQL-looking input as plain text', async () => {
    const fuzzy = await request(app).get('/v1/doctors?q=Rce%20Test');
    expect(fuzzy.body.doctors.length).toBeGreaterThan(0);
    const inj = await request(app).get(`/v1/doctors?q=${encodeURIComponent("' OR 1=1; DROP TABLE users; --")}`);
    expect(inj.status).toBe(200);
    expect((await pool.query(`SELECT to_regclass('users') AS t`)).rows[0].t).toBe('users');
  });

  it('never caches availability', async () => {
    const res = await request(app).get(`/v1/practices/${fx.practiceId}/availability?days=7`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.days).toHaveLength(7);
  });
});

describe('admin doctor onboarding', () => {
  let adminTok: string;
  let docId: string;
  beforeAll(async () => {
    const hash = await hashPassword('Str0ng-password');
    const a = await pool.query(`INSERT INTO users (role, full_name, email, phone_e164, password_hash)
      VALUES ('super_admin','Root','root@x.pk','+923009990009',$1) RETURNING id`, [hash]);
    adminTok = staffToken(a.rows[0].id, 'super_admin');
    docId = (await pool.query(`INSERT INTO doctors (full_name, gender, specialty_id, legacy_source)
      VALUES ('Dr. Imported 100% Real_Name', 'male', (SELECT id FROM specialties WHERE slug='dentist'), 'Marham') RETURNING id`)).rows[0].id;
  });

  it('lists unlisted imported doctors with search (LIKE wildcards are literal)', async () => {
    const res = await request(app).get('/v1/manage/doctors?status=unlisted&q=100%25%20Real_').set(bearer(adminTok));
    expect(res.status).toBe(200);
    expect(res.body.doctors.map((d: any) => d.id)).toEqual([docId]);
    const wild = await request(app).get('/v1/manage/doctors?q=%25').set(bearer(adminTok));
    expect(wild.body.doctors.every((d: any) => d.fullName.includes('%'))).toBe(true);
  });

  it('only super_admin can use it', async () => {
    const res = await request(app).get('/v1/manage/doctors').set(bearer(staffToken(fx.adminA, 'clinic_admin')));
    expect(res.status).toBe(403);
  });

  it('cannot list a doctor without a PMDC number; can after adding one', async () => {
    expect((await request(app).post(`/v1/manage/doctors/${docId}/verify`).set(bearer(adminTok)).send({})).status).toBe(400);
    const patch = await request(app).patch(`/v1/manage/doctors/${docId}`).set(bearer(adminTok))
      .send({ pmdcNumber: '12345-p', experienceYears: 7, fullName: 'Dr. Imported Real' });
    expect(patch.status).toBe(200);
    expect((await request(app).post(`/v1/manage/doctors/${docId}/verify`).set(bearer(adminTok)).send({})).status).toBe(200);
    const detail = await request(app).get(`/v1/manage/doctors/${docId}`).set(bearer(adminTok));
    expect(detail.body).toMatchObject({ pmdcNumber: '12345-P', isListed: true, experienceYears: 7, fullName: 'Dr. Imported Real' });
  });

  it('rejects a duplicate PMDC number, and removing the PMDC number unlists the doctor', async () => {
    const dup = await request(app).patch(`/v1/manage/doctors/${docId}`).set(bearer(adminTok)).send({ pmdcNumber: 'T-1' });
    expect(dup.status).toBe(409);
    await request(app).patch(`/v1/manage/doctors/${docId}`).set(bearer(adminTok)).send({ pmdcNumber: null });
    const detail = await request(app).get(`/v1/manage/doctors/${docId}`).set(bearer(adminTok));
    expect(detail.body.isListed).toBe(false);
  });

  it('edits a clinic and shows practices with hours on the doctor detail', async () => {
    const r = await request(app).patch(`/v1/manage/clinics/${fx.clinicA}`).set(bearer(adminTok))
      .send({ address: 'Street 5, F-8 Markaz', phone: '051-2800500', hospital: 'ali-medical' });
    expect(r.status).toBe(200);
    const detail = await request(app).get(`/v1/manage/doctors/${fx.doctorId}`).set(bearer(adminTok));
    const pr = detail.body.practices.find((p: any) => p.clinic.id === fx.clinicA);
    expect(pr.clinic).toMatchObject({ address: 'Street 5, F-8 Markaz', phone: '+92512800500', hospital: 'ali-medical' });
    expect(pr.hours).toHaveLength(7);
  });
});

describe('directory profiles (visible, not bookable) and claims', () => {
  let adminTok: string;
  let dirDoc: string;
  let dirPractice: string;
  beforeAll(async () => {
    const hash = await hashPassword('Str0ng-password');
    const a = await pool.query(`INSERT INTO users (role, full_name, email, phone_e164, password_hash)
      VALUES ('super_admin','Root2','root2@x.pk','+923009990010',$1) RETURNING id`, [hash]);
    adminTok = staffToken(a.rows[0].id, 'super_admin');
    dirDoc = (await pool.query(`INSERT INTO doctors (full_name, gender, specialty_id, about, legacy_source)
      VALUES ('Dr. Directory Zubair', 'male', (SELECT id FROM specialties WHERE slug='urologist'), 'Copied bio from another site', 'Marham') RETURNING id`)).rows[0].id;
    await pool.query(`UPDATE clinics SET phone_e164 = '+92512223344' WHERE id = $1`, [fx.clinicB]);
    dirPractice = (await pool.query(`INSERT INTO practices (doctor_id, clinic_id, fee_pkr) VALUES ($1, $2, 2200) RETURNING id`, [dirDoc, fx.clinicB])).rows[0].id;
    // hours exist, but a directory doctor must still not be bookable
    await pool.query(`INSERT INTO practice_hours (practice_id, weekday, start_time, end_time) SELECT $1, d, '09:00', '13:00' FROM generate_series(0,6) d`, [dirPractice]);
  });

  const names = async (qs = '') => (await request(app).get(`/v1/doctors?pageSize=50${qs}`)).body.doctors.map((d: any) => d.name);

  it('a hidden doctor is not public', async () => {
    expect(await names('&q=Zubair')).not.toContain('Dr. Directory Zubair');
    expect((await request(app).get(`/v1/doctors/${dirDoc}`)).status).toBe(404);
    expect((await request(app).post(`/v1/doctors/${dirDoc}/claims`).send({ kind: 'claim', requester: 'Zubair', relation: 'doctor', phone: '03001234567' })).status).toBe(404);
  });

  it('bulk-add puts imported doctors with a clinic in the directory; they show as not bookable, without copied bios', async () => {
    const r = await request(app).post('/v1/manage/directory/bulk-add').set(bearer(adminTok));
    expect(r.body.added).toBeGreaterThan(0);
    const res = await request(app).get('/v1/doctors?q=Zubair');
    const d = res.body.doctors.find((x: any) => x.name === 'Dr. Directory Zubair');
    expect(d).toMatchObject({ bookable: false });
    expect(d.practices[0].phone).toBe('+92512223344');
    const profile = await request(app).get(`/v1/doctors/${dirDoc}`);
    expect(profile.body).toMatchObject({ bookable: false, about: null });
    expect(await names('&bookable=true')).not.toContain('Dr. Directory Zubair');
  });

  it('bookable doctors rank before directory profiles', async () => {
    const list = await names();
    expect(list.indexOf('Dr. Race Test')).toBeLessThan(list.indexOf('Dr. Directory Zubair'));
  });

  it('cannot be booked even though the clinic has hours', async () => {
    const day = (await pool.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date + 1, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const slots = await request(app).get(`/v1/practices/${dirPractice}/slots?date=${day}`);
    expect(slots.body.slots).toHaveLength(0);
    const p = await makePatient();
    const res = await request(app).post('/v1/appointments').set(bearer(p.token)).set('Idempotency-Key', randomUUID())
      .send({ practiceId: dirPractice, start: `${day}T09:00:00+05:00` });
    expect(res.status).toBe(409);
  });

  it('accepts a claim, rejects bad phones and duplicates', async () => {
    const bad = await request(app).post(`/v1/doctors/${dirDoc}/claims`).send({ kind: 'claim', requester: 'Zubair', relation: 'doctor', phone: '12345' });
    expect(bad.status).toBe(400);
    const ok = await request(app).post(`/v1/doctors/${dirDoc}/claims`)
      .send({ kind: 'remove', requester: 'Dr Zubair', relation: 'doctor', phone: '0300 765 4321', pmdcNumber: '9999-p', message: '<b>please remove</b>' });
    expect(ok.status).toBe(201);
    const dup = await request(app).post(`/v1/doctors/${dirDoc}/claims`).send({ kind: 'remove', requester: 'Dr Zubair', relation: 'doctor', phone: '03007654321' });
    expect(dup.status).toBe(409);
  });

  it('completing a removal hides the profile and bulk-add never re-adds it', async () => {
    const claims = await request(app).get('/v1/manage/claims').set(bearer(adminTok));
    const c = claims.body.claims.find((x: any) => x.doctorId === dirDoc);
    expect(c).toMatchObject({ kind: 'remove', pmdcNumber: '9999-P', phone: '+923007654321', message: '<b>please remove</b>' });
    expect((await request(app).post(`/v1/manage/claims/${c.id}/resolve`).set(bearer(adminTok)).send({ status: 'done' })).status).toBe(200);
    expect((await request(app).get(`/v1/doctors/${dirDoc}`)).status).toBe(404);
    await request(app).post('/v1/manage/directory/bulk-add').set(bearer(adminTok));
    expect((await request(app).get(`/v1/doctors/${dirDoc}`)).status).toBe(404);
    const again = await request(app).post(`/v1/manage/doctors/${dirDoc}/directory`).set(bearer(adminTok)).send({ show: true });
    expect(again.status).toBe(409);
    expect((await request(app).post(`/v1/manage/claims/${c.id}/resolve`).set(bearer(adminTok)).send({ status: 'done' })).status).toBe(404);
  });

  it('claims inbox is admin-only', async () => {
    expect((await request(app).get('/v1/manage/claims').set(bearer(staffToken(fx.adminA, 'clinic_admin')))).status).toBe(403);
  });
});
