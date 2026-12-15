import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, withTransaction } from '../db.js';
import { HttpError, badRequest, forbidden, unauthorized } from '../errors.js';
import { audit } from '../lib/audit.js';
import { hmac, otpCode, safeEqual } from '../lib/crypto.js';
import { maskPhone, parsePkMobile } from '../lib/phone.js';
import { sms } from '../sms/provider.js';
import { burnPasswordCheck, verifyPassword } from './password.js';
import { requireAuth } from './middleware.js';
import {
  REFRESH_COOKIE, clearRefreshCookie, issueRefreshToken, revokeRefreshFamily,
  rotateRefreshToken, setRefreshCookie, signAccessToken, type AuthUser,
} from './tokens.js';

export const authRouter = Router();

const OTP_TTL_SECONDS = 300;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_PER_HOUR = 5;
const OTP_MAX_ATTEMPTS = 5;

// Per-IP limits. Per-phone limits are enforced in the database below, so
// rotating IPs (mobile networks in Pakistan use heavy CGNAT) can't be used
// to SMS-bomb one number, and one shared IP doesn't lock out a whole office.
const otpIpLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });
const loginIpLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false });

const webOtpDomain = (() => {
  try { return new URL(config.CORS_ORIGINS[0] ?? '').host; } catch { return ''; }
})();

const clientMeta = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') });

const codeHash = (challengeId: string, code: string) => hmac(config.OTP_PEPPER, `${challengeId}:${code}`);

async function createOtpChallenge(
  phoneE164: string, purpose: 'patient_login' | 'staff_mfa', userId: string | null, ip: string | undefined,
) {
  const id = randomUUID();
  const code = otpCode();
  await withTransaction(async (c) => {
    // Serialise per phone number so two simultaneous requests can't both slip past the cooldown.
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('otp:' || $1))`, [phoneE164]);
    const { rows: recent } = await c.query(
      `SELECT count(*) AS n, coalesce(max(created_at) > now() - make_interval(secs => $2), false) AS too_soon
       FROM otp_challenges WHERE phone_e164 = $1 AND created_at > now() - interval '1 hour'`,
      [phoneE164, OTP_RESEND_SECONDS],
    );
    if (recent[0].too_soon) throw new HttpError(429, 'OTP_COOLDOWN', `Please wait ${OTP_RESEND_SECONDS} seconds before requesting another code`);
    if (recent[0].n >= OTP_MAX_PER_HOUR) throw new HttpError(429, 'OTP_LIMIT', 'Too many codes requested. Try again in an hour.');
    await c.query(
      `INSERT INTO otp_challenges (id, purpose, phone_e164, user_id, code_hash, expires_at, ip)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7)`,
      [id, purpose, phoneE164, userId, codeHash(id, code), OTP_TTL_SECONDS, ip ?? null],
    );
  });

  // Last line in WebOTP format lets Chrome on Android offer one-tap autofill.
  const text = `DocBook Islamabad code: ${code}\nValid 5 minutes. Never share this code with anyone.` +
    (webOtpDomain ? `\n\n@${webOtpDomain} #${code}` : '');
  try {
    await sms.send(phoneE164, text);
  } catch {
    await pool.query(`DELETE FROM otp_challenges WHERE id = $1`, [id]);
    throw new HttpError(503, 'SMS_UNAVAILABLE', 'Could not send SMS right now. Please try again in a minute.', undefined);
  }
  return { challengeId: id, expiresInSeconds: OTP_TTL_SECONDS, resendAfterSeconds: OTP_RESEND_SECONDS };
}

async function loginResponse(req: Request, res: import('express').Response, user: AuthUser) {
  const refresh = await issueRefreshToken(user.id, clientMeta(req));
  setRefreshCookie(res, refresh);
  const access = signAccessToken(user);
  const { rows } = await pool.query(`SELECT full_name, phone_e164 FROM users WHERE id = $1`, [user.id]);
  return {
    accessToken: access.token,
    expiresIn: access.expiresIn,
    user: { id: user.id, role: user.role, fullName: rows[0].full_name, phone: rows[0].phone_e164 },
  };
}

// ── Patient: request OTP ─────────────────────────────────────────────────
authRouter.post('/otp/request', otpIpLimiter, async (req, res) => {
  const { phone } = z.object({ phone: z.string().max(40) }).parse(req.body);
  const parsed = parsePkMobile(phone);
  if (!parsed) throw badRequest('INVALID_PHONE', 'Enter a Pakistani mobile number, e.g. 0300 1234567');
  res.json(await createOtpChallenge(parsed.e164, 'patient_login', null, req.ip));
});

// ── Verify OTP (patients, and second factor for staff) ───────────────────
const verifySchema = z.object({
  challengeId: z.uuid(),
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
  fullName: z.string().trim().min(2).max(100).optional(),
});

