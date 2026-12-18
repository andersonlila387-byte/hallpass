import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, requireUser, type Ctx } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { examBodySchema, getExam, listExams, publishProblems, saveExam, type ExamBody } from '../exams.js';
import { attemptFileKeys, dropObjects } from '../files.js';
import { defaultLimits, getSetting, type Limits } from '../settings.js';

const idParam = z.object({ id: z.string().uuid() });
const saveBody = examBodySchema.extend({ publish: z.boolean().default(false) });
const big = { bodyLimit: 12_000_000 }; // question pictures travel inside the exam until file storage exists

export async function examRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  /** Checks that apply to every save, then the publish checks when the exam is going live. */
  async function check(req: any, body: ExamBody, publishing: boolean) {
    const limits = await getSetting<Limits>(db, 'limits', defaultLimits);
    const expected = Math.max(body.list.length, Number(body.settings.students) || 0);
    if (expected > limits.maxStudents) throw new HttpError(400, 'too_many_students', `One exam can have at most ${limits.maxStudents} students.`, { limit: limits.maxStudents });
    if (!publishing) return;
    if (req.user.status !== 'active') throw new HttpError(403, 'verify_email', 'Confirm your email before you publish an exam.');
    const problems = publishProblems(body.settings, body.items);
    if (problems.length) throw new HttpError(400, 'not_ready', 'The exam is not ready to publish.', { problems });
  }

  // ?full=1 returns every exam with its questions, keys and class list (the lecturer's own copy), so the website can load them in one go.
  app.get('/v1/exams', guard, async (req) => {
    const { full } = parse(z.object({ full: z.enum(['0', '1']).default('0') }), req.query);
    const items = await listExams(db, req.user!.id);
    if (full === '0') return { items };
    return { items: (await Promise.all(items.map((i) => getExam(db, req.user!.id, i.id)))).filter(Boolean) };
  });

  app.get('/v1/exams/:id', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    const e = await getExam(db, req.user!.id, id);
    if (!e) throw new HttpError(404, 'not_found', 'No such exam.');
    return { exam: e };
  });

  app.post('/v1/exams', { ...guard, ...big }, async (req, reply) => {
    const { publish, ...body } = parse(saveBody, req.body);
    await check(req, body, publish);
    const id = await saveExam(db, req.user!.id, null, body, publish ? 'published' : 'draft');
    await audit(db, req.user!.id, publish ? 'exam.publish' : 'exam.create', { exam: id });
    return reply.status(201).send({ exam: await getExam(db, req.user!.id, id) });
  });

  app.put('/v1/exams/:id', { ...guard, ...big }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { publish, ...body } = parse(saveBody, req.body);
    const current = await getExam(db, req.user!.id, id);
    if (!current) throw new HttpError(404, 'not_found', 'No such exam.');
    // A published exam stays published when edited, so it keeps passing the checks.
    const live = publish || current.status === 'published';
    await check(req, body, live);
    await saveExam(db, req.user!.id, id, body, live ? 'published' : 'draft');
    if (publish && current.status !== 'published') await audit(db, req.user!.id, 'exam.publish', { exam: id });
    return { exam: await getExam(db, req.user!.id, id) };
  });

  app.delete('/v1/exams/:id', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    const keys = await attemptFileKeys(db, 'exam', id);
    const r = await db.query('DELETE FROM exams WHERE id = $1 AND owner_id = $2 RETURNING id', [id, req.user!.id]);
    if (!r.length) throw new HttpError(404, 'not_found', 'No such exam.');
    await dropObjects(ctx.storage, keys);
    await audit(db, req.user!.id, 'exam.delete', { exam: id });
    return { ok: true };
  });

  app.post('/v1/exams/:id/duplicate', { ...guard, ...big }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const e = await getExam(db, req.user!.id, id);
    if (!e) throw new HttpError(404, 'not_found', 'No such exam.');
    const body: ExamBody = {
      settings: { ...e.settings, title: `${e.settings.title ?? e.title} (copy)` }, departments: e.departments,
      items: e.items.map(({ id: _drop, ...q }: any) => q), list: e.list,
    };
    const copy = await saveExam(db, req.user!.id, null, body, 'draft');
    await audit(db, req.user!.id, 'exam.duplicate', { from: id, exam: copy });
    return reply.status(201).send({ exam: await getExam(db, req.user!.id, copy) });
  });
}
