import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, requireUser, type Ctx } from '../app.js';
import { makeNeedAttempt } from '../attempt.js';
import { stateOf, studentState } from '../entry.js';
import { HttpError, parse } from '../errors.js';
import { assertWritable, checkPhotoRefs, cleanAnswers, examQuestions, submitAttempt, writeAnswers, writeCounters, type SubmitResult } from '../work.js';

const counters = {
  left: z.number().int().min(0).max(1000).optional(),
  offline: z.number().int().min(0).max(1000).optional(),
  marked: z.array(z.string().uuid()).max(500).optional(),
  visited: z.array(z.string().uuid()).max(500).optional(),
};
const saveBody = z.object({ answers: z.record(z.string(), z.string()).default({}), ...counters });
const submitBody = z.object({ answers: z.record(z.string(), z.string()).optional(), automatic: z.boolean().default(false), ...counters });
const examParam = z.object({ id: z.string().uuid() });
const attemptParam = z.object({ id: z.string().uuid(), attemptId: z.string().uuid() });

const publicRecord = (r: SubmitResult, showScore: boolean) => ({
  submittedAt: r.submittedAt, kind: r.kind, receipt: r.receipt, answered: r.answered, total: r.total,
  ...(showScore && r.of ? { score: { got: r.got, of: r.of } } : {}),
});

