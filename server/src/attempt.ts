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
export type LoadedAttempt = AttemptRow & { exam: ExamRow; session: SessionRow | null };
declare module 'fastify' { interface FastifyRequest { attempt: LoadedAttempt | null } }

export const loadSession = async (db: Db, examId: string) => (await db.query<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1', [examId]))[0] ?? null;

/** The student's secret token comes in a header. Only its hash is stored. */
export function makeNeedAttempt(db: Db) {
  return async (req: FastifyRequest) => {
    const token = String(req.headers['x-attempt-token'] ?? '');
    if (token.length < 20 || token.length > 100) throw new HttpError(401, 'sign_in', 'Sign in to the exam first.');
    const a = (await db.query<AttemptRow>('SELECT * FROM attempts WHERE token_hash = $1', [sha256(token)]))[0];
    if (!a) throw new HttpError(401, 'sign_in', 'Sign in to the exam first.');
    const exam = (await db.query<ExamRow>('SELECT * FROM exams WHERE id = $1', [a.exam_id]))[0];
    req.attempt = { ...a, exam, session: await loadSession(db, a.exam_id) };
    // Last seen is written at most every 10 seconds, so a polling hall of students does not hammer the database.
    await db.query(`UPDATE attempts SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '10 seconds'`, [a.id]);
  };
}
