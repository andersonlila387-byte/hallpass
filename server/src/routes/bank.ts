import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser, type Ctx } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { questionSchema } from '../exams.js';
import { assertOwnImages } from '../files.js';

const idParam = z.object({ id: z.string().uuid() });
const course = z.string().trim().toUpperCase().min(1).max(40);
const difficulty = z.enum(['Easy', 'Medium', 'Hard']);
const addBody = z.object({ course, topic: z.string().trim().max(100).default(''), difficulty: difficulty.default('Medium'), questions: z.array(questionSchema).min(1).max(200) });
const patchBody = z.object({ course: course.optional(), topic: z.string().trim().max(100).optional(), difficulty: difficulty.optional(), question: questionSchema.optional() });
const listQuery = z.object({ course: z.string().trim().toUpperCase().max(40).optional() });
const big = { bodyLimit: 12_000_000 };

const shape = (r: any) => ({
  id: r.id, course: r.course, topic: r.topic, difficulty: r.difficulty, type: r.type, text: r.text, image: r.image, options: r.options,
  correct: r.correct, answer: r.model_answer, format: r.format, rubric: r.rubric, marks: r.marks, elective: false, at: new Date(r.created_at).getTime(),
});

export async function bankRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  app.get('/v1/bank', guard, async (req) => {
    const q = parse(listQuery, req.query);
    const rows = await db.query('SELECT * FROM bank_questions WHERE owner_id = $1 AND ($2::text IS NULL OR course = $2) ORDER BY created_at DESC', [req.user!.id, q.course ?? null]);
    return { items: rows.map(shape) };
  });

  // A question already in the bank for that course (same type and wording) is skipped, not added twice.
  app.post('/v1/bank', { ...guard, ...big }, async (req, reply) => {
    const b = parse(addBody, req.body);
    let added = 0;
    await db.tx(async (q) => {
      await assertOwnImages({ query: q }, req.user!.id, b.questions.map((i) => i.image));
      for (const it of b.questions) {
        const dup = await q(
          `SELECT 1 FROM bank_questions WHERE owner_id = $1 AND course = $2 AND type = $3 AND lower(btrim(text)) = lower(btrim($4)) AND ($4 <> '' OR image = $5)`,
          [req.user!.id, b.course, it.type, it.text, it.image]);
        if (dup.length) continue;
        await q(
          `INSERT INTO bank_questions (owner_id, course, topic, difficulty, type, text, image, options, correct, model_answer, format, rubric, marks)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
          [req.user!.id, b.course, b.topic, b.difficulty, it.type, it.text, it.image, JSON.stringify(it.options), it.correct, it.answer, it.format, it.rubric, it.marks]);
        added++;
      }
    });
    return reply.status(201).send({ added, skipped: b.questions.length - added });
  });

  app.patch('/v1/bank/:id', { ...guard, ...big }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(patchBody, req.body);
    const it = b.question;
    if (it) await assertOwnImages(db, req.user!.id, [it.image]);
    const rows = await db.query(
      `UPDATE bank_questions SET course = COALESCE($3, course), topic = COALESCE($4, topic), difficulty = COALESCE($5, difficulty),
         type = COALESCE($6, type), text = COALESCE($7, text), image = COALESCE($8, image), options = COALESCE($9::jsonb, options),
         correct = COALESCE($10, correct), model_answer = COALESCE($11, model_answer), format = COALESCE($12, format), rubric = COALESCE($13, rubric), marks = COALESCE($14, marks)
       WHERE id = $1 AND owner_id = $2 RETURNING *`,
      [id, req.user!.id, b.course ?? null, b.topic ?? null, b.difficulty ?? null, it?.type ?? null, it?.text ?? null, it?.image ?? null,
        it ? JSON.stringify(it.options) : null, it?.correct ?? null, it?.answer ?? null, it?.format ?? null, it?.rubric ?? null, it?.marks ?? null]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'No such question.');
    return { item: shape(rows[0]) };
  });

  app.post('/v1/bank/delete', guard, async (req) => {
    const { ids } = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }), req.body);
    const r = await db.query('DELETE FROM bank_questions WHERE owner_id = $1 AND id = ANY($2::uuid[]) RETURNING id', [req.user!.id, ids]);
    return { deleted: r.length };
  });
}
