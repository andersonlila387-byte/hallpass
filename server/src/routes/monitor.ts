import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser, type Ctx } from '../app.js';
import { endMs, stateOf, type SessionRow } from '../entry.js';
import { HttpError, parse } from '../errors.js';

/** A student writing during the exam who has not been heard from for this long has a network problem. */
export const SEEN_LIMIT_MS = 60_000;

/** Only what the monitor shows: it is read again and again with hundreds of students in it. */
const liveColumns = 'a.id, a.exam_id, a.name, a.student_key, a.matric, a.reg, a.department, a.level, a.carryover, a.status, a.flags, a.left_count, a.offline_count, a.submit_kind, a.submitted_at, a.entered_at, a.last_seen_at';

const examParam = z.object({ id: z.string().uuid() });
const attemptParam = z.object({ id: z.string().uuid(), attemptId: z.string().uuid() });
const ignored = new Set(['approved by lecturer']);

export interface LiveRow {
  id: string; name: string; studentId: string; matric: string; reg: string; department: string; level: string; carryover: boolean;
  status: 'Waiting' | 'Writing' | 'Submitted'; answered: number; total: number; warns: string[]; seen: number;
  network: boolean; screen: boolean; other: boolean; problem: boolean; retook: boolean; kind: 'manual' | 'auto' | null;
}

/** Turns an attempt into the row the monitor shows: status, warnings, and what kind of problem it is. */
export function liveRow(a: any, total: number, running: boolean, now: number): LiveRow {
  const stored: string[] = a.flags ?? [];
  const warns = [...new Set([
    ...stored,
    ...(a.left_count ? [`left screen ${a.left_count}×`] : []),
    ...(a.offline_count ? [`network dropped ${a.offline_count}×`] : []),
    ...(a.submit_kind === 'auto' ? ['submitted automatically'] : []),
  ])].filter((w) => !ignored.has(w));
  const status = a.submitted_at ? 'Submitted' : a.entered_at ? 'Writing' : 'Waiting';
  const seen = a.submitted_at ? new Date(a.submitted_at).getTime() : new Date(a.last_seen_at).getTime();
  const silent = status === 'Writing' && running && now - seen > SEEN_LIMIT_MS;
  const network = silent || warns.some((w) => w.startsWith('network dropped'));
  const screen = warns.some((w) => w.startsWith('left screen'));
  const other = warns.some((w) => !w.startsWith('network dropped') && !w.startsWith('left screen') && w !== 'submitted automatically');
  return {
    id: a.id, name: a.name, studentId: a.student_key, matric: a.matric, reg: a.reg, department: a.department, level: a.level, carryover: a.carryover,
    status, answered: Number(a.answered), total, warns, seen, network, screen, other, problem: network || screen || other, retook: Number(a.archived) > 0, kind: a.submit_kind,
  };
}

export async function monitorRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  async function mine(userId: string, examId: string) {
    const e = (await db.query<{ id: string; title: string; course_code: string; code: string }>('SELECT id, title, course_code, code FROM exams WHERE id = $1 AND owner_id = $2', [examId, userId]))[0];
    if (!e) throw new HttpError(404, 'not_found', 'No such exam.');
    return e;
  }

  const summary = (rows: LiveRow[], pending: number) => ({
    joined: rows.length, waiting: rows.filter((r) => r.status === 'Waiting').length, writing: rows.filter((r) => r.status === 'Writing').length,
    submitted: rows.filter((r) => r.status === 'Submitted').length, problems: rows.filter((r) => r.problem).length, network: rows.filter((r) => r.network).length, pending,
  });

  /** Everyone admitted to the exam, with their state. Read every few seconds by the monitor page. */
  app.get('/v1/exams/:id/live', { ...guard, ...ctx.limit(120, '1 minute') }, async (req) => {
    const { id } = parse(examParam, req.params);
    const e = await mine(req.user!.id, id);
    const now = Date.now();
    const s = (await db.query<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1', [id]))[0] ?? null;
    const total = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM questions WHERE exam_id = $1', [id]))[0].n);
    const rows = await db.query<any>(
      `SELECT ${liveColumns}, (SELECT count(*) FROM answers w WHERE w.attempt_id = a.id AND w.value <> '') AS answered,
              (SELECT count(*) FROM attempt_archive r WHERE r.attempt_id = a.id) AS archived
       FROM attempts a WHERE a.exam_id = $1 AND a.status = 'in' ORDER BY a.created_at`, [id]);
    const pending = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM attempts WHERE exam_id = $1 AND status = 'pending'`, [id]))[0].n);
    const state = stateOf(s, now);
    const live = rows.map((r) => liveRow(r, total, state === 'open', now));
    return {
      serverTime: now, exam: { id: e.id, title: e.title, courseCode: e.course_code, code: e.code },
      session: s ? { state, opensAt: s.opens_at, endsAt: new Date(endMs(s, now)), paused: !!s.paused_at, pauseReason: s.paused_at ? s.pause_reason : '', pin: s.pin } : { state, opensAt: null, endsAt: null, paused: false, pauseReason: '', pin: '' },
      summary: summary(live, pending), rows: live,
    };
  });

  /** One line per exam that has been started, for the monitor's overview. */
  app.get('/v1/live', { ...guard, ...ctx.limit(120, '1 minute') }, async (req) => {
    const now = Date.now();
    const sessions = await db.query<any>(
      `SELECT e.id, e.title, e.course_code, e.code, s.* FROM exams e JOIN exam_sessions s ON s.exam_id = e.id WHERE e.owner_id = $1 ORDER BY s.opens_at DESC LIMIT 100`, [req.user!.id]);
    if (!sessions.length) return { serverTime: now, items: [] };
    const ids = sessions.map((s: any) => s.id);
    const att = await db.query<any>(
      `SELECT ${liveColumns}, (SELECT count(*) FROM attempt_archive r WHERE r.attempt_id = a.id) AS archived, 0 AS answered
       FROM attempts a WHERE a.exam_id = ANY($1::uuid[])`, [ids]);
    return {
      serverTime: now,
      items: sessions.map((s: any) => {
        const state = stateOf(s, now);
        const rows = att.filter((a: any) => a.exam_id === s.id);
        const sum = summary(rows.filter((a: any) => a.status === 'in').map((a: any) => liveRow(a, 0, state === 'open', now)), rows.filter((a: any) => a.status === 'pending').length);
        return { id: s.id, title: s.title, courseCode: s.course_code, code: s.code, state, opensAt: s.opens_at, endsAt: new Date(endMs(s, now)), ...sum };
      }),
    };
  });

  /** A student's first attempt, kept when a retake was allowed. */
  app.get('/v1/exams/:id/attempts/:attemptId/archive', guard, async (req) => {
    const { id, attemptId } = parse(attemptParam, req.params);
    await mine(req.user!.id, id);
    const ok = (await db.query('SELECT 1 FROM attempts WHERE id = $1 AND exam_id = $2', [attemptId, id])).length;
    if (!ok) throw new HttpError(404, 'not_found', 'No such student.');
    const rows = await db.query<any>('SELECT * FROM attempt_archive WHERE attempt_id = $1 ORDER BY archived_at', [attemptId]);
    return { items: rows.map((r) => ({ id: r.id, archivedAt: r.archived_at, submittedAt: r.submitted_at, kind: r.submit_kind, receipt: r.receipt, score: r.score_of ? { got: r.score_got, of: r.score_of } : null, flags: r.flags, answers: r.answers })) };
  });
}
