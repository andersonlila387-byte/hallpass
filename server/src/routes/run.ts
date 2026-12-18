import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, requireUser, type Ctx } from '../app.js';
import { endMs, newPin, stateOf, type SessionRow } from '../entry.js';
import { HttpError, parse } from '../errors.js';
import { attemptFileKeys, dropObjects } from '../files.js';

const idParam = z.object({ id: z.string().uuid() });
const reqParam = z.object({ id: z.string().uuid(), attemptId: z.string().uuid() });
const startBody = z.object({
  countdownSeconds: z.number().int().min(0).max(3600).default(30),
  venue: z.object({ name: z.string().trim().max(150).default(''), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
});

const pauseBody = z.object({ reason: z.string().trim().max(100).default('') });
const extendBody = z.object({ minutes: z.number().int().min(1).max(180) });

const shape = (s: SessionRow) => ({
  serverTime: Date.now(), endsAtBase: new Date(s.ends_at.getTime() + Number(s.paused_ms) + Number(s.extra_ms)),
  pauseReason: s.paused_at ? s.pause_reason : '', pausedAt: s.paused_at, extraMinutes: Math.round(Number(s.extra_ms) / 60000), pausedMinutes: Math.round(Number(s.paused_ms) / 60000),
  state: stateOf(s), opensAt: s.opens_at, endsAt: new Date(endMs(s)), pin: s.pin, paused: !!s.paused_at, ended: s.ended, cancelled: s.cancelled, venue: s.venue,
});

export async function runRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  async function mine(userId: string, examId: string) {
    const e = (await db.query<{ id: string; status: string; settings: Record<string, any> }>('SELECT id, status, settings FROM exams WHERE id = $1 AND owner_id = $2', [examId, userId]))[0];
    if (!e) throw new HttpError(404, 'not_found', 'No such exam.');
    return e;
  }

  // Minimal start and end, enough to run entry. Step 5 adds pause, resume, cancel and extra time.
  app.post('/v1/exams/:id/session/start', guard, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const b = parse(startBody, req.body);
    const e = await mine(req.user!.id, id);
    if (e.status !== 'published') throw new HttpError(409, 'not_published', 'Publish the exam before you start it.');
    if (req.user!.status !== 'active') throw new HttpError(403, 'verify_email', 'Confirm your email before you start an exam.');
    const venueMode = e.settings.mode !== 'remote';
    const verify = 'verifyLocation' in e.settings ? !!e.settings.verifyLocation : true;
    if (venueMode && verify && !b.venue) throw new HttpError(400, 'need_venue', 'Pin the venue before you start.');
    const opens = new Date(Date.now() + b.countdownSeconds * 1000);
    const minutes = Math.max(1, Number(e.settings.minutes) || 0);
    const venue = venueMode && b.venue ? { ...b.venue, radius: Number(e.settings.radius) || 150 } : null;
    const rows = await db.query<SessionRow>(
      `INSERT INTO exam_sessions (exam_id, opens_at, ends_at, pin, venue) VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (exam_id) DO NOTHING RETURNING *`,
      [id, opens, new Date(opens.getTime() + minutes * 60_000), newPin(), venue ? JSON.stringify(venue) : null]);
    if (!rows[0]) throw new HttpError(409, 'already_started', 'This exam has already been started.');
    await audit(db, req.user!.id, 'session.start', { exam: id });
    return reply.status(201).send({ session: shape(rows[0]) });
  });

  app.get('/v1/exams/:id/session', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    await mine(req.user!.id, id);
    const s = (await db.query<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1', [id]))[0];
    const pauses = await db.query<{ started_at: Date; ms: string; reason: string }>('SELECT started_at, ms, reason FROM session_pauses WHERE exam_id = $1 ORDER BY started_at', [id]);
    return { session: s ? shape(s) : null, pauses: pauses.map((p) => ({ at: p.started_at, ms: Number(p.ms), reason: p.reason })) };
  });

  app.post('/v1/exams/:id/session/end', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    await mine(req.user!.id, id);
    const r = await db.query<SessionRow>('UPDATE exam_sessions SET ended = true, ended_at = COALESCE(ended_at, now()) WHERE exam_id = $1 RETURNING *', [id]);
    if (!r[0]) throw new HttpError(404, 'not_started', 'This exam has not been started.');
    await audit(db, req.user!.id, 'session.end', { exam: id });
    return { session: shape(r[0]) };
  });

  const live = async (id: string) => {
    const s = (await db.query<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1', [id]))[0];
    if (!s) throw new HttpError(404, 'not_started', 'This exam has not been started.');
    return s;
  };

  // The clock stops for everyone. When you resume, the lost time is given back.
  app.post('/v1/exams/:id/session/pause', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(pauseBody, req.body);
    await mine(req.user!.id, id);
    const state = stateOf(await live(id));
    if (state === 'paused') throw new HttpError(409, 'already_paused', 'The exam is already paused.');
    if (state !== 'open') throw new HttpError(409, 'not_running', state === 'countdown' ? 'The paper has not opened yet.' : 'This exam is not running.');
    const r = await db.query<SessionRow>('UPDATE exam_sessions SET paused_at = now(), pause_reason = $2 WHERE exam_id = $1 AND paused_at IS NULL RETURNING *', [id, b.reason]);
    await audit(db, req.user!.id, 'session.pause', { exam: id, reason: b.reason });
    return { session: shape(r[0]) };
  });

  app.post('/v1/exams/:id/session/resume', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    await mine(req.user!.id, id);
    const r = await db.tx(async (q) => {
      const s = (await q<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1 FOR UPDATE', [id]))[0];
      if (!s) throw new HttpError(404, 'not_started', 'This exam has not been started.');
      if (!s.paused_at) throw new HttpError(409, 'not_paused', 'The exam is not paused.');
      const lost = Math.max(0, Date.now() - s.paused_at.getTime());
      await q('INSERT INTO session_pauses (exam_id, started_at, ms, reason) VALUES ($1, $2, $3, $4)', [id, s.paused_at, lost, s.pause_reason]);
      return (await q<SessionRow>('UPDATE exam_sessions SET paused_ms = paused_ms + $2, paused_at = NULL, pause_reason = \'\' WHERE exam_id = $1 RETURNING *', [id, lost]))[0];
    });
    await audit(db, req.user!.id, 'session.resume', { exam: id });
    return { session: shape(r) };
  });

  // Stops the exam for good and tells every student not to write. Use it when the paper itself is wrong.
  app.post('/v1/exams/:id/session/cancel', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    await mine(req.user!.id, id);
    await live(id);
    const r = await db.query<SessionRow>('UPDATE exam_sessions SET cancelled = true WHERE exam_id = $1 RETURNING *', [id]);
    await audit(db, req.user!.id, 'session.cancel', { exam: id });
    return { session: shape(r[0]) };
  });

  // Adds minutes for everyone (a late start, a long outage the pause did not cover).
  app.post('/v1/exams/:id/session/extend', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(extendBody, req.body);
    await mine(req.user!.id, id);
    const state = stateOf(await live(id));
    if (state === 'ended' || state === 'cancelled') throw new HttpError(409, 'not_running', 'This exam has already finished.');
    const r = await db.query<SessionRow>('UPDATE exam_sessions SET extra_ms = extra_ms + $2 WHERE exam_id = $1 RETURNING *', [id, b.minutes * 60_000]);
    await audit(db, req.user!.id, 'session.extend', { exam: id, minutes: b.minutes });
    return { session: shape(r[0]) };
  });

  // Clears the run and everyone who joined, so the exam can be started again (a rehearsal, or a restart after a fault).
  app.post('/v1/exams/:id/session/reset', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    await mine(req.user!.id, id);
    const keys = await attemptFileKeys(db, 'exam', id);
    await db.tx(async (q) => { await q('DELETE FROM attempts WHERE exam_id = $1', [id]); await q('DELETE FROM exam_sessions WHERE exam_id = $1', [id]); });
    await dropObjects(ctx.storage, keys);
    await audit(db, req.user!.id, 'session.reset', { exam: id });
    return { ok: true };
  });

  // Students who are not on the class list, or whose name does not match, wait here for the lecturer.
  app.get('/v1/exams/:id/requests', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    await mine(req.user!.id, id);
    const rows = await db.query<any>(
      `SELECT id, name, matric, reg, student_key, department, level, carryover, reason, status, created_at FROM attempts
       WHERE exam_id = $1 AND (status = 'pending' OR (status <> 'in' AND reason <> '') OR (status = 'in' AND reason <> '')) ORDER BY created_at`, [id]);
    const inside = await db.query<any>('SELECT name, matric, reg, student_key, department, level, carryover, flags, entered_at FROM attempts WHERE exam_id = $1 AND entered_at IS NOT NULL ORDER BY entered_at', [id]);
    return { inside: inside.map((r) => ({ name: r.name, studentId: r.student_key, matric: r.matric, reg: r.reg, department: r.department, level: r.level, carryover: r.carryover, flags: r.flags, at: r.entered_at })), items: rows.map((r) => ({ id: r.id, name: r.name, studentId: r.student_key, matric: r.matric, reg: r.reg, department: r.department, level: r.level, carryover: r.carryover, reason: r.reason, status: r.status, at: r.created_at })) };
  });

  const decide = (to: 'in' | 'rejected') => async (req: any) => {
    const { id, attemptId } = parse(reqParam, req.params);
    await mine(req.user.id, id);
    const r = await db.query<any>(
      `UPDATE attempts SET status = $3, flags = CASE WHEN $3 = 'in' THEN (flags || '["approved by lecturer"]'::jsonb) ELSE flags END
       WHERE id = $1 AND exam_id = $2 AND reason <> '' RETURNING id, name, student_key, status`, [attemptId, id, to]);
    if (!r[0]) throw new HttpError(404, 'not_found', 'No such request.');
    await audit(db, req.user.id, to === 'in' ? 'request.approve' : 'request.reject', { exam: id, student: r[0].student_key });
    return { request: { id: r[0].id, name: r[0].name, studentId: r[0].student_key, status: r[0].status } };
  };
  app.post('/v1/exams/:id/requests/:attemptId/approve', guard, decide('in'));
  app.post('/v1/exams/:id/requests/:attemptId/reject', guard, decide('rejected'));
}
