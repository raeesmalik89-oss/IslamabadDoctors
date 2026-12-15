import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { LRUCache } from 'lru-cache';
import { pool } from '../db.js';
import { forbidden, unauthorized } from '../errors.js';
import { verifyAccessToken, type AuthUser, type Role } from './tokens.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { user?: AuthUser }
  }
}

// A deactivated user or demoted role takes effect within 30 s, even if their
// 15-minute JWT says otherwise. The JWT alone is never the source of truth for role.
const userCache = new LRUCache<string, { role: Role; isActive: boolean }>({ max: 10_000, ttl: 30_000 });

export function invalidateUserCache(userId: string): void { userCache.delete(userId); }

async function loadUser(id: string) {
  const hit = userCache.get(id);
  if (hit) return hit;
  const { rows } = await pool.query(`SELECT role, is_active FROM users WHERE id = $1`, [id]);
  if (!rows[0]) return null;
  const val = { role: rows[0].role as Role, isActive: rows[0].is_active as boolean };
  userCache.set(id, val);
  return val;
}

export const requireAuth: RequestHandler = async (req: Request, _res: Response, next: NextFunction) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(unauthorized());
  const claims = verifyAccessToken(header.slice(7));
  const user = await loadUser(claims.id);
  if (!user || !user.isActive) return next(unauthorized('Account is not active'));
  req.user = { id: claims.id, role: user.role };
  next();
};

export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (!roles.includes(req.user.role)) return next(forbidden());
  next();
};

/** Clinics a clinic_admin may manage. Empty for every other role. */
export async function adminClinicIds(userId: string): Promise<string[]> {
  const { rows } = await pool.query(`SELECT clinic_id FROM clinic_admins WHERE user_id = $1`, [userId]);
  return rows.map((r) => r.clinic_id as string);
}

/** The doctor profile linked to a doctor-role user. */
export async function doctorIdForUser(userId: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT id FROM doctors WHERE user_id = $1`, [userId]);
  return (rows[0]?.id as string | undefined) ?? null;
}
