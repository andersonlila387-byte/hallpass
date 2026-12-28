import type { FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import type { SessionRow } from './entry.js';
import { HttpError } from './errors.js';
import { sha256 } from './security.js';

export interface ExamRow { id: string; code: string; status: 'draft' | 'published'; title: string; course_code: string; elective_count: number; settings: Record<string, any>; departments: string[]; taken_down_at?: Date | null }
export interface AttemptRow {
  id: string; exam_id: string; student_key: string; matric: string; reg: string; name: string; department: string; level: string; carryover: boolean;
  status: 'pending' | 'in' | 'rejected'; reason: string; flags: string[]; device_id: string; entered_at: Date | null; pin_tries: number; pin_locked_until: Date | null;
  left_count: number; offline_count: number; progress: { marked?: string[]; visited?: string[] }; submitted_at: Date | null; submit_kind: 'manual' | 'auto' | null;
  receipt: string | null; score_got: number | null; score_of: number | null;
}
/** What every student request needs. The question lists (progress) and the long exam texts are left out: this is read thousands of times per exam. */
export type LoadedAttempt = Omit<AttemptRow, 'progress'> & { exam: Omit<ExamRow, 'departments'>; session: SessionRow | null };
declare module 'fastify' { interface FastifyRequest { attempt: LoadedAttempt | null } }

export const loadSession = async (db: Db, examId: string) => (await db.query<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1', [examId]))[0] ?? null;

/**
 * Request limits are counted per student once their token has been checked, because a mobile network puts many phones behind one address.
 * A token we have not seen yet still counts against its address, so made-up tokens gain nothing.
 */
const known = new Set<string>();
export function limitKey(req: FastifyRequest): string {
  const token = req.headers['x-attempt-token'];
  if (typeof token === 'string' && req.url.startsWith('/v1/attempt/')) {
    const hash = sha256(token);
    if (known.has(hash)) return `attempt:${hash}`;
  }
  return req.ip;
}

/** The student's secret token comes in a header. Only its hash is stored. */
export function makeNeedAttempt(db: Db) {
  return async (req: FastifyRequest) => {
    const token = String(req.headers['x-attempt-token'] ?? '');
    if (token.length < 20 || token.length > 100) throw new HttpError(401, 'sign_in', 'Sign in to the exam first.');
    const hash = sha256(token);
    const a = (await db.query<Omit<AttemptRow, 'progress'>>(
      `SELECT id, exam_id, student_key, matric, reg, name, department, level, carryover, status, reason, flags, device_id, entered_at, pin_tries, pin_locked_until,
              left_count, offline_count, submitted_at, submit_kind, receipt, score_got, score_of FROM attempts WHERE token_hash = $1`, [hash]))[0];
    if (!a) { known.delete(hash); throw new HttpError(401, 'sign_in', 'Sign in to the exam first.'); }
    if (known.size > 50_000) known.clear();
    known.add(hash);
    const exam = (await db.query<Omit<ExamRow, 'departments'>>(
      `SELECT id, code, status, title, course_code, elective_count, settings - 'instructions' AS settings, taken_down_at FROM exams WHERE id = $1`, [a.exam_id]))[0];
    req.attempt = { ...a, exam, session: await loadSession(db, a.exam_id) };
    // Last seen is written at most every 10 seconds, so a polling hall of students does not hammer the database.
    await db.query(`UPDATE attempts SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '10 seconds'`, [a.id]);
  };
}
