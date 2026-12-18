import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireUser, type Ctx } from '../app.js';
import { makeNeedAttempt } from '../attempt.js';
import { HttpError, parse } from '../errors.js';
import { MAX_ANSWER_PHOTO, MAX_QUESTION_IMAGE, dropObjects, readImage, refOf, storeFile } from '../files.js';
import { assertWritable } from '../work.js';

const idParam = z.object({ id: z.string().uuid() });
const qParam = z.object({ questionId: z.string().uuid() });

export async function fileRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, storage } = ctx;
  const needAttempt = makeNeedAttempt(db);

  // Pictures arrive as the raw body, not as text inside JSON.
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream']) {
    app.addContentTypeParser(type, { parseAs: 'buffer', bodyLimit: MAX_ANSWER_PHOTO + 1024 }, (_req, body, done) => done(null, body));
  }

  async function send(reply: FastifyReply, f: { object_key: string; mime: string }) {
    const data = await storage.get(f.object_key);
    if (!data) throw new HttpError(404, 'not_found', 'That picture is no longer available.');
    return reply.header('content-type', f.mime).header('cache-control', 'private, max-age=300').header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox").header('cross-origin-resource-policy', 'cross-site').send(data);
  }

  /* ---------- Lecturer ---------- */

  /** Uploads a question picture. The answer is a short reference to put in the question's `image` field. */
  app.put('/v1/images', { preHandler: requireUser, bodyLimit: MAX_QUESTION_IMAGE + 1024, ...ctx.limit(40, '1 minute') }, async (req) => {
    const { data, mime } = readImage(req.body, MAX_QUESTION_IMAGE);
    const id = await storeFile(db, storage, { kind: 'question', ownerId: req.user!.id, data, mime });
    return { id, ref: refOf(id) };
  });

  /** A question picture of this lecturer's, or a photo answer in one of their exams. */
  app.get('/v1/files/:id', { preHandler: requireUser, ...ctx.limit(300, '1 minute') }, async (req, reply) => {
    const { id } = parse(idParam, req.params);
    const f = (await db.query<any>(
      `SELECT f.object_key, f.mime FROM files f LEFT JOIN attempts a ON a.id = f.attempt_id LEFT JOIN exams e ON e.id = a.exam_id
       WHERE f.id = $1 AND (f.owner_id = $2 OR e.owner_id = $2)`, [id, req.user!.id]))[0];
    if (!f) throw new HttpError(404, 'not_found', 'No such picture.');
    return send(reply, f);
  });

  /* ---------- Student ---------- */

  /** A photo answer. Saving a new one replaces the old one. The answer itself becomes a reference to the file. */
  app.put('/v1/attempt/photos/:questionId', { preHandler: needAttempt, bodyLimit: MAX_ANSWER_PHOTO + 1024, ...ctx.limit(60, '1 minute') }, async (req) => {
    const a = req.attempt!;
    const { questionId } = parse(qParam, req.params);
    assertWritable(a, a.exam, a.session);
    const q = (await db.query<any>('SELECT id FROM questions WHERE id = $1 AND exam_id = $2 AND type = $3 AND format = $4', [questionId, a.exam_id, 'theory', 'photo']))[0];
    if (!q) throw new HttpError(400, 'bad_question', 'This question does not take a photo.');
    const { data, mime } = readImage(req.body, MAX_ANSWER_PHOTO);
    const id = await storeFile(db, storage, { kind: 'answer', attemptId: a.id, questionId, data, mime });
    // After a retake is allowed the first attempt's photo is kept (it is archived); otherwise the old photo goes.
    const archived = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM attempt_archive WHERE attempt_id = $1', [a.id]))[0].n) > 0;
    const old = archived ? [] : await db.query<{ id: string; object_key: string }>('DELETE FROM files WHERE attempt_id = $1 AND question_id = $2 AND id <> $3 RETURNING id, object_key', [a.id, questionId, id]);
    await db.query(`INSERT INTO answers (attempt_id, question_id, value) VALUES ($1, $2, $3)
                    ON CONFLICT (attempt_id, question_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [a.id, questionId, refOf(id)]);
    await dropObjects(storage, old.map((o) => o.object_key));
    return { id, ref: refOf(id), bytes: data.length };
  });

  app.delete('/v1/attempt/photos/:questionId', { preHandler: needAttempt, ...ctx.limit(60, '1 minute') }, async (req) => {
    const a = req.attempt!;
    const { questionId } = parse(qParam, req.params);
    assertWritable(a, a.exam, a.session);
    await db.query('DELETE FROM answers WHERE attempt_id = $1 AND question_id = $2', [a.id, questionId]);
    const archived = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM attempt_archive WHERE attempt_id = $1', [a.id]))[0].n) > 0;
    if (!archived) await dropObjects(storage, (await db.query<{ object_key: string }>('DELETE FROM files WHERE attempt_id = $1 AND question_id = $2 RETURNING object_key', [a.id, questionId])).map((r) => r.object_key));
    return { ok: true };
  });

  /** The student's own photos, and the pictures that belong to the questions of their exam. */
  app.get('/v1/attempt/files/:id', { preHandler: needAttempt, ...ctx.limit(600, '1 minute') }, async (req, reply) => {
    const a = req.attempt!;
    const { id } = parse(idParam, req.params);
    const f = (await db.query<any>(
      `SELECT f.object_key, f.mime FROM files f WHERE f.id = $1 AND (f.attempt_id = $2 OR (f.kind = 'question' AND EXISTS (SELECT 1 FROM questions q WHERE q.exam_id = $3 AND q.image = $4)))`,
      [id, a.id, a.exam_id, refOf(id)]))[0];
    if (!f) throw new HttpError(404, 'not_found', 'No such picture.');
    return send(reply, f);
  });
}
