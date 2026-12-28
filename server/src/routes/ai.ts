import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, requireUser, type Ctx } from '../app.js';
import { PROVIDERS, defaultModel, sealKey, usageFor, type ProviderId } from '../ai.js';
import { HttpError, parse } from '../errors.js';

const provider = z.enum(PROVIDERS);
const accountBody = z.object({
  active: provider, fallback: z.union([provider, z.literal('')]).default(''),
  limit: z.number().int().min(0).max(1_000_000_000).default(0),
  models: z.record(z.string(), z.string().trim().max(100)).default({}),
});
const keyBody = z.object({ key: z.string().trim().min(8).max(300) });
const examParam = z.object({ id: z.string().uuid() });
const suggestBody = z.object({ questionId: z.string().uuid(), attemptIds: z.array(z.string().uuid()).max(2000).optional() });
const acceptBody = z.object({ items: z.array(z.object({ attemptId: z.string().uuid(), questionId: z.string().uuid(), mark: z.number().min(0).max(1000).optional() })).min(1).max(500) });

export async function aiRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  async function account(userId: string) {
    const a = (await db.query<any>('SELECT active, fallback, limit_tokens, models FROM ai_accounts WHERE user_id = $1', [userId]))[0] ?? { active: 'claude', fallback: '', limit_tokens: 0, models: {} };
    const keys = await db.query<any>('SELECT provider, last4, model FROM ai_keys WHERE user_id = $1', [userId]);
    return {
      active: a.active as ProviderId, fallback: a.fallback as ProviderId | '', limit: Number(a.limit_tokens),
      providers: PROVIDERS.map((p) => { const k = keys.find((x) => x.provider === p); return { id: p, hasKey: !!k, last4: k?.last4 ?? '', model: k?.model || a.models[p] || '', defaultModel: defaultModel[p] }; }),
      ready: keys.some((k) => k.provider === a.active),
      available: !!ctx.master,
    };
  }

  /** The lecturer's AI settings and this month's use. Keys are never sent back, only the last four characters. */
  app.get('/v1/ai/account', guard, async (req) => ({ ...(await account(req.user!.id)), usage: await usageFor(db, req.user!.id) }));

  app.put('/v1/ai/account', guard, async (req) => {
    const b = parse(accountBody, req.body);
    if (Object.keys(b.models).some((p) => !(PROVIDERS as readonly string[]).includes(p))) throw new HttpError(400, 'bad_provider', 'Unknown provider.');
    if (b.fallback && b.fallback === b.active) throw new HttpError(400, 'bad_fallback', 'The backup must be a different provider.');
    await db.tx(async (q) => {
      await q(`INSERT INTO ai_accounts (user_id, active, fallback, limit_tokens, models) VALUES ($1, $2, $3, $4, $5::jsonb)
               ON CONFLICT (user_id) DO UPDATE SET active = EXCLUDED.active, fallback = EXCLUDED.fallback, limit_tokens = EXCLUDED.limit_tokens, models = ai_accounts.models || EXCLUDED.models, updated_at = now()`, [req.user!.id, b.active, b.fallback, b.limit, JSON.stringify(b.models)]);
      for (const [p, m] of Object.entries(b.models)) await q('UPDATE ai_keys SET model = $3 WHERE user_id = $1 AND provider = $2', [req.user!.id, p, m]);
    });
    return account(req.user!.id);
  });

  app.put('/v1/ai/keys/:provider', { ...guard, ...ctx.limit(20, '1 minute') }, async (req) => {
    const { provider: p } = parse(z.object({ provider }), req.params);
    const { key } = parse(keyBody, req.body);
    if (!ctx.master) throw new HttpError(503, 'ai_unavailable', 'AI keys cannot be stored on this server yet. The server owner must set AI_MASTER_KEY.');
    await db.query(
      `INSERT INTO ai_keys (user_id, provider, key_encrypted, last4, model) VALUES ($1, $2, $3, $4, COALESCE((SELECT models->>$2::text FROM ai_accounts WHERE user_id = $1), ''))
       ON CONFLICT (user_id, provider) DO UPDATE SET key_encrypted = EXCLUDED.key_encrypted, last4 = EXCLUDED.last4`, [req.user!.id, p, sealKey(ctx.master, req.user!.id, key), key.slice(-4)]);
    await audit(db, req.user!.id, 'ai.key.set', { provider: p });
    return account(req.user!.id);
  });

  app.delete('/v1/ai/keys/:provider', guard, async (req) => {
    const { provider: p } = parse(z.object({ provider }), req.params);
    await db.query('DELETE FROM ai_keys WHERE user_id = $1 AND provider = $2', [req.user!.id, p]);
    await audit(db, req.user!.id, 'ai.key.remove', { provider: p });
    return account(req.user!.id);
  });

  const mine = async (userId: string, examId: string) => {
    const e = (await db.query<any>('SELECT id, ai_marking FROM exams WHERE id = $1 AND owner_id = $2', [examId, userId]))[0];
    if (!e) throw new HttpError(404, 'not_found', 'No such exam.');
    return e;
  };

  /**
   * Queues answers for the AI to look at. Without attemptIds it takes every submitted answer to this question that has no
   * mark and no suggestion yet. Safe to call again: it also retries answers that were paused or failed.
   */
  app.post('/v1/exams/:id/ai/suggest', { ...guard, ...ctx.limit(30, '1 minute') }, async (req) => {
    const { id } = parse(examParam, req.params);
    const b = parse(suggestBody, req.body);
    const e = await mine(req.user!.id, id);
    if (!e.ai_marking) throw new HttpError(400, 'ai_off', 'AI marking is not turned on for this exam.');
    const q = (await db.query<any>('SELECT type, format FROM questions WHERE id = $1 AND exam_id = $2', [b.questionId, id]))[0];
    if (!q) throw new HttpError(404, 'not_found', 'No such question.');
    if (q.type !== 'theory' || q.format === 'photo') throw new HttpError(400, 'bad_question', 'AI can only suggest marks for written theory answers.');
    const acct = await account(req.user!.id);
    if (!acct.available) throw new HttpError(503, 'ai_unavailable', 'AI is not set up on this server yet.');
    if (!acct.ready) throw new HttpError(400, 'no_key', 'Add an AI key in Settings first.');
    const rows = await db.query<any>(
      `INSERT INTO ai_jobs (attempt_id, question_id, exam_id)
       SELECT a.id, $2, $1 FROM attempts a JOIN answers w ON w.attempt_id = a.id AND w.question_id = $2 AND w.value <> ''
       WHERE a.exam_id = $1 AND a.submitted_at IS NOT NULL
         AND ($3::uuid[] IS NOT NULL AND a.id = ANY($3::uuid[]) OR $3::uuid[] IS NULL AND NOT EXISTS (SELECT 1 FROM theory_marks m WHERE m.attempt_id = a.id AND m.question_id = $2)
              AND NOT EXISTS (SELECT 1 FROM ai_suggestions s WHERE s.attempt_id = a.id AND s.question_id = $2))
       ON CONFLICT (attempt_id, question_id) DO UPDATE SET status = 'queued', error = '', created_at = now() WHERE ai_jobs.status <> 'running'
       RETURNING attempt_id`, [id, b.questionId, b.attemptIds ?? null]);
    return { queued: rows.length };
  });

  /** Suggestions for one question, plus how many are still waiting and anything that stopped. */
  app.get('/v1/exams/:id/ai/suggestions', { ...guard, ...ctx.limit(120, '1 minute') }, async (req) => {
    const { id } = parse(examParam, req.params);
    const questionId = parse(z.object({ questionId: z.string().uuid() }), req.query).questionId;
    await mine(req.user!.id, id);
    const items = await db.query<any>(
      `SELECT s.attempt_id, s.mark, s.reason, s.provider, s.flagged, s.flag_reason, s.status FROM ai_suggestions s JOIN attempts a ON a.id = s.attempt_id WHERE a.exam_id = $1 AND s.question_id = $2`, [id, questionId]);
    const jobs = await db.query<any>(`SELECT status, error, count(*) AS n FROM ai_jobs WHERE exam_id = $1 AND question_id = $2 AND status IN ('queued', 'running', 'paused', 'failed') GROUP BY status, error`, [id, questionId]);
    const count = (s: string[]) => jobs.filter((j) => s.includes(j.status)).reduce((n, j) => n + Number(j.n), 0);
    return {
      items: items.map((s) => ({ attemptId: s.attempt_id, mark: Number(s.mark), reason: s.reason, provider: s.provider, flagged: s.flagged, flagReason: s.flag_reason, status: s.status })),
      waiting: count(['queued', 'running']), stopped: count(['paused', 'failed']),
      problems: [...new Set(jobs.filter((j) => (j.status === 'paused' || j.status === 'failed') && j.error).map((j) => j.error as string))],
    };
  });

  /** The lecturer accepts suggestions. Only now do they become marks. A flagged answer needs the lecturer's own mark. */
  app.post('/v1/exams/:id/ai/accept', guard, async (req) => {
    const { id } = parse(examParam, req.params);
    const { items } = parse(acceptBody, req.body);
    await mine(req.user!.id, id);
    const sug = await db.query<any>(
      `SELECT s.attempt_id, s.question_id, s.mark, s.flagged, q.marks FROM ai_suggestions s JOIN attempts a ON a.id = s.attempt_id JOIN questions q ON q.id = s.question_id
       WHERE a.exam_id = $1 AND a.submitted_at IS NOT NULL`, [id]);
    const by = new Map(sug.map((s) => [`${s.attempt_id}|${s.question_id}`, s]));
    const plan = items.map((it) => {
      const s = by.get(`${it.attemptId}|${it.questionId}`);
      if (!s) throw new HttpError(404, 'no_suggestion', 'There is no suggestion for one of these answers.');
      if (s.flagged && it.mark === undefined) throw new HttpError(400, 'flagged', 'This answer tried to influence the marking. Read it and give your own mark.');
      const mark = it.mark ?? Number(s.mark);
      if (mark > s.marks) throw new HttpError(400, 'too_high', `The most for this question is ${s.marks}.`);
      return { ...it, mark: Math.round(mark * 2) / 2 };
    });
    await db.tx(async (q) => {
      for (const p of plan) {
        await q(`INSERT INTO theory_marks (attempt_id, question_id, mark) VALUES ($1, $2, $3) ON CONFLICT (attempt_id, question_id) DO UPDATE SET mark = EXCLUDED.mark, marked_at = now()`, [p.attemptId, p.questionId, p.mark]);
        await q(`UPDATE ai_suggestions SET status = 'accepted' WHERE attempt_id = $1 AND question_id = $2`, [p.attemptId, p.questionId]);
      }
    });
    return { saved: plan.length };
  });
}
