/**
 * Demo data for local development: one clinic in F-8 (Ali Medical), one
 * verified doctor with evening hours, a clinic admin and a super admin.
 * Refuses to run in production.
 */
import { randomBytes } from 'node:crypto';
import { pool, withTransaction } from '../src/db.js';
import { hashPassword } from '../src/auth/password.js';

if (process.env.NODE_ENV === 'production') {
  console.error('seed-demo must not run in production');
  process.exit(1);
}

async function main() {
  const pw = process.env.DEMO_PASSWORD ?? `Demo-${randomBytes(6).toString('base64url')}1`;
  const hash = await hashPassword(pw);
  const ids = await withTransaction(async (c) => {
    const clinic = await c.query(
      `INSERT INTO clinics (name, sector_id, hospital_id, address, phone_e164, lat, lng)
       VALUES ('DocBook Demo Clinic', (SELECT id FROM sectors WHERE code='F-8'), (SELECT id FROM hospitals WHERE slug='ali-medical'),
               'Demo address, F-8 Markaz, Islamabad', '+92512800500', 33.7100, 73.0380) RETURNING id`,
    );
    const doctor = await c.query(
      `INSERT INTO doctors (full_name, gender, specialty_id, pmdc_number, qualifications, experience_years, about, verified_at, is_listed)
       VALUES ('Dr. Ayesha Demo', 'female', (SELECT id FROM specialties WHERE slug='gynecologist'), 'DEMO-00001',
               'MBBS, FCPS', 12, 'Demo profile for local testing.', now(), true) RETURNING id`,
    );
    const practice = await c.query(
      `INSERT INTO practices (doctor_id, clinic_id, fee_pkr, slot_minutes) VALUES ($1, $2, 2500, 15) RETURNING id`,
      [doctor.rows[0].id, clinic.rows[0].id],
    );
    for (let wd = 1; wd <= 6; wd++) {  // Mon–Sat, 5pm–9pm (typical Islamabad evening clinic)
      await c.query(`INSERT INTO practice_hours (practice_id, weekday, start_time, end_time) VALUES ($1, $2, '17:00', '21:00')`,
        [practice.rows[0].id, wd]);
    }
    const admin = await c.query(
      `INSERT INTO users (role, full_name, email, phone_e164, password_hash)
       VALUES ('clinic_admin', 'Demo Receptionist', 'reception@docbook.local', '+923001110001', $1) RETURNING id`, [hash],
    );
    await c.query(`INSERT INTO clinic_admins (user_id, clinic_id) VALUES ($1, $2)`, [admin.rows[0].id, clinic.rows[0].id]);
    await c.query(
      `INSERT INTO users (role, full_name, email, phone_e164, password_hash)
       VALUES ('super_admin', 'Platform Admin', 'admin@docbook.local', '+923001110002', $1)`, [hash],
    );
    const docUser = await c.query(
      `INSERT INTO users (role, full_name, email, phone_e164, password_hash)
       VALUES ('doctor', 'Dr. Ayesha Demo', 'ayesha@docbook.local', '+923001110003', $1) RETURNING id`, [hash],
    );
    await c.query(`UPDATE doctors SET user_id = $1 WHERE id = $2`, [docUser.rows[0].id, doctor.rows[0].id]);
    return { clinicId: clinic.rows[0].id, doctorId: doctor.rows[0].id, practiceId: practice.rows[0].id };
  });
  console.log('Demo data created:', ids);
  console.log(`Staff logins (password for all): ${pw}`);
  console.log('  admin@docbook.local (super_admin), reception@docbook.local (clinic_admin), ayesha@docbook.local (doctor)');
  await pool.end();
}
main().catch((err) => { console.error(err); process.exit(1); });