authRouter.post('/otp/verify', otpIpLimiter, async (req, res) => {
  const body = verifySchema.parse(req.body);

  type Outcome =
    | { kind: 'ok'; user: AuthUser; isNew: boolean }
    | { kind: 'wrong' } | { kind: 'invalid' } | { kind: 'locked' } | { kind: 'needs_name' } | { kind: 'staff_phone' };

  const outcome = await withTransaction<Outcome>(async (c) => {
    const { rows } = await c.query(
      `SELECT id, purpose, phone_e164, user_id, code_hash, attempts, consumed_at, expires_at < now() AS expired
       FROM otp_challenges WHERE id = $1 FOR UPDATE`,
      [body.challengeId],
    );
    const ch = rows[0];
    if (!ch || ch.consumed_at || ch.expired) return { kind: 'invalid' };
    if (ch.attempts >= OTP_MAX_ATTEMPTS) return { kind: 'locked' };
    await c.query(`UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1`, [ch.id]);
    if (!safeEqual(ch.code_hash, codeHash(ch.id, body.code))) return { kind: 'wrong' };

    if (ch.purpose === 'staff_mfa') {
      const u = await c.query(`SELECT id, role, is_active FROM users WHERE id = $1`, [ch.user_id]);
      if (!u.rows[0]?.is_active) return { kind: 'invalid' };
      await c.query(`UPDATE otp_challenges SET consumed_at = now() WHERE id = $1`, [ch.id]);
      return { kind: 'ok', user: { id: u.rows[0].id, role: u.rows[0].role }, isNew: false };
    }

    const existing = await c.query(`SELECT id, role, is_active FROM users WHERE phone_e164 = $1`, [ch.phone_e164]);
    let user = existing.rows[0];
    if (user && user.role !== 'patient') return { kind: 'staff_phone' };
    if (user && !user.is_active) return { kind: 'invalid' };
    let isNew = false;
    if (!user) {
      if (!body.fullName) return { kind: 'needs_name' };  // code stays valid; client asks for name and resubmits
      const ins = await c.query(
        `INSERT INTO users (role, full_name, phone_e164) VALUES ('patient', $1, $2) RETURNING id, role`,
        [body.fullName, ch.phone_e164],
      );
      user = ins.rows[0];
      isNew = true;
    }
    await c.query(`UPDATE otp_challenges SET consumed_at = now() WHERE id = $1`, [ch.id]);
    return { kind: 'ok', user: { id: user.id, role: user.role }, isNew };
  });

  switch (outcome.kind) {
    case 'invalid': throw badRequest('OTP_INVALID', 'This code has expired. Request a new one.');
    case 'locked': throw new HttpError(429, 'OTP_LOCKED', 'Too many wrong attempts. Request a new code.');
    case 'wrong': throw badRequest('OTP_WRONG', 'Incorrect code. Please check the SMS and try again.');
    case 'needs_name': throw new HttpError(422, 'NAME_REQUIRED', 'Welcome! Please tell us your name to finish creating your account.');
    case 'staff_phone': throw forbidden('This number belongs to a clinic staff account. Please use the staff login.');
    case 'ok': {
      req.user = outcome.user;
      await audit(req, outcome.isNew ? 'auth.signup' : 'auth.login', 'user', outcome.user.id);
      res.json(await loginResponse(req, res, outcome.user));
    }
  }
});

// ── Staff (doctor / clinic admin / super admin): password, then SMS second factor ──
authRouter.post('/staff/login', loginIpLimiter, async (req, res) => {
  const { email, password } = z.object({ email: z.email().max(200), password: z.string().min(1).max(128) }).parse(req.body);
  const { rows } = await pool.query(
    `SELECT id, role, password_hash, phone_e164, is_active FROM users WHERE email = $1 AND role <> 'patient'`,
    [email],
  );
  const u = rows[0];
  if (!u) {
    await burnPasswordCheck(password);  // equalise timing so emails can't be enumerated
    throw unauthorized('Incorrect email or password');
  }
  if (!(await verifyPassword(password, u.password_hash)) || !u.is_active) {
    await audit(req, 'auth.staff_login_failed', 'user', u.id);
    throw unauthorized('Incorrect email or password');
  }
  const challenge = await createOtpChallenge(u.phone_e164, 'staff_mfa', u.id, req.ip);
  res.json({ ...challenge, mfa: true, phoneHint: maskPhone(u.phone_e164) });
});

// ── Refresh & logout ─────────────────────────────────────────────────────
// A custom header can't be sent cross-origin without a CORS preflight, which our
// allowlist rejects — this blocks CSRF even if the cookie must be SameSite=None.
const requireCsrfHeader = (req: Request) => {
  if (req.get('x-docbook-csrf') !== '1') throw forbidden('Missing CSRF header');
};

authRouter.post('/refresh', async (req, res) => {
  requireCsrfHeader(req);
  const presented = req.cookies?.[REFRESH_COOKIE];
  if (typeof presented !== 'string' || presented.length < 20) throw unauthorized();
  try {
    const { user, refreshToken } = await rotateRefreshToken(presented, clientMeta(req));
    setRefreshCookie(res, refreshToken);
    const access = signAccessToken(user);
    const { rows } = await pool.query(`SELECT full_name, phone_e164 FROM users WHERE id = $1`, [user.id]);
    res.json({
      accessToken: access.token, expiresIn: access.expiresIn,
      user: { id: user.id, role: user.role, fullName: rows[0].full_name, phone: rows[0].phone_e164 },
    });
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) clearRefreshCookie(res);
    throw err;
  }
});

authRouter.post('/logout', async (req, res) => {
  requireCsrfHeader(req);
  const presented = req.cookies?.[REFRESH_COOKIE];
  if (typeof presented === 'string') await revokeRefreshFamily(presented);
  clearRefreshCookie(res);
  res.status(204).end();
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const { rows } = await pool.query(`SELECT id, role, full_name, phone_e164, email FROM users WHERE id = $1`, [req.user!.id]);
  const u = rows[0];
  res.json({ id: u.id, role: u.role, fullName: u.full_name, phone: u.phone_e164, email: u.email });
});
