/**
 * Remove the demo data created by seed-demo (and any test bookings with the demo doctor).
 *
 *   DATABASE_URL=... npm run remove-demo           → dry run: shows what would be deleted
 *   DATABASE_URL=... npm run remove-demo -- --yes  → deletes, in one transaction
 *
 * Refuses to delete the demo admin unless another active super_admin exists,
 * so you can never lock yourself out. Patient accounts are kept.
 */
import pg from 'pg';

const DEMO_PMDC = 'DEMO-00001';
const DEMO_CLINIC = 'DocBook Demo Clinic';
const DEMO_EMAIL_DOMAIN = '%@docbook.local';

async function main() {
  const apply = process.argv.includes('--yes');
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is required'); process.exit(1); }
  const client = new pg.Client({ connectionString: url, ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined });
  await client.connect();
  try {
    await client.query('BEGIN');
    const doctors = (await client.query(`SELECT id, full_name FROM doctors WHERE pmdc_number = $1`, [DEMO_PMDC])).rows;
    const clinics = (await client.query(`SELECT id, name FROM clinics WHERE name = $1`, [DEMO_CLINIC])).rows;
    const users = (await client.query(`SELECT id, email, role FROM users WHERE email LIKE $1`, [DEMO_EMAIL_DOMAIN])).rows;
    const doctorIds = doctors.map((d) => d.id);
    const clinicIds = clinics.map((c) => c.id);
    const appts = (await client.query(
      `SELECT count(*)::int AS n FROM appointments WHERE doctor_id = ANY($1::uuid[]) OR clinic_id = ANY($2::uuid[])`,
      [doctorIds, clinicIds])).rows[0].n;
    const otherAdmins = (await client.query(
      `SELECT count(*)::int AS n FROM users WHERE role = 'super_admin' AND is_active AND email NOT LIKE $1`, [DEMO_EMAIL_DOMAIN])).rows[0].n;
    const otherClinicPractices = (await client.query(
      `SELECT count(*)::int AS n FROM practices WHERE clinic_id = ANY($1::uuid[]) AND NOT (doctor_id = ANY($2::uuid[]))`,
      [clinicIds, doctorIds])).rows[0].n;

    console.log('Demo data found:');
    console.log(`  doctors:      ${doctors.map((d) => d.full_name).join(', ') || '(none)'}`);
    console.log(`  clinics:      ${clinics.map((c) => c.name).join(', ') || '(none)'}`);
    console.log(`  staff logins: ${users.map((u) => `${u.email} (${u.role})`).join(', ') || '(none)'}`);
    console.log(`  bookings with the demo doctor/clinic: ${appts}`);

    if (users.some((u) => u.role === 'super_admin') && otherAdmins === 0) {
      console.error('\nSTOP: no other super_admin exists. Run create-admin first, so you are not locked out.');
      await client.query('ROLLBACK');
      process.exit(1);
    }
    if (otherClinicPractices > 0) {
      console.error(`\nSTOP: ${otherClinicPractices} non-demo doctor(s) are attached to the demo clinic. Move them first.`);
      await client.query('ROLLBACK');
      process.exit(1);
    }
    if (!apply) {
      console.log('\nDry run only. Nothing deleted. Re-run with  -- --yes  to delete.');
      await client.query('ROLLBACK');
      return;
    }

    // Order matters: bookings reference practices and users; outbox rows cascade with bookings.
    await client.query(`DELETE FROM appointments WHERE doctor_id = ANY($1::uuid[]) OR clinic_id = ANY($2::uuid[])`, [doctorIds, clinicIds]);
    await client.query(`UPDATE appointments SET cancelled_by = NULL WHERE cancelled_by IN (SELECT id FROM users WHERE email LIKE $1)`, [DEMO_EMAIL_DOMAIN]);
    await client.query(`DELETE FROM doctors WHERE id = ANY($1::uuid[])`, [doctorIds]);   // practices, hours, closures cascade
    await client.query(`DELETE FROM clinics WHERE id = ANY($1::uuid[])`, [clinicIds]);
    await client.query(`DELETE FROM users WHERE email LIKE $1`, [DEMO_EMAIL_DOMAIN]);    // sessions, codes, clinic links cascade
    await client.query(`INSERT INTO audit_log (action, entity_type, meta) VALUES ('demo.removed', 'system', $1)`,
      [{ doctors: doctors.length, clinics: clinics.length, users: users.length, appointments: appts }]);
    await client.query('COMMIT');
    console.log('\nDemo data removed.');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
