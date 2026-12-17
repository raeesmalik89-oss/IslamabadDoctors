import { Router, type Request } from 'express';
import { z } from 'zod';
import { adminClinicIds, invalidateUserCache, requireAuth, requireRole } from '../auth/middleware.js';
import { hashPassword, passwordPolicy } from '../auth/password.js';
import { pool, pgErrorInfo, withTransaction } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { audit } from '../lib/audit.js';
import { invalidatePublicCache, noStore } from '../lib/cache.js';
import { scheduleSiteRebuild } from '../lib/rebuild.js';
import { parsePkMobile, parsePkPhone } from '../lib/phone.js';

/**
 * Management API.
 *  super_admin  → platform: clinics, doctor profiles & PMDC verification, staff accounts, audit log.
 *  clinic_admin → only their own clinic(s): practices, weekly hours, closures.
 */
export const manageRouter = Router();
manageRouter.use(requireAuth, (_req, res, next) => { noStore(res); next(); });

const superAdmin = requireRole('super_admin');
const clinicStaff = requireRole('clinic_admin', 'super_admin');

const pkPhone = z.string().max(40).transform((v, ctx) => {
  const p = parsePkPhone(v);
  if (!p) { ctx.addIssue({ code: 'custom', message: 'Invalid Pakistani phone number' }); return z.NEVER; }
  return p.e164;
});
const pkMobile = z.string().max(40).transform((v, ctx) => {
  const p = parsePkMobile(v);
  if (!p) { ctx.addIssue({ code: 'custom', message: 'Must be a Pakistani mobile number (03xx)' }); return z.NEVER; }
  return p.e164;
});
const plainText = (max: number) => z.string().trim().min(1).max(max);
const httpsUrl = z.url({ protocol: /^https$/ }).max(500);

async function idOf(table: 'sectors' | 'hospitals' | 'specialties', col: 'code' | 'slug', value: string): Promise<number> {
  const { rows } = await pool.query(`SELECT id FROM ${table} WHERE ${col} = $1`, [value]);
  if (!rows[0]) throw badRequest('UNKNOWN_REFERENCE', `Unknown ${table.slice(0, -1)}: ${value}`);
  return rows[0].id;
}

async function assertClinicAccess(req: Request, clinicId: string): Promise<void> {
  if (req.user!.role === 'super_admin') return;
  if (!(await adminClinicIds(req.user!.id)).includes(clinicId)) throw notFound('Clinic');
}

async function practiceClinic(practiceId: string): Promise<string> {
  const { rows } = await pool.query(`SELECT clinic_id FROM practices WHERE id = $1`, [practiceId]);
  if (!rows[0]) throw notFound('Practice');
  return rows[0].clinic_id;
}

// ── Clinics (super_admin) ─────────────────────────────────────────────────
const clinicSchema = z.object({
  name: plainText(150),
  sector: z.string().max(30),
  hospital: z.string().max(60).optional(),
  address: plainText(300),
  phone: pkPhone.optional(),
  lat: z.number().min(33.4).max(33.9).optional(),
  lng: z.number().min(72.7).max(73.4).optional(),
});

manageRouter.post('/clinics', superAdmin, async (req, res) => {
  const b = clinicSchema.parse(req.body);
  const { rows } = await pool.query(
    `INSERT INTO clinics (name, sector_id, hospital_id, address, phone_e164, lat, lng)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [b.name, await idOf('sectors', 'code', b.sector), b.hospital ? await idOf('hospitals', 'slug', b.hospital) : null,
      b.address, b.phone ?? null, b.lat ?? null, b.lng ?? null],
  );
  await audit(req, 'clinic.create', 'clinic', rows[0].id);
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.status(201).json({ id: rows[0].id });
});

manageRouter.get('/clinics', clinicStaff, async (req, res) => {
  const scoped = req.user!.role === 'clinic_admin' ? await adminClinicIds(req.user!.id) : null;
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.address, c.phone_e164 AS phone, c.is_active AS "isActive", s.code AS sector, h.short_name AS hospital
     FROM clinics c JOIN sectors s ON s.id = c.sector_id LEFT JOIN hospitals h ON h.id = c.hospital_id
     WHERE ($1::uuid[] IS NULL OR c.id = ANY($1)) ORDER BY c.name LIMIT 500`,
    [scoped],
  );
  res.json({ clinics: rows });
});

