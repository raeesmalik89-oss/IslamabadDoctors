import pino from 'pino';
import { config } from './config.js';

/**
 * Structured JSON logs. Anything that could identify a patient or carry
 * credentials is redacted at the logger, so a careless log line in a route
 * can't leak it.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (config.NODE_ENV === 'production' ? 'info' : config.NODE_ENV === 'test' ? 'silent' : 'debug'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.phone', '*.phoneE164', '*.phone_e164',
      '*.code', '*.password', '*.reason', '*.token', '*.refreshToken', '*.accessToken',
    ],
    censor: '[redacted]',
  },
});
