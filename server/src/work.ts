import { createHash } from 'node:crypto';
import type { Db, Query } from './db.js';
import { endMs, personalEndMs, stateOf } from './entry.js';
import { HttpError } from './errors.js';
import type { AttemptRow, ExamRow } from './attempt.js';
import type { SessionRow } from './entry.js';
import { idOfRef } from './files.js';

/** Writes arrive up to this long after the end, so a slow network does not cost anyone their last answers. */
export const GRACE_MS = 60_000;
const MAX_ANSWERS_PER_SAVE = 200;
const MAX_TEXT = 20_000;

export interface QRow { id: string; type: 'objective' | 'truefalse' | 'theory'; marks: number; elective: boolean; format: string; correct: number }

/** The exam's questions, or only the ones named in `only` (a save carries one or two). */
export const examQuestions = (db: { query: Query }, examId: string, only: string[] | null = null) => db.query<QRow>(
  `SELECT q.id, q.type, q.marks, q.elective, q.format, COALESCE(k.correct, -1) AS correct
   FROM questions q LEFT JOIN question_keys k ON k.question_id = q.id WHERE q.exam_id = $1 AND ($2::text[] IS NULL OR q.id::text = ANY($2::text[])) ORDER BY q.position`, [examId, only]);

/** When this student's writing stops counting: the lecturer pressing End, or their own end time. */
export function closeMs(s: SessionRow, settings: Record<string, any>, a: Pick<AttemptRow, 'student_key' | 'matric' | 'reg'>, now = Date.now()): number {
  return s.ended_at ? s.ended_at.getTime() : personalEndMs(s, settings, [a.student_key, a.matric, a.reg], now);
}

/** Throws unless this student may still save or submit right now. */
export function assertWritable(a: Omit<AttemptRow, 'progress'>, exam: Pick<ExamRow, 'settings'>, s: SessionRow | null, now = Date.now()) {
  if (a.status !== 'in' || !a.entered_at) throw new HttpError(403, 'not_entered', 'Enter the exam first.');
  if (a.submitted_at) throw new HttpError(409, 'submitted', 'Your exam has already been submitted.');
  const run = stateOf(s, now);
  if (!s || run === 'waiting' || run === 'countdown') throw new HttpError(409, 'not_open', 'The exam has not opened yet.');
  if (run === 'cancelled') throw new HttpError(409, 'cancelled', 'This exam was cancelled by your lecturer.');
  if (now > closeMs(s, exam.settings, a, now) + GRACE_MS && run !== 'paused') throw new HttpError(409, 'closed', 'The time for this exam is over.');
}

/** Checks the question ids and the values. Empty text means "cleared". */
export function cleanAnswers(raw: Record<string, unknown>, qs: QRow[]): Map<string, string> {
  const byId = new Map(qs.map((q) => [q.id, q]));
  const out = new Map<string, string>();
  const keys = Object.keys(raw);
  if (keys.length > MAX_ANSWERS_PER_SAVE) throw new HttpError(400, 'too_many', 'Too many answers in one save.');
  for (const id of keys) {
    const q = byId.get(id);
    if (!q) throw new HttpError(400, 'bad_question', 'One of the answers is for a question that is not in this exam.');
    const v = raw[id];
    if (typeof v !== 'string') throw new HttpError(400, 'bad_answer', 'Answers must be text.');
    if (q.type !== 'theory' && v !== '' && !/^\d{1,2}$/.test(v)) throw new HttpError(400, 'bad_answer', 'Choose one of the options.');
    if (q.type === 'theory' && q.format !== 'photo' && v.length > MAX_TEXT) throw new HttpError(400, 'too_long', 'That answer is too long.');
    // A photo answer is a reference to an uploaded file, never the picture itself.
    if (q.type === 'theory' && q.format === 'photo' && v && !idOfRef(v)) throw new HttpError(400, 'bad_answer', 'Upload the photo first, then save the answer.');
    out.set(id, v);
  }
  return out;
}

type Q = Query;

