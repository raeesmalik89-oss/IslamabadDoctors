import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Ask the static host (Cloudflare Pages deploy hook) to rebuild the public SEO pages after the directory changes
 * (doctor verified or unlisted, fee/hours/clinic edited). Debounced: ten edits
 * in a row by a receptionist cause one rebuild, two minutes after the last one.
 * Does nothing when SITE_BUILD_HOOK_URL is not set.
 */
const DELAY_MS = 2 * 60_000;
let timer: NodeJS.Timeout | undefined;

export function scheduleSiteRebuild(reason: string): void {
  if (!config.SITE_BUILD_HOOK_URL) return;
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try {
      const res = await fetch(config.SITE_BUILD_HOOK_URL!, { method: 'POST', body: '{}', signal: AbortSignal.timeout(10_000) });
      logger.info({ status: res.status, reason }, 'site rebuild requested');
    } catch (err) {
      logger.warn({ err, reason }, 'site rebuild request failed; the daily rebuild will catch up');
    }
  }, DELAY_MS);
  timer.unref();
}
