import { randomBytes } from 'node:crypto';

// Tests run against a REAL PostgreSQL (the race-condition test is meaningless on a mock).
// Point TEST_DATABASE_URL at a throwaway database — it is wiped on every run.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://postgres@localhost:5432/docbook_test';
process.env.JWT_SECRET ??= randomBytes(48).toString('base64');
process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.OTP_PEPPER ??= randomBytes(24).toString('base64');
process.env.SMS_PROVIDER = 'console';
process.env.RUN_OUTBOX_WORKER = 'false';
process.env.CORS_ORIGINS = 'http://localhost:8000';
process.env.DATABASE_POOL_MAX = '30';