export async function writeAnswers(q: Q, attemptId: string, answers: Map<string, string>) {
  for (const [qid, v] of answers) {
    if (v === '') await q('DELETE FROM answers WHERE attempt_id = $1 AND question_id = $2', [attemptId, qid]);
    else await q(`INSERT INTO answers (attempt_id, question_id, value) VALUES ($1, $2, $3)
                  ON CONFLICT (attempt_id, question_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [attemptId, qid, v]);
  }
}

export interface Counters { left?: number; offline?: number; marked?: string[]; visited?: string[] }
export async function writeCounters(q: Q, attemptId: string, c: Counters) {
  // Only ids of questions in this exam are kept, in the order they were sent.
  const keep = (n: number) => `(SELECT COALESCE(jsonb_agg(x.id ORDER BY u.ord), '[]'::jsonb) FROM unnest($${n}::text[]) WITH ORDINALITY u(id, ord) JOIN questions x ON x.id::text = u.id AND x.exam_id = attempts.exam_id)`;
  await q(
    `UPDATE attempts SET left_count = GREATEST(left_count, $2), offline_count = GREATEST(offline_count, $3),
       progress = CASE WHEN $4::boolean THEN jsonb_build_object('marked', ${keep(5)}, 'visited', ${keep(6)}) ELSE progress END WHERE id = $1`,
    [attemptId, Math.min(1000, Math.max(0, Math.floor(c.left ?? 0))), Math.min(1000, Math.max(0, Math.floor(c.offline ?? 0))),
     c.marked !== undefined || c.visited !== undefined, (c.marked ?? []).slice(0, 500), (c.visited ?? []).slice(0, 500)]);
}

/** A short code made from what was submitted, so a printed receipt can be checked against the server later. */
export function receiptFor(attemptId: string, at: Date, answers: [string, string][]): string {
  const h = createHash('sha256').update(`${attemptId}|${at.getTime()}|${JSON.stringify([...answers].sort(([a], [b]) => (a < b ? -1 : 1)))}`).digest('hex').toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4, 8)}`;
}

export interface SubmitResult { submittedAt: Date; kind: 'manual' | 'auto'; receipt: string; answered: number; total: number; got: number | null; of: number | null; already: boolean }

/** Seals the attempt. Safe to call twice: the second call returns the first record. */
export async function submitAttempt(db: Db, attemptId: string, opts: { automatic: boolean; answers?: Map<string, string>; counters?: Counters }): Promise<SubmitResult> {
  return db.tx(async (q) => {
    const a = (await q<AttemptRow & { elective_count: number }>(
      'SELECT a.*, e.elective_count FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE a.id = $1 FOR UPDATE OF a', [attemptId]))[0];
    const qs = await examQuestions({ query: q }, a.exam_id);
    const total = qs.length;
    if (a.submitted_at) {
      const n = Number((await q<{ n: string }>('SELECT count(*) AS n FROM answers WHERE attempt_id = $1', [attemptId]))[0].n);
      return { submittedAt: a.submitted_at, kind: a.submit_kind!, receipt: a.receipt!, answered: n, total, got: a.score_got, of: a.score_of, already: true };
    }
    if (opts.answers) await writeAnswers(q, attemptId, opts.answers);
    if (opts.counters) await writeCounters(q, attemptId, opts.counters);
    const saved = new Map((await q<{ question_id: string; value: string }>('SELECT question_id, value FROM answers WHERE attempt_id = $1', [attemptId])).map((r) => [r.question_id, r.value]));

    const need = a.elective_count;
    const chosen = qs.filter((x) => x.elective && saved.has(x.id));
    if (need && chosen.length > need) {
      if (!opts.automatic) throw new HttpError(400, 'too_many_electives', `You answered ${chosen.length} electives. Clear ${chosen.length - need} before submitting: only ${need} allowed.`);
      for (const x of chosen.slice(need)) { saved.delete(x.id); await q('DELETE FROM answers WHERE attempt_id = $1 AND question_id = $2', [attemptId, x.id]); }
    }

    let got = 0, of = 0;
    for (const x of qs) {
      if (x.type === 'theory' || x.correct < 0 || (x.elective && !saved.has(x.id))) continue;
      of += x.marks;
      if (saved.get(x.id) === String(x.correct)) got += x.marks;
    }
    const at = new Date();
    const receipt = receiptFor(attemptId, at, [...saved]);
    const kind = opts.automatic ? 'auto' : 'manual';
    await q('UPDATE attempts SET submitted_at = $2, submit_kind = $3, receipt = $4, score_got = $5, score_of = $6 WHERE id = $1', [attemptId, at, kind, receipt, got, of]);
    return { submittedAt: at, kind, receipt, answered: saved.size, total, got, of, already: false } as SubmitResult;
  });
}

/** Submits, for good, anyone who is still writing after their time (or the lecturer's End) plus the grace. A dead phone must not lose its answers. */
export async function sweep(db: Db, now = Date.now(), examId: string | null = null): Promise<number> {
  // Exams first: while they are still running, no student is read at all. This runs every 20 seconds during an exam.
  const open = await db.query<SessionRow & { settings: Record<string, any> }>(
    `SELECT s.*, jsonb_build_object('extraList', e.settings->'extraList', 'extraPercent', e.settings->'extraPercent') AS settings
     FROM exam_sessions s JOIN exams e ON e.id = s.exam_id
     WHERE NOT s.cancelled AND s.paused_at IS NULL AND ($1::uuid IS NULL OR s.exam_id = $1::uuid)
       AND EXISTS (SELECT 1 FROM attempts a WHERE a.exam_id = s.exam_id AND a.entered_at IS NOT NULL AND a.submitted_at IS NULL AND a.status = 'in')`, [examId]);
  let n = 0;
  for (const s of open) {
    if (now <= (s.ended_at?.getTime() ?? endMs(s, now)) + GRACE_MS) continue; // extra time only ever makes it later
    const rows = await db.query<Pick<AttemptRow, 'id' | 'student_key' | 'matric' | 'reg'>>(
      `SELECT id, student_key, matric, reg FROM attempts WHERE exam_id = $1 AND entered_at IS NOT NULL AND submitted_at IS NULL AND status = 'in'`, [(s as any).exam_id]);
    for (const a of rows) if (now > closeMs(s, s.settings, a, now) + GRACE_MS) { await submitAttempt(db, a.id, { automatic: true }); n++; }
  }
  return n;
}

export function startSweeper(db: Db, log: (m: string) => void = () => {}, everyMs = 20_000) {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { const n = await sweep(db); if (n) log(`Auto-submitted ${n} unfinished exam${n === 1 ? '' : 's'}`); } catch (e) { log(`Sweep failed: ${(e as Error).message}`); } finally { busy = false; }
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}
export { endMs };

/** A photo answer must point at a file this same attempt uploaded for this same question. */
export async function checkPhotoRefs(db: { query: Query }, attemptId: string, answers: Map<string, string>) {
  for (const [qid, v] of answers) {
    const id = idOfRef(v);
    if (!id) continue;
    const ok = await db.query('SELECT 1 FROM files WHERE id = $1 AND attempt_id = $2 AND question_id = $3', [id, attemptId, qid]);
    if (!ok.length) throw new HttpError(400, 'bad_answer', 'That photo was not found. Upload it again.');
  }
}
