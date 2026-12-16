import type { Response } from 'express';
import { LRUCache } from 'lru-cache';

/**
 * Two-layer caching for PUBLIC, NON-PERSONAL data only (doctor directory,
 * sectors, hospitals). Appointment and availability data is never cached.
 *
 *  1. In-process LRU — absorbs bursts (e.g. a Facebook post sending 5k people
 *     to "gynecologist in F-8" in ten minutes) with zero DB load.
 *  2. HTTP Cache-Control — lets the CDN and the patient's browser/service
 *     worker reuse responses, which matters most on slow 3G/4G connections.
 *
 * With more than one API instance, swap the LRU for Redis; the interface is the same.
 */
const store = new LRUCache<string, object>({ max: 2_000, ttl: 30_000 });

export async function cached<T extends object>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key) as T | undefined;
  if (hit) return hit;
  const value = await load();
  store.set(key, value, { ttl: ttlMs });
  return value;
}

export function invalidatePublicCache(): void { store.clear(); }

export function publicCache(res: Response, maxAgeSeconds: number, swrSeconds = maxAgeSeconds * 5): void {
  res.set('Cache-Control', `public, max-age=${maxAgeSeconds}, stale-while-revalidate=${swrSeconds}`);
}

export function noStore(res: Response): void {
  res.set('Cache-Control', 'no-store');
}
