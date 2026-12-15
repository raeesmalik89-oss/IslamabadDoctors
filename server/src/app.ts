import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { randomUUID } from 'node:crypto';
import { authRouter } from './auth/routes.js';
import { config } from './config.js';
import { pool } from './db.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { logger } from './logger.js';
import { appointmentsRouter } from './routes/appointments.js';
import { manageRouter } from './routes/manage.js';
import { publicRouter } from './routes/public.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS); // correct client IPs for rate limiting & audit behind a proxy

  app.use(pinoHttp({
    logger,
    genReqId: (req, res) => {
      const id = (req.headers['x-request-id'] as string) || randomUUID();
      res.setHeader('x-request-id', id);
      return id;
    },
    // Don't log full URLs with query strings: search terms can be medical ("hiv test", "pregnancy").
    serializers: { req: (req) => ({ id: req.id, method: req.method, path: String(req.url).split('?')[0] }) },
  }));

  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, // JSON API: nothing to render
    crossOriginResourcePolicy: { policy: 'same-site' },
    strictTransportSecurity: { maxAge: 63072000, includeSubDomains: true, preload: true },
  }));

  app.use(cors({
    origin: (origin, cb) => cb(null, !origin || config.CORS_ORIGINS.includes(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-DocBook-CSRF', 'X-Request-Id'],
    maxAge: 600,
  }));

  app.use(express.json({ limit: '32kb' }));  // nothing legitimate is bigger; blocks memory-exhaustion payloads
  app.use(cookieParser());
  app.use(rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));

  app.get('/healthz', (_req, res) => { res.json({ ok: true }); });
  app.get('/readyz', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ ok: true }); }
    catch { res.status(503).json({ ok: false }); }
  });

  app.use('/auth', authRouter);
  app.use('/v1', publicRouter);
  app.use('/v1/appointments', appointmentsRouter);
  app.use('/v1/manage', manageRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
