/**
 * Import the old doctors.json (scraped/hand-entered) into PostgreSQL.
 *
 * Everything is imported UNLISTED. Those doctors never agreed to take bookings
 * through DocBook and have no PMDC number on file, so they are not bookable
 * until a super_admin verifies them and the clinic sets weekly hours.
 *
 * Usage: npm run import:legacy            (reads ../doctors.json)
 */
import { readFile } from 'node:fs/promises';
import { pool, withTransaction } from '../src/db.js';
import { parsePkPhone } from '../src/lib/phone.js';

interface LegacyDoctor {
  name?: string; specialty?: string; qualification?: string; experience?: number; fee?: number;
  area?: string; clinic?: string; address?: string; phone?: string; gender?: string; source?: string; about?: string;
}

const SPECIALTY_ALIASES: Record<string, string> = {
  'general physician': 'general-physician', 'physician': 'general-physician', 'family physician': 'general-physician',
  'cardiologist': 'cardiologist', 'gynecologist': 'gynecologist', 'gynaecologist': 'gynecologist', 'obstetrician': 'gynecologist',
  'neurosurgeon': 'neurosurgeon', 'rheumatologist': 'rheumatologist',
  'pediatrician': 'pediatrician', 'paediatrician': 'pediatrician', 'child specialist': 'pediatrician',
  'dermatologist': 'dermatologist', 'skin specialist': 'dermatologist', 'neurologist': 'neurologist',
  'ent specialist': 'ent-specialist', 'ent': 'ent-specialist', 'eye specialist': 'eye-specialist',
  'ophthalmologist': 'eye-specialist', 'dentist': 'dentist', 'orthopedic surgeon': 'orthopedic-surgeon',
  'orthopedic': 'orthopedic-surgeon', 'psychiatrist': 'psychiatrist', 'urologist': 'urologist',
  'gastroenterologist': 'gastroenterologist', 'pulmonologist': 'pulmonologist', 'endocrinologist': 'endocrinologist',
  'nephrologist': 'nephrologist', 'oncologist': 'oncologist', 'general surgeon': 'general-surgeon',
  'physiotherapist': 'physiotherapist', 'nutritionist': 'nutritionist', 'dietitian': 'nutritionist',
};

/** "F-8 Markaz" → "F-8", "G-9/4" → "G-9", "blue area" → "Blue Area" */
function sectorCode(area: string | undefined, known: Map<string, string>): string | null {
  if (!area) return null;
  const m = area.toUpperCase().match(/\b([A-I])\s*-?\s*(\d{1,2})\b/);
  if (m) {
    const code = `${m[1]}-${m[2]}`;
    return known.has(code.toLowerCase()) ? code : null;
  }
  return known.get(area.trim().toLowerCase()) ?? known.get(area.replace(/\s*(markaz|supermarket)\s*$/i, '').trim().toLowerCase()) ?? null;
}

async function main() {
  const file = process.argv[2] ?? '../doctors.json';
  const json = JSON.parse(await readFile(file, 'utf8')) as { doctors?: LegacyDoctor[] };
  const list = json.doctors ?? [];

  const sectors = new Map<string, string>(
    (await pool.query(`SELECT code FROM sectors`)).rows.map((r) => [String(r.code).toLowerCase(), r.code]),
  );
  const specialties = new Map<string, number>(
    (await pool.query(`SELECT id, slug FROM specialties`)).rows.map((r) => [r.slug, r.id]),
  );

  const skipped: string[] = [];
  let imported = 0;
  for (const d of list) {
    const name = d.name?.trim();
    const slug = SPECIALTY_ALIASES[(d.specialty ?? '').trim().toLowerCase()];
    const sector = sectorCode(d.area, sectors);
    const gender = d.gender?.toLowerCase() === 'female' ? 'female' : d.gender?.toLowerCase() === 'male' ? 'male' : null;
    if (!name || !slug || !sector || !gender) {
      skipped.push(`${name ?? '(no name)'}: ${!slug ? `specialty "${d.specialty}"` : !sector ? `area "${d.area}"` : 'gender'}`);
      continue;
    }
    await withTransaction(async (c) => {
      const clinicName = (d.clinic?.trim() || `${name} Clinic`).slice(0, 150);
      const phone = d.phone ? parsePkPhone(d.phone)?.e164 ?? null : null;
      const existingClinic = await c.query(
        `SELECT c.id FROM clinics c JOIN sectors s ON s.id = c.sector_id WHERE lower(c.name) = lower($1) AND s.code = $2`,
        [clinicName, sector],
      );
      const clinicId = existingClinic.rows[0]?.id ?? (await c.query(
        `INSERT INTO clinics (name, sector_id, address, phone_e164)
         VALUES ($1, (SELECT id FROM sectors WHERE code = $2), $3, $4) RETURNING id`,
        [clinicName, sector, (d.address?.trim() || `${sector}, Islamabad`).slice(0, 300), phone],
      )).rows[0].id;

      const dup = await c.query(
        `SELECT id FROM doctors WHERE lower(full_name) = lower($1) AND specialty_id = $2`, [name, specialties.get(slug)],
      );
      const doctorId = dup.rows[0]?.id ?? (await c.query(
        `INSERT INTO doctors (full_name, gender, specialty_id, qualifications, experience_years, about, legacy_source)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [name.slice(0, 120), gender, specialties.get(slug), d.qualification?.slice(0, 200) || null,
          Number.isInteger(d.experience) && d.experience! > 0 && d.experience! <= 70 ? d.experience : null,
          d.about?.slice(0, 2000) || null, d.source?.slice(0, 40) || 'legacy'],
      )).rows[0].id;

      await c.query(
        `INSERT INTO practices (doctor_id, clinic_id, fee_pkr) VALUES ($1, $2, $3) ON CONFLICT (doctor_id, clinic_id) DO NOTHING`,
        [doctorId, clinicId, Number.isInteger(d.fee) && d.fee! >= 0 && d.fee! <= 100000 ? d.fee : 0],
      );
    });
    imported++;
  }
  console.log(`Imported ${imported} doctors as UNLISTED (verify PMDC + set hours before listing).`);
  if (skipped.length) console.log(`Skipped ${skipped.length}:\n  ${skipped.join('\n  ')}`);
  await pool.end();
}

main().catch((err) => { console.error(err); process.exit(1); });