export async function workRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const needAttempt = makeNeedAttempt(db);
  const student = { preHandler: needAttempt };

  /** Called every few seconds while a student writes. Only what changed needs to be sent. */
  app.put('/v1/attempt/answers', { ...student, ...ctx.limit(600, '1 minute') }, async (req) => {
    const a = req.attempt!;
    const b = parse(saveBody, req.body);
    assertWritable(a, a.exam, a.session);
    const clean = cleanAnswers(b.answers, await examQuestions(db, a.exam_id, Object.keys(b.answers)));
    await checkPhotoRefs(db, a.id, clean);
    await db.tx(async (q) => { await writeAnswers(q, a.id, clean); await writeCounters(q, a.id, b); });
    return { saved: clean.size, serverTime: Date.now(), state: studentState(a, a.session, a.exam.settings) };
  });

  /** What this student has written so far, for a refresh or a new phone. */
  app.get('/v1/attempt/work', { ...student, ...ctx.limit(120, '1 minute') }, async (req) => {
    const a = req.attempt!;
    const rows = await db.query<{ question_id: string; value: string }>('SELECT question_id, value FROM answers WHERE attempt_id = $1', [a.id]);
    const progress = (await db.query<{ progress: { marked?: string[]; visited?: string[] } }>('SELECT progress FROM attempts WHERE id = $1', [a.id]))[0].progress;
    const showScore = !!a.exam.settings.showScore;
    const submitted = a.submitted_at ? publicRecord({
      submittedAt: a.submitted_at, kind: a.submit_kind!, receipt: a.receipt!, answered: rows.length, total: Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM questions WHERE exam_id = $1', [a.exam_id]))[0].n),
      got: a.score_got, of: a.score_of, already: true,
    }, showScore) : null;
    return { answers: Object.fromEntries(rows.map((r) => [r.question_id, r.value])), left: a.left_count, offline: a.offline_count, marked: progress.marked ?? [], visited: progress.visited ?? [], submitted };
  });

  app.post('/v1/attempt/submit', { ...student, ...ctx.limit(60, '1 minute') }, async (req) => {
    const a = req.attempt!;
    const b = parse(submitBody, req.body);
    if (a.submitted_at) return { submission: publicRecord(await submitAttempt(db, a.id, { automatic: b.automatic }), !!a.exam.settings.showScore) };
    assertWritable(a, a.exam, a.session);
    const clean = b.answers ? cleanAnswers(b.answers, await examQuestions(db, a.exam_id)) : undefined;
    if (clean) await checkPhotoRefs(db, a.id, clean);
    const r = await submitAttempt(db, a.id, { automatic: b.automatic, answers: clean, counters: b });
    return { submission: publicRecord(r, !!a.exam.settings.showScore) };
  });

  /* ---------- Lecturer ---------- */

  const guard = { preHandler: requireUser };
  const mine = async (userId: string, examId: string) => {
    const e = (await db.query<{ id: string }>('SELECT id FROM exams WHERE id = $1 AND owner_id = $2', [examId, userId]))[0];
    if (!e) throw new HttpError(404, 'not_found', 'No such exam.');
  };

  app.get('/v1/exams/:id/submissions', guard, async (req) => {
    const { id } = parse(examParam, req.params);
    await mine(req.user!.id, id);
    const rows = await db.query<any>(
      `SELECT a.id, a.name, a.student_key, a.matric, a.reg, a.department, a.level, a.carryover, a.flags, a.left_count, a.offline_count, a.submitted_at, a.submit_kind, a.receipt, a.score_got, a.score_of,
         (SELECT count(*) FROM answers w WHERE w.attempt_id = a.id) AS answered
       FROM attempts a WHERE a.exam_id = $1 AND a.submitted_at IS NOT NULL ORDER BY a.submitted_at`, [id]);
    const total = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM questions WHERE exam_id = $1', [id]))[0].n);
    const writing = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM attempts WHERE exam_id = $1 AND entered_at IS NOT NULL AND submitted_at IS NULL', [id]))[0].n);
    return {
      writing, total,
      items: rows.map((r) => ({
        id: r.id, name: r.name, studentId: r.student_key, matric: r.matric, reg: r.reg, department: r.department, level: r.level, carryover: r.carryover,
        flags: [...r.flags, ...(r.left_count ? [`left screen ${r.left_count}×`] : []), ...(r.offline_count ? [`network dropped ${r.offline_count}×`] : []), ...(r.submit_kind === 'auto' ? ['submitted automatically'] : [])],
        submittedAt: r.submitted_at, kind: r.submit_kind, receipt: r.receipt, answered: Number(r.answered), score: r.score_of ? { got: r.score_got, of: r.score_of } : null,
      })),
    };
  });

  /** Lets a student start over (a fault, a wrong phone). Clears their answers and their submitted record. */
  app.post('/v1/exams/:id/attempts/:attemptId/reopen', guard, async (req) => {
    const { id, attemptId } = parse(attemptParam, req.params);
    await mine(req.user!.id, id);
    const s = (await db.query<any>('SELECT * FROM exam_sessions WHERE exam_id = $1', [id]))[0];
    const run = stateOf(s ?? null);
    if (run === 'ended' || run === 'cancelled') throw new HttpError(409, 'finished', 'The exam has finished, so a retake is no longer possible. Clear the run to start again.');
    const r = await db.tx(async (q) => {
      const found = await q<{ id: string; student_key: string }>('SELECT id, student_key FROM attempts WHERE id = $1 AND exam_id = $2 FOR UPDATE', [attemptId, id]);
      if (!found[0]) throw new HttpError(404, 'not_found', 'No such student.');
      // The first attempt is kept, whatever the retake does to the live record.
      await q(`INSERT INTO attempt_archive (attempt_id, submitted_at, submit_kind, receipt, score_got, score_of, left_count, offline_count, flags, answers)
               SELECT a.id, a.submitted_at, a.submit_kind, a.receipt, a.score_got, a.score_of, a.left_count, a.offline_count, a.flags,
                      COALESCE((SELECT jsonb_object_agg(w.question_id::text, w.value) FROM answers w WHERE w.attempt_id = a.id), '{}'::jsonb)
               FROM attempts a WHERE a.id = $1`, [attemptId]);
      await q('DELETE FROM answers WHERE attempt_id = $1', [attemptId]);
      await q(`UPDATE attempts SET submitted_at = NULL, submit_kind = NULL, receipt = NULL, score_got = NULL, score_of = NULL, left_count = 0, offline_count = 0, progress = '{}'::jsonb,
               flags = (flags || '["retake allowed by lecturer"]'::jsonb) WHERE id = $1`, [attemptId]);
      return found[0];
    });
    await audit(db, req.user!.id, 'attempt.reopen', { exam: id, student: r.student_key });
    return { ok: true };
  });
}
