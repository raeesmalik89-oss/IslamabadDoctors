import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { cached, noStore, publicCache } from '../lib/cache.js';
import { parsePkPhone } from '../lib/phone.js';
import { rateLimit } from 'express-rate-limit';

export const publicRouter = Router();

// ── Reference data: sectors, hospitals, specialties ───────────────────────
publicRouter.get('/reference', async (_req, res) => {
  const data = await cached('reference', 10 * 60_000, async () => {
    const [sectors, hospitals, specialties] = await Promise.all([
      pool.query(`SELECT code, name, zone FROM sectors ORDER BY sort_order, code`),
      pool.query(`SELECT h.slug, h.name, h.short_name AS "shortName", s.code AS sector, h.is_public AS "isPublic"
                  FROM hospitals h LEFT JOIN sectors s ON s.id = h.sector_id ORDER BY h.name`),
      pool.query(`SELECT sp.slug, sp.name, sp.name_ur AS "nameUr",
                         (SELECT count(*) FROM doctors d WHERE d.specialty_id = sp.id AND (d.is_listed OR d.in_directory)) AS "doctorCount"
                  FROM specialties sp ORDER BY sp.name`),
    ]);
    return { sectors: sectors.rows, hospitals: hospitals.rows, specialties: specialties.rows };
  });
  publicCache(res, 3600);
  res.json(data);
});

