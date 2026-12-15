import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { badRequest } from '../errors.js';
import { noStore } from '../lib/cache.js';
import {
  bookAppointment, listPatientAppointments, listStaffAppointments, readOwnReason, transitionAppointment,
} from '../services/appointments.js';

export const appointmentsRouter = Router();
appointmentsRouter.use(requireAuth);
appointmentsRouter.use((_req, res, next) => { noStore(res); next(); }); // personal data: never cached anywhere

// Keyed per user (not IP) so a whole hospital Wi-Fi isn't throttled together.
const bookingLimiter = rateLimit({
  windowMs: 60 * 60_000, limit: 15, standardHeaders: 'draft-8', legacyHeaders: false,
  keyGenerator: (req) => `u:${req.user?.id}`,
});

const bookSchema = z.object({
  practiceId: z.uuid(),
  start: z.iso.datetime({ offset: true }),
  // Plain text only. Stored encrypted; rendered with textContent on every client.
  reason: z.string().trim().max(500).optional(),
});

appointmentsRouter.post('/', requireRole('patient'), bookingLimiter, async (req, res) => {
  const idempotencyKey = req.get('idempotency-key');
  if (!idempotencyKey || !z.uuid().safeParse(idempotencyKey).success) {
    throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (UUID) is required');
  }
  const body = bookSchema.parse(req.body);
  const result = await bookAppointment(req, { patient: req.user!, ...body, idempotencyKey });
  res.status(result.replayed ? 200 : 201).json(result);
});

appointmentsRouter.get('/mine', requireRole('patient'), async (req, res) => {
  const { scope } = z.object({ scope: z.enum(['upcoming', 'past']).default('upcoming') }).parse(req.query);
  res.json({ appointments: await listPatientAppointments(req.user!.id, scope) });
});

appointmentsRouter.get('/mine/:id/reason', requireRole('patient'), async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  res.json({ reason: await readOwnReason(req.user!.id, id) });
});

appointmentsRouter.get('/staff', requireRole('doctor', 'clinic_admin', 'super_admin'), async (req, res) => {
  const q = z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    clinicId: z.uuid().optional(),
  }).parse(req.query);
  res.json({ appointments: await listStaffAppointments(req, q.date, q.clinicId) });
});

appointmentsRouter.patch('/:id/status', async (req, res) => {
  const { id } = z.object({ id: z.uuid() }).parse(req.params);
  const body = z.object({
    status: z.enum(['confirmed', 'checked_in', 'completed', 'cancelled', 'no_show']),
    cancelReason: z.string().trim().max(200).optional(),
  }).parse(req.body);
  res.json({ appointment: await transitionAppointment(req, id, body.status, body.cancelReason) });
});
