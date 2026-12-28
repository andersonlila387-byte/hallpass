import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, requireUser, type Ctx } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { sweep } from '../work.js';
import { attemptFileKeys, dropObjects } from '../files.js';
import { getSetting, putSetting } from '../settings.js';
import { GRADES, computeResults, standardScale } from '../results.js';

const examParam = z.object({ id: z.string().uuid() });
const attemptParam = z.object({ id: z.string().uuid(), attemptId: z.string().uuid() });
const marksBody = z.object({ marks: z.array(z.object({ attemptId: z.string().uuid(), questionId: z.string().uuid(), mark: z.number().min(0).max(1000).nullable() })).min(1).max(500) });
const fixBody = z.object({ questionId: z.string().uuid(), mode: z.enum(['bonus', 'also']), also: z.number().int().min(0).max(25).optional(), note: z.string().trim().max(300).default('') });
const scaleBody = z.object({ A: z.number().min(1).max(100), B: z.number().min(1).max(100), C: z.number().min(1).max(100), D: z.number().min(1).max(100), E: z.number().min(1).max(100) });
const editBody = z.object({ name: z.string().trim().min(1).max(120).optional(), department: z.string().trim().max(120).optional(), level: z.string().trim().max(10).optional(), carryover: z.boolean().optional() });

