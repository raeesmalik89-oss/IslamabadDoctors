import { z } from 'zod';

/**
 * Fail fast: the process refuses to boot with a missing or weak secret,
 * rather than discovering it when the first patient tries to log in.
 */
const base64Bytes = (min: number) =>
  z.string().refine((v) => Buffer.from(v, 'base64').length >= min, {
    message: `must be base64 encoding at least ${min} bytes (openssl rand -base64 ${Math.max(min, 32)})`,
  });

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8080),
  DATABASE_URL: z.string().url(),
  DATABASE_SSL: z.stringbool().default(false),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(100).default(10),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://127.0.0.1:5500')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  FIELD_ENCRYPTION_KEY: base64Bytes(32),
  OTP_PEPPER: z.string().min(16),

  REFRESH_COOKIE_SAMESITE: z.enum(['strict', 'lax', 'none']).default('strict'),
  REFRESH_COOKIE_DOMAIN: z.string().optional().transform((v) => (v ? v : undefined)),

  SMS_PROVIDER: z.enum(['console', 'twilio', 'http']).default('console'),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_MESSAGING_SERVICE_SID: z.string().optional(),
  SMS_HTTP_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  SMS_HTTP_TOKEN: z.string().optional(),
  SMS_SENDER_ID: z.string().max(11).default('DocBook'),

  RUN_OUTBOX_WORKER: z.stringbool().default(true),
  // Static-host deploy hook (Cloudflare Pages): rebuilds the SEO pages a few minutes after doctors/clinics/hours change. Optional.
  SITE_BUILD_HOOK_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
});

export type Config = z.infer<typeof schema>;

function load(): Config {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    // eslint-disable-next-line no-console
    console.error(`Invalid environment configuration:\n${issues}`);
    process.exit(1);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production') {
    if (cfg.SMS_PROVIDER === 'console') throw new Error('SMS_PROVIDER=console is not allowed in production');
    if (!cfg.DATABASE_SSL) throw new Error('DATABASE_SSL must be true in production');
  }
  if (cfg.SMS_PROVIDER === 'twilio' && !(cfg.TWILIO_ACCOUNT_SID && cfg.TWILIO_AUTH_TOKEN && cfg.TWILIO_MESSAGING_SERVICE_SID)) {
    throw new Error('SMS_PROVIDER=twilio requires TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_MESSAGING_SERVICE_SID');
  }
  if (cfg.SMS_PROVIDER === 'http' && !(cfg.SMS_HTTP_URL && cfg.SMS_HTTP_TOKEN)) {
    throw new Error('SMS_PROVIDER=http requires SMS_HTTP_URL and SMS_HTTP_TOKEN');
  }
  return cfg;
}

export const config = load();
export const CLINIC_TZ = 'Asia/Karachi';
