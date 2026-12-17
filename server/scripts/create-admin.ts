/**
 * Create (or reset the password of) a super_admin account.
 * Only needs DATABASE_URL. Values come from environment variables so the
 * password never appears on screen or in shell history if set with `read -s`.
 *
 *   ADMIN_NAME="Muhammad Raees" ADMIN_EMAIL=you@example.com ADMIN_PHONE=03xx... \
 *   ADMIN_PASSWORD="$PW" DATABASE_URL=... npm run create-admin
 */
import pg from 'pg';
import { hashPassword, passwordPolicy } from '../src/auth/password.js';
import { parsePkMobile } from '../src/lib/phone.js';

function need(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) { console.error(`${name} is required`); process.exit(1); }
  return v;
}

async function main() {
  const name = need('ADMIN_NAME');
  const email = need('ADMIN_EMAIL').toLowerCase();
  const phone = parsePkMobile(need('ADMIN_PHONE'));
  const password = need('ADMIN_PASSWORD');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { console.error('ADMIN_EMAIL is not a valid email'); process.exit(1); }
  if (!phone) { console.error('ADMIN_PHONE must be a Pakistani mobile number (03xx…); the login code is sent there'); process.exit(1); }
  const weak = passwordPolicy(password);
  if (weak) { console.error(weak); process.exit(1); }

  const client = new pg.Client({
    connectionString: need('DATABASE_URL'),
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
  });
  await client.connect();
  try {
    const hash = await hashPassword(password);
    const existing = await client.query(`SELECT id, role FROM users WHERE email = $1`, [email]);
    if (existing.rows[0]) {
      if (existing.rows[0].role !== 'super_admin') { console.error('That email belongs to a non-admin account; use another email.'); process.exit(1); }
      await client.query(`UPDATE users SET password_hash = $2, phone_e164 = $3, full_name = $4, is_active = true WHERE id = $1`,
        [existing.rows[0].id, hash, phone.e164, name]);
      await client.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [existing.rows[0].id]);
      console.log(`Updated super_admin ${email} (password reset, other sessions signed out).`);
    } else {
      const r = await client.query(
        `INSERT INTO users (role, full_name, email, phone_e164, password_hash) VALUES ('super_admin', $1, $2, $3, $4) RETURNING id`,
        [name, email, phone.e164, hash]);
      await client.query(`INSERT INTO audit_log (actor_role, action, entity_type, entity_id) VALUES ('super_admin', 'user.create_admin_cli', 'user', $1)`, [r.rows[0].id]);
      console.log(`Created super_admin ${email}. Sign in at /admin.html (login code goes to ${phone.display}).`);
    }
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === '23505') { console.error('That phone number is already used by another account.'); process.exit(1); }
    throw err;
  } finally {
    await client.end();
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