// ── Doctor search ─────────────────────────────────────────────────────────
const searchSchema = z.object({
  q: z.string().trim().max(80).optional().transform((v) => (v ? v : undefined)),
  specialty: z.string().regex(/^[a-z0-9-]+$/).max(60).optional(),
  sector: z.string().max(30).optional(),
  hospital: z.string().regex(/^[a-z0-9-]+$/).max(60).optional(),
  gender: z.enum(['male', 'female']).optional(),
  maxFee: z.coerce.number().int().min(0).max(100_000).optional(),
  // Cheap, index-backed "clinic open later today". Exact free slots come from /practices/:id/slots.
  openToday: z.stringbool().optional(),
  // Only doctors with online booking (excludes directory-only profiles).
  bookable: z.stringbool().optional(),
  sort: z.enum(['relevance', 'fee_asc', 'fee_desc', 'experience']).default('relevance'),
  page: z.coerce.number().int().min(1).max(20).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

// ORDER BY is chosen from a fixed map — user input never reaches SQL text.
const ORDER: Record<z.infer<typeof searchSchema>['sort'], string> = {
  relevance: `d.is_listed DESC, rank DESC, d.verified_at IS NOT NULL DESC, d.experience_years DESC NULLS LAST, d.id`,
  fee_asc: `pr.min_fee ASC, d.id`,
  fee_desc: `pr.min_fee DESC, d.id`,
  experience: `d.experience_years DESC NULLS LAST, d.id`,
};

publicRouter.get('/doctors', async (req, res) => {
  const f = searchSchema.parse(req.query);
  const key = `search:${JSON.stringify(f)}`;
  const data = await cached(key, f.openToday ? 15_000 : 60_000, async () => {
    const { rows } = await pool.query(
      `SELECT d.id, d.full_name, d.gender, d.qualifications, d.experience_years, d.photo_url,
              d.verified_at IS NOT NULL AS verified, d.is_listed AS bookable, sp.name AS specialty, sp.slug AS specialty_slug,
              pr.practices, pr.min_fee,
              CASE WHEN $1::text IS NULL THEN 0
                   ELSE ts_rank(d.search_doc, websearch_to_tsquery('simple', $1)) + word_similarity($1, d.full_name) END AS rank,
              count(*) OVER () AS total
       FROM doctors d
       JOIN specialties sp ON sp.id = d.specialty_id
       CROSS JOIN LATERAL (
         SELECT json_agg(json_build_object(
                  'practiceId', p.id, 'clinic', c.name, 'sector', sec.code, 'address', c.address,
                  'hospital', h.short_name, 'feePkr', p.fee_pkr, 'phone', c.phone_e164) ORDER BY p.fee_pkr) AS practices,
                min(p.fee_pkr) AS min_fee
         FROM practices p
         JOIN clinics c   ON c.id = p.clinic_id AND c.is_active
         JOIN sectors sec ON sec.id = c.sector_id
         LEFT JOIN hospitals h ON h.id = c.hospital_id
         WHERE p.doctor_id = d.id AND p.is_active
           AND ($3::text IS NULL OR sec.code = $3)
           AND ($4::text IS NULL OR h.slug = $4)
           AND ($6::int  IS NULL OR p.fee_pkr <= $6)
           AND (NOT $7::bool OR EXISTS (
                 SELECT 1 FROM practice_hours ph
                 WHERE ph.practice_id = p.id
                   AND ph.weekday = EXTRACT(DOW FROM now() AT TIME ZONE 'Asia/Karachi')
                   AND ph.end_time > (now() AT TIME ZONE 'Asia/Karachi')::time + interval '30 minutes'
                   AND NOT EXISTS (SELECT 1 FROM practice_closures pc
                                   WHERE pc.practice_id = p.id AND pc.during @> now())))
       ) pr
       WHERE (d.is_listed OR d.in_directory) AND pr.practices IS NOT NULL
         AND (NOT $11::bool OR d.is_listed)
         AND ($2::text IS NULL OR sp.slug = $2)
         AND ($5::gender_t IS NULL OR d.gender = $5)
         AND ($1::text IS NULL
              OR d.search_doc @@ websearch_to_tsquery('simple', $1)
              OR $1 <% d.full_name
              OR sp.name ILIKE '%' || $8 || '%')
       ORDER BY ${ORDER[f.sort]}
       LIMIT $9 OFFSET $10`,
      [f.q ?? null, f.specialty ?? null, f.sector ?? null, f.hospital ?? null, f.gender ?? null,
        f.maxFee ?? null, f.openToday ?? false, f.q ? escapeLike(f.q) : null, f.pageSize, (f.page - 1) * f.pageSize, f.bookable ?? false],
    );
    return {
      total: rows[0]?.total ?? 0,
      page: f.page,
      pageSize: f.pageSize,
      doctors: rows.map((r) => ({
        id: r.id, name: r.full_name, gender: r.gender, specialty: r.specialty, specialtySlug: r.specialty_slug,
        qualifications: r.qualifications, experienceYears: r.experience_years, photoUrl: r.photo_url,
        verified: r.verified, bookable: r.bookable, minFeePkr: r.min_fee, practices: r.practices,
      })),
    };
  });
  publicCache(res, f.openToday ? 15 : 60);
  res.json(data);
});

// ── Doctor profile ────────────────────────────────────────────────────────
publicRouter.get('/doctors/:id', async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const data = await cached(`doctor:${id}`, 60_000, async () => {
    const { rows } = await pool.query(
      `SELECT d.id, d.full_name, d.gender, d.qualifications, d.experience_years, d.photo_url,
              -- Bios on directory profiles came from other websites: never republished.
              CASE WHEN d.is_listed THEN d.about END AS about,
              d.verified_at IS NOT NULL AS verified, d.is_listed AS bookable, sp.name AS specialty, sp.slug AS specialty_slug,
              (SELECT json_agg(json_build_object(
                  'practiceId', p.id, 'feePkr', p.fee_pkr, 'slotMinutes', p.slot_minutes,
                  'clinic', json_build_object('id', c.id, 'name', c.name, 'address', c.address, 'phone', c.phone_e164,
                                              'sector', sec.code, 'hospital', h.short_name, 'lat', c.lat, 'lng', c.lng),
                  'hours', (SELECT coalesce(json_agg(json_build_object('weekday', ph.weekday,
                               'start', to_char(ph.start_time, 'HH24:MI'), 'end', to_char(ph.end_time, 'HH24:MI'))
                             ORDER BY ph.weekday, ph.start_time), '[]'::json)
                            FROM practice_hours ph WHERE ph.practice_id = p.id)
                ) ORDER BY p.fee_pkr)
               FROM practices p
               JOIN clinics c ON c.id = p.clinic_id AND c.is_active
               JOIN sectors sec ON sec.id = c.sector_id
               LEFT JOIN hospitals h ON h.id = c.hospital_id
               WHERE p.doctor_id = d.id AND p.is_active) AS practices
       FROM doctors d JOIN specialties sp ON sp.id = d.specialty_id
       WHERE d.id = $1 AND (d.is_listed OR d.in_directory)`,
      [id],
    );
    const r = rows[0];
    if (!r) throw notFound('Doctor'); // misses are not cached
    return {
      id: r.id, name: r.full_name, gender: r.gender, specialty: r.specialty, specialtySlug: r.specialty_slug,
      qualifications: r.qualifications, experienceYears: r.experience_years, about: r.about, photoUrl: r.photo_url,
      verified: r.verified, bookable: r.bookable, practices: r.practices ?? [],
    };
  });
  publicCache(res, 300);
  res.json(data);
});

// ── "Is this you?" claim / correct / remove a directory profile ─────────────
const claimLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false });
const claimSchema = z.object({
  kind: z.enum(['claim', 'correct', 'remove']),
  requester: z.string().trim().min(2).max(100),
  relation: z.enum(['doctor', 'clinic_staff', 'other']),
  phone: z.string().max(40),
  pmdcNumber: z.string().trim().toUpperCase().regex(/^[0-9A-Z-]{3,20}$/, 'PMDC number: 3–20 letters, digits or dashes').optional()
    .or(z.literal('').transform(() => undefined)),
  message: z.string().trim().max(1000).optional(),
});

