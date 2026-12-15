import type { Response } from 'express';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { pool, withTransaction } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { unauthorized, HttpError } from '../errors.js';

export type Role = 'patient' | 'doctor' | 'clinic_admin' | 'super_admin';
export interface AuthUser { id: string; role: Role }

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_DAYS = 30;
const ISSUER = 'docbook-api';
const AUDIENCE = 'docbook-web';
export const REFRESH_COOKIE = 'db_rt';
const REFRESH_COOKIE_PATH = '/auth';

/**
 * Short-lived access token (15 min) kept in browser memory only — never
 * localStorage, where any XSS could steal it. The long-lived refresh token
 * lives in an httpOnly cookie JavaScript cannot read.
 */
export function signAccessToken(user: AuthUser): { token: string; expiresIn: number } {
  const token = jwt.sign({ role: user.role }, config.JWT_SECRET, {
    algorithm: 'HS256', subject: user.id, issuer: ISSUER, audience: AUDIENCE, expiresIn: ACCESS_TTL_SECONDS,
  });
  return { token, expiresIn: ACCESS_TTL_SECONDS };
}

export function verifyAccessToken(token: string): AuthUser {
  try {
    // algorithms pinned: blocks the classic "alg: none" / algorithm-confusion attacks.
    const p = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE }) as jwt.JwtPayload;
    if (typeof p.sub !== 'string' || typeof p.role !== 'string') throw new Error('bad claims');
    return { id: p.sub, role: p.role as Role };
  } catch {
    throw unauthorized('Session expired. Please sign in again.');
  }
}

export async function issueRefreshToken(
  userId: string, meta: { ip?: string; userAgent?: string }, familyId: string = randomUUID(),
): Promise<string> {
  const token = randomToken(32);
  await pool.query(
    `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, now() + make_interval(days => $4), $5, $6)`,
    [userId, familyId, sha256(token), REFRESH_TTL_DAYS, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null],
  );
  return token;
}

/**
 * Rotate a refresh token. Every use returns a new token and retires the old one.
 * If a retired token is presented again, someone copied it — the whole login
 * family is revoked (refresh-token reuse detection).
 */
export async function rotateRefreshToken(
  presented: string, meta: { ip?: string; userAgent?: string },
): Promise<{ user: AuthUser; refreshToken: string }> {
  const hash = sha256(presented);
  type Outcome = { ok: true; user: AuthUser; refreshToken: string } | { ok: false; error: HttpError };
  // Failures are RETURNED, not thrown, so the family revocation below commits.
  // (Throwing inside the transaction would roll back the very revocation that
  // protects the user from a stolen token.)
  const outcome = await withTransaction<Outcome>(async (c) => {
    const { rows } = await c.query(
      `SELECT rt.id, rt.user_id, rt.family_id, rt.revoked_at, rt.replaced_by, rt.expires_at < now() AS expired,
              rt.revoked_at > now() - interval '30 seconds' AS recently_revoked,
              u.role, u.is_active
       FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1 FOR UPDATE OF rt`,
      [hash],
    );
    const row = rows[0];
    if (!row) return { ok: false, error: unauthorized() };
    if (row.revoked_at) {
      // Two browser tabs refreshing at the same instant is benign: tell the
      // client to retry (its cookie jar already holds the newer token).
      if (row.replaced_by && row.recently_revoked) {
        return { ok: false, error: new HttpError(409, 'REFRESH_RACE', 'Retry refresh') };
      }
      await c.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL`, [row.family_id]);
      await c.query(
        `INSERT INTO audit_log (actor_user_id, action, entity_type, entity_id, ip)
         VALUES ($1::uuid, 'auth.refresh_reuse_detected', 'user', $1::text, $2)`,
        [row.user_id, meta.ip ?? null],
      );
      return { ok: false, error: unauthorized('Session revoked for security. Please sign in again.') };
    }
    if (row.expired || !row.is_active) return { ok: false, error: unauthorized() };

    const token = randomToken(32);
    const ins = await c.query(
      `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, now() + make_interval(days => $4), $5, $6) RETURNING id`,
      [row.user_id, row.family_id, sha256(token), REFRESH_TTL_DAYS, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null],
    );
    await c.query(`UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1`, [row.id, ins.rows[0].id]);
    return { ok: true, user: { id: row.user_id, role: row.role }, refreshToken: token };
  });
  if (!outcome.ok) throw outcome.error;
  return { user: outcome.user, refreshToken: outcome.refreshToken };
}

export async function revokeRefreshFamily(presented: string): Promise<void> {
  await pool.query(
    `UPDATE refresh_tokens SET revoked_at = now()
     WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1) AND revoked_at IS NULL`,
    [sha256(presented)],
  );
}

export function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production' || config.REFRESH_COOKIE_SAMESITE === 'none',
    sameSite: config.REFRESH_COOKIE_SAMESITE,
    domain: config.REFRESH_COOKIE_DOMAIN,
    path: REFRESH_COOKIE_PATH,
    maxAge: REFRESH_TTL_DAYS * 24 * 3600 * 1000,
  });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production' || config.REFRESH_COOKIE_SAMESITE === 'none',
    sameSite: config.REFRESH_COOKIE_SAMESITE,
    domain: config.REFRESH_COOKIE_DOMAIN,
    path: REFRESH_COOKIE_PATH,
  });
}