// ── Doctors (super_admin) ─────────────────────────────────────────────────
const doctorSchema = z.object({
  fullName: plainText(120),
  gender: z.enum(['male', 'female']),
  specialty: z.string().max(60),
  pmdcNumber: z.string().trim().toUpperCase().regex(/^[0-9A-Z-]{3,20}$/).optional(),
  qualifications: plainText(200).optional(),
  experienceYears: z.number().int().min(0).max(70).optional(),
  about: z.string().trim().max(2000).optional(),
  photoUrl: httpsUrl.optional(),
});

manageRouter.post('/doctors', superAdmin, async (req, res) => {
  const b = doctorSchema.parse(req.body);
  try {
    const { rows } = await pool.query(
      `INSERT INTO doctors (full_name, gender, specialty_id, pmdc_number, qualifications, experience_years, about, photo_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [b.fullName, b.gender, await idOf('specialties', 'slug', b.specialty), b.pmdcNumber ?? null,
        b.qualifications ?? null, b.experienceYears ?? null, b.about ?? null, b.photoUrl ?? null],
    );
    await audit(req, 'doctor.create', 'doctor', rows[0].id);
    res.status(201).json({ id: rows[0].id });
  } catch (err) {
    if (pgErrorInfo(err).code === '23505') throw conflict('PMDC_EXISTS', 'A doctor with this PMDC number already exists');
    throw err;
  }
});

/** PMDC verification gate: only verified doctors can be listed (enforced again by a DB CHECK). */
manageRouter.post('/doctors/:id/verify', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const { listed } = z.object({ listed: z.boolean().default(true) }).parse(req.body ?? {});
  const { rowCount } = await pool.query(
    `UPDATE doctors SET verified_at = coalesce(verified_at, now()), is_listed = $2
     WHERE id = $1 AND pmdc_number IS NOT NULL`,
    [id, listed],
  );
  if (!rowCount) throw badRequest('PMDC_REQUIRED', 'Doctor not found or has no PMDC number on file');
  await audit(req, 'doctor.verify', 'doctor', id, { listed });
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

manageRouter.post('/doctors/:id/unlist', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  await pool.query(`UPDATE doctors SET is_listed = false WHERE id = $1`, [id]);
  await audit(req, 'doctor.unlist', 'doctor', id);
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

// ── Doctor onboarding (super_admin): list, inspect, edit ─────────────────
const escapeLike = (v: string) => v.replace(/[\\%_]/g, (m) => `\\${m}`);

manageRouter.get('/doctors', superAdmin, async (req, res) => {
  const q = z.object({
    q: z.string().trim().max(80).optional().transform((v) => (v ? v : undefined)),
    // listed = bookable; directory = visible, not bookable; hidden = not public; unlisted = not bookable (directory + hidden)
    status: z.enum(['all', 'listed', 'directory', 'hidden', 'unlisted']).default('all'),
    page: z.coerce.number().int().min(1).max(200).default(1),
  }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT d.id, d.full_name AS "fullName", d.gender, sp.slug AS specialty, sp.name AS "specialtyName",
            d.pmdc_number AS "pmdcNumber", d.qualifications, d.experience_years AS "experienceYears",
            d.verified_at IS NOT NULL AS verified, d.is_listed AS "isListed", d.legacy_source AS "legacySource",
            d.in_directory AS "inDirectory", d.directory_opt_out AS "directoryOptOut",
            (SELECT count(*) FROM profile_claims pc WHERE pc.doctor_id = d.id AND pc.status = 'pending') AS "pendingClaims",
            (SELECT count(*) FROM practices p WHERE p.doctor_id = d.id AND p.is_active) AS "activePractices",
            (SELECT count(*) FROM practice_hours ph JOIN practices p ON p.id = ph.practice_id
              WHERE p.doctor_id = d.id AND p.is_active) AS "hourRanges",
            count(*) OVER () AS total
     FROM doctors d JOIN specialties sp ON sp.id = d.specialty_id
     WHERE ($1::text IS NULL OR d.full_name ILIKE '%' || $2 || '%' OR d.pmdc_number ILIKE $2 || '%')
       AND ($3 = 'all' OR ($3 = 'listed' AND d.is_listed) OR ($3 = 'unlisted' AND NOT d.is_listed)
            OR ($3 = 'directory' AND d.in_directory AND NOT d.is_listed)
            OR ($3 = 'hidden' AND NOT d.in_directory AND NOT d.is_listed))
     ORDER BY d.is_listed, d.full_name
     LIMIT 50 OFFSET $4`,
    [q.q ?? null, q.q ? escapeLike(q.q) : null, q.status, (q.page - 1) * 50],
  );
  res.json({ total: rows[0]?.total ?? 0, page: q.page, doctors: rows.map(({ total: _t, ...r }) => r) });
});

manageRouter.get('/doctors/:id', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const { rows } = await pool.query(
    `SELECT d.id, d.full_name AS "fullName", d.gender, sp.slug AS specialty, d.pmdc_number AS "pmdcNumber",
            d.qualifications, d.experience_years AS "experienceYears", d.about, d.photo_url AS "photoUrl",
            d.verified_at AS "verifiedAt", d.is_listed AS "isListed", d.legacy_source AS "legacySource",
            d.user_id IS NOT NULL AS "hasLogin", d.in_directory AS "inDirectory", d.directory_opt_out AS "directoryOptOut",
            coalesce((SELECT json_agg(json_build_object('id', pc.id, 'kind', pc.kind, 'requester', pc.requester,
                'relation', pc.relation, 'phone', pc.phone_e164, 'pmdcNumber', pc.pmdc_number, 'message', pc.message,
                'status', pc.status, 'createdAt', pc.created_at) ORDER BY pc.created_at DESC)
              FROM profile_claims pc WHERE pc.doctor_id = d.id), '[]'::json) AS claims,
            coalesce((SELECT json_agg(json_build_object(
                'id', p.id, 'feePkr', p.fee_pkr, 'slotMinutes', p.slot_minutes, 'bookingHorizonDays', p.booking_horizon_days,
                'autoConfirm', p.auto_confirm, 'isActive', p.is_active,
                'clinic', json_build_object('id', c.id, 'name', c.name, 'sector', s.code, 'hospital', h.slug,
                                            'address', c.address, 'phone', c.phone_e164, 'isActive', c.is_active),
                'hours', coalesce((SELECT json_agg(json_build_object('weekday', ph.weekday,
                            'start', to_char(ph.start_time, 'HH24:MI'), 'end', to_char(ph.end_time, 'HH24:MI'))
                          ORDER BY ph.weekday, ph.start_time) FROM practice_hours ph WHERE ph.practice_id = p.id), '[]'::json)
              ) ORDER BY p.created_at)
             FROM practices p JOIN clinics c ON c.id = p.clinic_id JOIN sectors s ON s.id = c.sector_id
             LEFT JOIN hospitals h ON h.id = c.hospital_id
             WHERE p.doctor_id = d.id), '[]'::json) AS practices
     FROM doctors d JOIN specialties sp ON sp.id = d.specialty_id WHERE d.id = $1`,
    [id],
  );
  if (!rows[0]) throw notFound('Doctor');
  res.json(rows[0]);
});