publicRouter.post('/doctors/:id/claims', claimLimiter, async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const b = claimSchema.parse(req.body);
  const phone = parsePkPhone(b.phone);
  if (!phone) throw badRequest('INVALID_PHONE', 'Enter a Pakistani phone number so we can call you back');
  const d = await pool.query(`SELECT id FROM doctors WHERE id = $1 AND (is_listed OR in_directory)`, [id]);
  if (!d.rows[0]) throw notFound('Doctor');
  const dup = await pool.query(
    `SELECT 1 FROM profile_claims WHERE doctor_id = $1 AND phone_e164 = $2 AND status = 'pending' AND created_at > now() - interval '1 day'`,
    [id, phone.e164]);
  if (dup.rows[0]) throw new HttpError(409, 'ALREADY_SUBMITTED', 'We already have your request and will call you back.');
  await pool.query(
    `INSERT INTO profile_claims (doctor_id, kind, requester, relation, phone_e164, pmdc_number, message, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, b.kind, b.requester, b.relation, phone.e164, b.pmdcNumber ?? null, b.message ?? null, req.ip ?? null]);
  res.status(201).json({ ok: true });
});

// ── Availability (never cached: must reflect bookings made a second ago) ──
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

publicRouter.get('/practices/:id/availability', async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(30).default(14) }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT to_char(d, 'YYYY-MM-DD') AS date,
            (SELECT count(*) FROM available_slots($1, d::date)) AS free
     FROM generate_series((now() AT TIME ZONE 'Asia/Karachi')::date,
                          (now() AT TIME ZONE 'Asia/Karachi')::date + ($2::int - 1), interval '1 day') d`,
    [id, days],
  );
  noStore(res);
  res.json({ practiceId: id, days: rows });
});

publicRouter.get('/practices/:id/slots', async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const { date } = z.object({ date: dateSchema }).parse(req.query);
  const { rows } = await pool.query(
    `SELECT slot_start AS start, slot_end AS "end",
            to_char(slot_start AT TIME ZONE 'Asia/Karachi', 'HH12:MI AM') AS label
     FROM available_slots($1, $2::date)`,
    [id, date],
  );
  noStore(res);
  res.json({ practiceId: id, date, timezone: 'Asia/Karachi', slots: rows });
});
