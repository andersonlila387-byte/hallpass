// Loads results for exams that run on the server, in the same shape the Results and Grade sheets pages already use.
import { api } from './api';
import { cached, isUuid } from './exams-api';
import { findExam, type Submission } from './store';

export interface ServerFix { q: number; mode: 'bonus' | 'also'; also?: number; note: string; at: number }
export interface ServerCtx {
  id: string; exam: any; items: any[]; marks: Record<string, Record<string, number>>; fixes: ServerFix[];
  max: number; passMark: number; subs: Submission[]; qids: string[];
}
/** The server's own id for a submission, kept beside it so edits and deletes can name the attempt. */
export const attemptId = (s: Submission): string => (s as any).sid;
/** The server's figures for one student, used where this page does not redo the sums. */
export const serverRow = (s: Submission): { objective: number; theory: number; adjustment: number; total: number; pending: boolean } => (s as any).srv;

export async function loadServerResults(): Promise<Map<string, ServerCtx>> {
  const out = new Map<string, ServerCtx>();
  const ids = cached().map((e) => e.id).filter(isUuid);
  await Promise.all(ids.map(async (id) => {
    try {
      const r = await api<any>('GET', `/v1/exams/${id}/results?detail=1`);
      if (!r.rows.length) return;
      const exam = findExam(id);
      if (!exam) return;
      const qs = [...r.questions].sort((a: any, b: any) => a.number - b.number);
      const qids: string[] = qs.map((q: any) => q.id);
      const index = new Map(qids.map((q, i) => [q, i]));
      const marks: ServerCtx['marks'] = {};
      const subs: Submission[] = r.rows.map((row: any) => {
        const key = row.matric || row.reg;
        const m: Record<string, number> = {};
        for (const [q, v] of Object.entries(row.marks ?? {})) if (index.has(q)) m[String(index.get(q))] = v as number;
        if (row.adjustment) m.adj = row.adjustment;
        marks[key] = m;
        const answers: Record<string, string> = {};
        for (const [q, v] of Object.entries(row.answers ?? {})) if (index.has(q)) answers[String(index.get(q))] = v as string;
        return Object.assign({
          name: row.name, matric: row.matric, reg: row.reg, department: row.department, level: row.level, carryover: row.carryover,
          answers, at: Date.parse(row.submittedAt), flags: row.flags ?? [],
        } as Submission, { sid: row.id, srv: { objective: row.objective, theory: row.theory, adjustment: row.adjustment, total: row.total, pending: row.pending } });
      });
      const fixes: ServerFix[] = r.fixes.filter((f: any) => index.has(f.questionId)).map((f: any) => ({ q: index.get(f.questionId)!, mode: f.mode, also: f.also ?? undefined, note: f.note, at: Date.parse(f.at) }));
      out.set(id, { id, exam, items: exam.items, marks, fixes, max: r.exam.max, passMark: r.exam.passMark, subs, qids });
    } catch { /* offline or not allowed: leave this exam out */ }
  }));
  return out;
}
