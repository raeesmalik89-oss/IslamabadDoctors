import type { Request } from 'express';
import type { Db } from '../db.js';
import { pool } from '../db.js';

/** Append an audit record. Pass the transaction client when inside a transaction. */
export async function audit(
  req: Request | null,
  action: string,
  entityType: string,
  entityId: string | null,
  meta: Record<string, unknown> = {},
  db: Db = pool,
): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, actor_role, action, entity_type, entity_id, ip, meta)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [req?.user?.id ?? null, req?.user?.role ?? null, action, entityType, entityId, req?.ip ?? null, meta],
  );
}