manageRouter.patch('/doctors/:id', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const b = doctorSchema.partial().extend({
    pmdcNumber: z.string().trim().toUpperCase().regex(/^[0-9A-Z-]{3,20}$/, 'PMDC number: 3–20 letters, digits or dashes').nullable().optional(),
    qualifications: z.string().trim().max(200).nullable().optional(),
    about: z.string().trim().max(2000).nullable().optional(),
    experienceYears: z.number().int().min(0).max(70).nullable().optional(),
    photoUrl: httpsUrl.nullable().optional(),
  }).parse(req.body);

  // Column names come from this fixed map only; values are always parameters.
  const cols: Record<string, string> = {
    fullName: 'full_name', gender: 'gender', pmdcNumber: 'pmdc_number', qualifications: 'qualifications',
    experienceYears: 'experience_years', about: 'about', photoUrl: 'photo_url',
  };
  const sets: string[] = [];
  const vals: unknown[] = [id];
  for (const [key, col] of Object.entries(cols)) {
    if (key in b) { vals.push((b as Record<string, unknown>)[key] ?? null); sets.push(`${col} = $${vals.length}`); }
  }
  if (b.specialty) { vals.push(await idOf('specialties', 'slug', b.specialty)); sets.push(`specialty_id = $${vals.length}`); }
  if (!sets.length) throw badRequest('NOTHING_TO_UPDATE', 'No fields to update');
  // Removing the PMDC number also takes the doctor off the public site.
  if ('pmdcNumber' in b && !b.pmdcNumber) sets.push('is_listed = false', 'verified_at = NULL');
  try {
    const r = await pool.query(`UPDATE doctors SET ${sets.join(', ')} WHERE id = $1`, vals);
    if (!r.rowCount) throw notFound('Doctor');
  } catch (err) {
    if (pgErrorInfo(err).code === '23505') throw conflict('PMDC_EXISTS', 'Another doctor already has this PMDC number');
    throw err;
  }
  await audit(req, 'doctor.update', 'doctor', id, { fields: Object.keys(b) });
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

manageRouter.patch('/clinics/:id', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const b = clinicSchema.partial().extend({
    hospital: z.string().max(60).nullable().optional(),
    phone: pkPhone.nullable().optional(),
    isActive: z.boolean().optional(),
  }).parse(req.body);
  const sets: string[] = [];
  const vals: unknown[] = [id];
  const push = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (b.name !== undefined) push('name', b.name);
  if (b.address !== undefined) push('address', b.address);
  if (b.sector !== undefined) push('sector_id', await idOf('sectors', 'code', b.sector));
  if (b.hospital !== undefined) push('hospital_id', b.hospital ? await idOf('hospitals', 'slug', b.hospital) : null);
  if (b.phone !== undefined) push('phone_e164', b.phone);
  if (b.lat !== undefined) push('lat', b.lat);
  if (b.lng !== undefined) push('lng', b.lng);
  if (b.isActive !== undefined) push('is_active', b.isActive);
  if (!sets.length) throw badRequest('NOTHING_TO_UPDATE', 'No fields to update');
  const r = await pool.query(`UPDATE clinics SET ${sets.join(', ')} WHERE id = $1`, vals);
  if (!r.rowCount) throw notFound('Clinic');
  await audit(req, 'clinic.update', 'clinic', id, { fields: Object.keys(b) });
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

// ── Directory profiles (visible, not bookable) and claims ────────────────
manageRouter.post('/doctors/:id/directory', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const b = z.object({ show: z.boolean(), clearOptOut: z.boolean().default(false) }).parse(req.body ?? {});
  const { rows } = await pool.query(`SELECT directory_opt_out FROM doctors WHERE id = $1`, [id]);
  if (!rows[0]) throw notFound('Doctor');
  if (b.show && rows[0].directory_opt_out && !b.clearOptOut) {
    throw conflict('OPTED_OUT', 'This doctor asked to be removed. Only re-add them if they asked you to (tick the confirmation).');
  }
  await pool.query(
    `UPDATE doctors SET in_directory = $2, directory_opt_out = CASE WHEN $3 THEN false ELSE directory_opt_out END WHERE id = $1`,
    [id, b.show, b.clearOptOut]);
  await audit(req, b.show ? 'doctor.directory_show' : 'doctor.directory_hide', 'doctor', id, { clearOptOut: b.clearOptOut });
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

/** Show every hidden doctor that has a clinic, except those who opted out. */
manageRouter.post('/directory/bulk-add', superAdmin, async (req, res) => {
  const r = await pool.query(
    `UPDATE doctors d SET in_directory = true
     WHERE NOT d.is_listed AND NOT d.in_directory AND NOT d.directory_opt_out
       AND EXISTS (SELECT 1 FROM practices p JOIN clinics c ON c.id = p.clinic_id AND c.is_active
                   WHERE p.doctor_id = d.id AND p.is_active)
     RETURNING d.id`);
  await audit(req, 'doctor.directory_bulk_add', 'doctor', null, { count: r.rowCount });
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ added: r.rowCount });
});

manageRouter.get('/claims', superAdmin, async (req, res) => {
  const { status } = z.object({ status: z.enum(['pending', 'all']).default('pending') }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT pc.id, pc.kind, pc.requester, pc.relation, pc.phone_e164 AS phone, pc.pmdc_number AS "pmdcNumber",
            pc.message, pc.status, pc.created_at AS "createdAt", d.id AS "doctorId", d.full_name AS "doctorName"
     FROM profile_claims pc JOIN doctors d ON d.id = pc.doctor_id
     WHERE ($1 = 'all' OR pc.status = 'pending')
     ORDER BY pc.created_at DESC LIMIT 200`,
    [status]);
  res.json({ claims: rows });
});

manageRouter.post('/claims/:id/resolve', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const { status } = z.object({ status: z.enum(['done', 'rejected']) }).parse(req.body);
  await withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE profile_claims SET status = $2, resolved_by = $3, resolved_at = now()
       WHERE id = $1 AND status = 'pending' RETURNING doctor_id, kind`,
      [id, status, req.user!.id]);
    if (!rows[0]) throw notFound('Pending claim');
    // A completed removal request hides the profile everywhere and blocks future bulk re-adds.
    if (status === 'done' && rows[0].kind === 'remove') {
      await c.query(`UPDATE doctors SET in_directory = false, directory_opt_out = true, is_listed = false WHERE id = $1`, [rows[0].doctor_id]);
    }
    await audit(req, `claim.${status}`, 'profile_claim', id, { kind: rows[0].kind, doctorId: rows[0].doctor_id }, c);
  });
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

// ── Staff accounts (super_admin) ──────────────────────────────────────────
const staffSchema = z.object({
  role: z.enum(['doctor', 'clinic_admin', 'super_admin']),
  fullName: plainText(100),
  email: z.email().max(200),
  phone: pkMobile,
  password: z.string().max(128),
  doctorId: z.uuid().optional(),           // role=doctor: link to profile
  clinicIds: z.array(z.uuid()).max(20).optional(),  // role=clinic_admin
});

manageRouter.post('/staff-users', superAdmin, async (req, res) => {
  const b = staffSchema.parse(req.body);
  const weak = passwordPolicy(b.password);
  if (weak) throw badRequest('WEAK_PASSWORD', weak);
  if (b.role === 'doctor' && !b.doctorId) throw badRequest('DOCTOR_REQUIRED', 'doctorId is required for doctor accounts');
  if (b.role === 'clinic_admin' && !b.clinicIds?.length) throw badRequest('CLINIC_REQUIRED', 'clinicIds is required for clinic admins');
  const passwordHash = await hashPassword(b.password);
  try {
    const id = await withTransaction(async (c) => {
      const { rows } = await c.query(
        `INSERT INTO users (role, full_name, email, phone_e164, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [b.role, b.fullName, b.email, b.phone, passwordHash],
      );
      const userId: string = rows[0].id;
      if (b.role === 'doctor') {
        const r = await c.query(`UPDATE doctors SET user_id = $1 WHERE id = $2 AND user_id IS NULL`, [userId, b.doctorId]);
        if (!r.rowCount) throw conflict('DOCTOR_LINK', 'Doctor not found or already linked to an account');
      }
      for (const clinicId of b.clinicIds ?? []) {
        await c.query(`INSERT INTO clinic_admins (user_id, clinic_id) VALUES ($1, $2)`, [userId, clinicId]);
      }
      await audit(req, 'user.create_staff', 'user', userId, { role: b.role }, c);
      return userId;
    });
    res.status(201).json({ id });
  } catch (err) {
    const { code } = pgErrorInfo(err);
    if (code === '23505') throw conflict('USER_EXISTS', 'Email or phone is already in use');
    if (code === '23503') throw badRequest('UNKNOWN_CLINIC', 'One of the clinicIds does not exist');
    throw err;
  }
});

manageRouter.post('/users/:id/deactivate', superAdmin, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  await withTransaction(async (c) => {
    await c.query(`UPDATE users SET is_active = false WHERE id = $1`, [id]);
    await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
    await audit(req, 'user.deactivate', 'user', id, {}, c);
  });
  invalidateUserCache(id);
  res.json({ ok: true });
});

manageRouter.get('/audit', superAdmin, async (req, res) => {
  const q = z.object({ entityType: z.string().max(40), entityId: z.string().max(80).optional() }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT at, actor_user_id AS "actorUserId", actor_role AS "actorRole", action, entity_id AS "entityId", ip, meta
     FROM audit_log WHERE entity_type = $1 AND ($2::text IS NULL OR entity_id = $2) ORDER BY at DESC LIMIT 200`,
    [q.entityType, q.entityId ?? null],
  );
  res.json({ events: rows });
});

// ── Practices, hours, closures (clinic_admin for own clinic, or super_admin) ──
const practiceSchema = z.object({
  doctorId: z.uuid(),
  feePkr: z.number().int().min(0).max(100_000),
  slotMinutes: z.union([z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(45), z.literal(60)]).default(15),
  bookingHorizonDays: z.number().int().min(1).max(90).default(30),
  autoConfirm: z.boolean().default(false),
});

manageRouter.post('/clinics/:clinicId/practices', clinicStaff, async (req, res) => {
  const { clinicId } = z.object({ clinicId: z.uuid() }).parse(req.params);
  await assertClinicAccess(req, clinicId);
  const b = practiceSchema.parse(req.body);
  try {
    const { rows } = await pool.query(
      `INSERT INTO practices (doctor_id, clinic_id, fee_pkr, slot_minutes, booking_horizon_days, auto_confirm)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [b.doctorId, clinicId, b.feePkr, b.slotMinutes, b.bookingHorizonDays, b.autoConfirm],
    );
    await audit(req, 'practice.create', 'practice', rows[0].id, { clinicId });
    invalidatePublicCache();
  scheduleSiteRebuild('directory change');
    res.status(201).json({ id: rows[0].id });
  } catch (err) {
    const { code } = pgErrorInfo(err);
    if (code === '23505') throw conflict('PRACTICE_EXISTS', 'This doctor is already attached to this clinic');
    if (code === '23503') throw badRequest('UNKNOWN_DOCTOR', 'Doctor not found');
    throw err;
  }
});

manageRouter.patch('/practices/:id', clinicStaff, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  await assertClinicAccess(req, await practiceClinic(id));
  const b = practiceSchema.omit({ doctorId: true }).partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
  await pool.query(
    `UPDATE practices SET fee_pkr = coalesce($2, fee_pkr), slot_minutes = coalesce($3, slot_minutes),
            booking_horizon_days = coalesce($4, booking_horizon_days), auto_confirm = coalesce($5, auto_confirm),
            is_active = coalesce($6, is_active)
     WHERE id = $1`,
    [id, b.feePkr ?? null, b.slotMinutes ?? null, b.bookingHorizonDays ?? null, b.autoConfirm ?? null, b.isActive ?? null],
  );
  await audit(req, 'practice.update', 'practice', id, b);
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24h)');
const hoursSchema = z.object({
  hours: z.array(z.object({ weekday: z.number().int().min(0).max(6), start: hhmm, end: hhmm }))
    .max(42)
    .refine((hs) => hs.every((h) => h.end > h.start), 'Each end time must be after its start time'),
});

/** Replace the weekly schedule atomically: patients never see a half-updated timetable. */
manageRouter.put('/practices/:id/hours', clinicStaff, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  await assertClinicAccess(req, await practiceClinic(id));
  const { hours } = hoursSchema.parse(req.body);
  try {
    await withTransaction(async (c) => {
      await c.query(`DELETE FROM practice_hours WHERE practice_id = $1`, [id]);
      for (const h of hours) {
        await c.query(`INSERT INTO practice_hours (practice_id, weekday, start_time, end_time) VALUES ($1, $2, $3, $4)`,
          [id, h.weekday, h.start, h.end]);
      }
      await audit(req, 'practice.hours_replace', 'practice', id, { count: hours.length }, c);
    });
  } catch (err) {
    if (pgErrorInfo(err).code === '23P01') throw badRequest('OVERLAPPING_HOURS', 'Two time ranges on the same day overlap');
    throw err;
  }
  invalidatePublicCache();
  scheduleSiteRebuild('directory change');
  res.json({ ok: true });
});

manageRouter.post('/practices/:id/closures', clinicStaff, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  await assertClinicAccess(req, await practiceClinic(id));
  const b = z.object({
    from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), note: z.string().trim().max(200).optional(),
  }).refine((v) => new Date(v.to) > new Date(v.from), 'to must be after from').parse(req.body);

  // Existing bookings inside the closure are reported back, not silently cancelled:
  // a human at the clinic should call those patients.
  const result = await withTransaction(async (c) => {
    const ins = await c.query(
      `INSERT INTO practice_closures (practice_id, during, note) VALUES ($1, tstzrange($2, $3, '[)'), $4) RETURNING id`,
      [id, b.from, b.to, b.note ?? null],
    );
    const affected = await c.query(
      `SELECT a.id, lower(a.slot) AS start, u.full_name AS "patientName", u.phone_e164 AS "patientPhone"
       FROM appointments a JOIN users u ON u.id = a.patient_id
       WHERE a.practice_id = $1 AND a.status IN ('pending','confirmed') AND a.slot && tstzrange($2, $3, '[)')
       ORDER BY lower(a.slot)`,
      [id, b.from, b.to],
    );
    await audit(req, 'practice.closure_add', 'practice', id, { closureId: ins.rows[0].id }, c);
    return { closureId: ins.rows[0].id, affectedAppointments: affected.rows };
  });
  res.status(201).json(result);
});