export async function resultsRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  const mine = async (userId: string, examId: string) => {
    if (!(await db.query('SELECT 1 FROM exams WHERE id = $1 AND owner_id = $2', [examId, userId])).length) throw new HttpError(404, 'not_found', 'No such exam.');
  };
  const scaleFor = async (userId: string) => ({ ...standardScale, ...(await getSetting<Record<string, number>>(db, `scale.${userId}`, {})) });

  app.get('/v1/grade-scale', guard, async (req) => ({ scale: await scaleFor(req.user!.id), standard: standardScale }));
  app.put('/v1/grade-scale', guard, async (req) => {
    const s = parse(scaleBody, req.body);
    const ok = GRADES.every((g, i) => i === 0 || s[g] < s[GRADES[i - 1]]);
    if (!ok) throw new HttpError(400, 'bad_scale', 'Each grade must start lower than the one above it, between 1 and 100.');
    await putSetting(db, `scale.${req.user!.id}`, s);
    return { scale: s };
  });

  /** Every submitted student with objective, theory, adjustment, total, result and grade. */
  app.get('/v1/exams/:id/results', { ...guard, ...ctx.limit(120, '1 minute') }, async (req) => {
    const { id } = parse(examParam, req.params);
    await mine(req.user!.id, id);
    await sweep(db, Date.now(), id); // anyone whose phone died before the end must be in the results
    const r = await computeResults(db, id, await scaleFor(req.user!.id), (req.query as any)?.detail === '1');
    const qs = await db.query<any>('SELECT id, position, text, type, marks, elective FROM questions WHERE exam_id = $1 ORDER BY position', [id]);
    return { ...r, fixes: r.fixes.map((f) => ({ id: f.id, questionId: f.question_id, mode: f.mode, also: f.also, note: f.note, at: f.created_at })), questions: qs.map((q) => ({ id: q.id, number: q.position + 1, text: q.text, type: q.type, marks: q.marks, elective: q.elective })) };
  });

  /** The answers to one theory question, for marking. With blind=1 no name or number is sent, so marking cannot be swayed. */
  app.get('/v1/exams/:id/questions/:questionId/answers', guard, async (req) => {
    const { id, questionId } = parse(z.object({ id: z.string().uuid(), questionId: z.string().uuid() }), req.params);
    const blind = (req.query as any)?.blind === '1';
    await mine(req.user!.id, id);
    const q = (await db.query<any>('SELECT id, text, marks, type, format, rubric FROM questions WHERE id = $1 AND exam_id = $2', [questionId, id]))[0];
    if (!q) throw new HttpError(404, 'not_found', 'No such question.');
    const key = (await db.query<any>('SELECT model_answer FROM question_keys WHERE question_id = $1', [questionId]))[0];
    const rows = await db.query<any>(
      `SELECT a.id, a.name, a.student_key, w.value AS answer, m.mark FROM attempts a JOIN answers w ON w.attempt_id = a.id AND w.question_id = $2 AND w.value <> ''
       LEFT JOIN theory_marks m ON m.attempt_id = a.id AND m.question_id = $2 WHERE a.exam_id = $1 AND a.submitted_at IS NOT NULL ORDER BY md5(a.id::text || $2::text)`, [id, questionId]);
    return {
      question: { id: q.id, text: q.text, marks: q.marks, type: q.type, format: q.format, rubric: q.rubric, modelAnswer: key?.model_answer ?? '' },
      items: rows.map((r, i) => ({ attemptId: r.id, label: blind ? `Student ${i + 1}` : r.name, studentId: blind ? undefined : r.student_key, answer: r.answer, mark: r.mark === null ? null : Number(r.mark) })),
    };
  });

  /** Saves theory marks. A null mark clears one. A mark above the question's marks is refused, not trimmed. */
  app.put('/v1/exams/:id/marks', guard, async (req) => {
    const { id } = parse(examParam, req.params);
    const { marks } = parse(marksBody, req.body);
    await mine(req.user!.id, id);
    const qs = new Map((await db.query<any>(`SELECT id, marks, type FROM questions WHERE exam_id = $1`, [id])).map((q) => [q.id, q]));
    const att = new Set((await db.query<any>('SELECT id FROM attempts WHERE exam_id = $1 AND submitted_at IS NOT NULL', [id])).map((a) => a.id));
    for (const m of marks) {
      const q = qs.get(m.questionId);
      if (!q || q.type !== 'theory') throw new HttpError(400, 'bad_question', 'Marks can only be given to theory questions of this exam.');
      if (!att.has(m.attemptId)) throw new HttpError(400, 'bad_student', 'One of these students has not submitted.');
      if (m.mark !== null && m.mark > q.marks) throw new HttpError(400, 'too_high', `The most for this question is ${q.marks}.`);
    }
    await db.tx(async (q) => {
      for (const m of marks) {
        if (m.mark === null) await q('DELETE FROM theory_marks WHERE attempt_id = $1 AND question_id = $2', [m.attemptId, m.questionId]);
        else await q(`INSERT INTO theory_marks (attempt_id, question_id, mark) VALUES ($1, $2, $3) ON CONFLICT (attempt_id, question_id) DO UPDATE SET mark = EXCLUDED.mark, marked_at = now()`, [m.attemptId, m.questionId, Math.round(m.mark * 2) / 2]);
      }
    });
    return { saved: marks.length };
  });

  /** A lecturer's own plus-or-minus for one student, on top of their marks. */
  app.put('/v1/exams/:id/attempts/:attemptId/adjustment', guard, async (req) => {
    const { id, attemptId } = parse(attemptParam, req.params);
    const { value } = parse(z.object({ value: z.number().min(-1000).max(1000) }), req.body);
    await mine(req.user!.id, id);
    const r = await db.query('UPDATE attempts SET adjustment = $3 WHERE id = $1 AND exam_id = $2 RETURNING id', [attemptId, id, Math.round(value * 2) / 2]);
    if (!r.length) throw new HttpError(404, 'not_found', 'No such student.');
    return { ok: true };
  });

  /** Fix a question after the exam: full marks for everyone, or also accept another option. Kept in a log, never undone silently. */
  app.post('/v1/exams/:id/fixes', guard, async (req) => {
    const { id } = parse(examParam, req.params);
    const b = parse(fixBody, req.body);
    await mine(req.user!.id, id);
    const q = (await db.query<any>('SELECT id, type, options, position FROM questions WHERE id = $1 AND exam_id = $2', [b.questionId, id]))[0];
    if (!q) throw new HttpError(404, 'not_found', 'No such question.');
    if (q.type === 'theory') throw new HttpError(400, 'bad_question', 'Theory questions are fixed by changing the marks.');
    if (b.mode === 'also' && (b.also === undefined || b.also >= q.options.length)) throw new HttpError(400, 'bad_option', 'Choose one of the options.');
    const row = (await db.query<any>('INSERT INTO question_fixes (exam_id, question_id, mode, also, note) VALUES ($1, $2, $3, $4, $5) RETURNING id', [id, b.questionId, b.mode, b.mode === 'also' ? b.also : null, b.note]))[0];
    await audit(db, req.user!.id, 'exam.fix', { exam: id, question: b.questionId, mode: b.mode });
    return { id: row.id };
  });

  /** Is this receipt code genuine for this exam? Anyone holding a printout can be checked against the server. */
  app.get('/v1/exams/:id/receipt/:code', guard, async (req) => {
    const { id, code } = parse(z.object({ id: z.string().uuid(), code: z.string().trim().toUpperCase().regex(/^[0-9A-F]{4}-[0-9A-F]{4}$/, 'Receipt codes look like 1A2B-3C4D.') }), req.params);
    await mine(req.user!.id, id);
    const a = (await db.query<any>(`SELECT name, student_key, matric, reg, submitted_at, submit_kind FROM attempts WHERE exam_id = $1 AND receipt = $2`, [id, code]))[0];
    if (!a) return { found: false };
    return { found: true, name: a.name, studentId: a.student_key, matric: a.matric, reg: a.reg, submittedAt: a.submitted_at, kind: a.submit_kind };
  });

  /** Fix a typo in a student's record. The student number is not editable: it is how the server knows who they are. */
  app.patch('/v1/exams/:id/attempts/:attemptId', guard, async (req) => {
    const { id, attemptId } = parse(attemptParam, req.params);
    const b = parse(editBody, req.body);
    await mine(req.user!.id, id);
    const r = await db.query(
      `UPDATE attempts SET name = COALESCE($3, name), department = COALESCE($4, department), level = COALESCE($5, level), carryover = COALESCE($6, carryover) WHERE id = $1 AND exam_id = $2 RETURNING id`,
      [attemptId, id, b.name ?? null, b.department ?? null, b.level ?? null, b.carryover ?? null]);
    if (!r.length) throw new HttpError(404, 'not_found', 'No such student.');
    return { ok: true };
  });

  /** Removes a student's result for good (answers and marks too). The first attempt of a retake goes with them. */
  app.delete('/v1/exams/:id/attempts/:attemptId', guard, async (req) => {
    const { id, attemptId } = parse(attemptParam, req.params);
    await mine(req.user!.id, id);
    const keys = await attemptFileKeys(db, 'attempt', attemptId);
    const r = await db.query('DELETE FROM attempts WHERE id = $1 AND exam_id = $2 RETURNING student_key', [attemptId, id]);
    if (!r.length) throw new HttpError(404, 'not_found', 'No such student.');
    await dropObjects(ctx.storage, keys);
    await audit(db, req.user!.id, 'attempt.delete', { exam: id, student: r[0].student_key });
    return { ok: true };
  });

  /** Numbers for the dashboard: real counts across the lecturer's exams. */
  app.get('/v1/overview', { ...guard, ...ctx.limit(60, '1 minute') }, async (req) => {
    const exams = await db.query<any>(`SELECT id, title, course_code, status FROM exams WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 200`, [req.user!.id]);
    const scale = await scaleFor(req.user!.id);
    let submitted = 0, passed = 0, marked = 0, pending = 0, percentSum = 0;
    const year = new Date().getUTCFullYear();
    const months = Array.from({ length: 12 }, () => ({ sat: 0, passed: 0 }));
    let latest: any = null, latestAt = 0, latestId = '';
    const perExam: any[] = [];
    for (const e of exams) {
      const r = await computeResults(db, e.id, scale);
      const done = r.rows.filter((x) => !x.pending);
      for (const x of r.rows) { const d = new Date(x.submittedAt as any); if (d.getUTCFullYear() === year) { months[d.getUTCMonth()].sat++; if (x.result === 'Pass') months[d.getUTCMonth()].passed++; } }
      const last = r.rows.reduce((t, x) => Math.max(t, new Date(x.submittedAt as any).getTime()), 0);
      if (r.rows.length && last >= latestAt) {
        latestAt = last; latestId = e.id;
        latest = { id: e.id, title: e.title, courseCode: e.course_code, total: r.rows.length, marked: done.length, average: done.length ? Math.round((done.reduce((n, x) => n + x.percent, 0) / done.length) * 10) / 10 : null, top: done.filter((x) => x.result === 'Pass' && x.percent >= 70).length, middle: done.filter((x) => x.result === 'Pass' && x.percent < 70).length, fail: done.filter((x) => x.result === 'Fail').length };
      }
      submitted += r.rows.length; pending += r.rows.length - done.length; marked += done.length;
      passed += done.filter((x) => x.result === 'Pass').length;
      percentSum += done.reduce((n, x) => n + x.percent, 0);
      perExam.push({ id: e.id, title: e.title, courseCode: e.course_code, submitted: r.rows.length, pending: r.rows.length - done.length, average: done.length ? Math.round((done.reduce((n, x) => n + x.percent, 0) / done.length) * 10) / 10 : null, passRate: done.length ? Math.round((done.filter((x) => x.result === 'Pass').length / done.length) * 100) : null });
    }
    let skipped: any = null;
    if (latestId) {
      const rows = await db.query<any>(
        `SELECT q.position, (SELECT count(*) FROM answers w JOIN attempts a ON a.id = w.attempt_id WHERE w.question_id = q.id AND w.value <> '' AND a.submitted_at IS NOT NULL) AS answered
         FROM questions q WHERE q.exam_id = $1 AND NOT q.elective ORDER BY q.position`, [latestId]);
      const total = latest.total;
      const worst = rows.map((q) => ({ number: Number(q.position) + 1, rate: total ? Math.round((1 - Number(q.answered) / total) * 100) : 0 })).sort((a, b) => b.rate - a.rate)[0];
      if (worst && worst.rate > 0) skipped = { ...worst, examTitle: latest.title };
    }
    const flagged = Number((await db.query<{ n: string }>(
      `SELECT count(*) AS n FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE e.owner_id = $1 AND jsonb_array_length(a.flags) > 0`, [req.user!.id]))[0].n);
    return { months, latest, skipped, flagged, exams: exams.length, submitted, pending, average: marked ? Math.round((percentSum / marked) * 10) / 10 : null, passRate: marked ? Math.round((passed / marked) * 100) : null, perExam };
  });
}
