import type { Db } from './db.js';

export const GRADES = ['A', 'B', 'C', 'D', 'E'] as const;
export const standardScale: Record<string, number> = { A: 70, B: 60, C: 50, D: 45, E: 40 };
export const gradeOf = (percent: number, scale: Record<string, number>) => GRADES.find((g) => percent >= scale[g]) ?? 'F';
const round1 = (n: number) => Math.round(n * 10) / 10;

export interface ResultRow {
  id: string; name: string; studentId: string; matric: string; reg: string; department: string; level: string; carryover: boolean;
  submittedAt: Date; kind: string | null; receipt: string | null;
  objective: number; theory: number; adjustment: number; total: number; percent: number; pending: boolean; unmarked: number;
  result: 'Pass' | 'Fail' | 'Theory pending'; grade: string;
}

/** The most marks a paper can give: every required question plus the best electives, as many as the exam allows. */
export function maxMarks(qs: { marks: number; elective: boolean }[], electiveCount: number): number {
  const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
  const el = qs.filter((q) => q.elective).map((q) => q.marks).sort((a, b) => b - a);
  return sum(qs.filter((q) => !q.elective).map((q) => q.marks)) + sum(el.slice(0, electiveCount || el.length));
}

/**
 * Works out every submitted student's marks from what is stored. Nothing is cached: a new mark or a
 * fix to a question changes the next read, so the numbers cannot drift from the answers.
 */
export async function computeResults(db: Db, examId: string, scale: Record<string, number> = standardScale, detail = false) {
  const exam = (await db.query<any>('SELECT id, title, course_code, code, elective_count, settings FROM exams WHERE id = $1', [examId]))[0];
  const qs = await db.query<any>(
    `SELECT q.id, q.position, q.type, q.marks, q.elective, COALESCE(k.correct, -1) AS correct FROM questions q LEFT JOIN question_keys k ON k.question_id = q.id WHERE q.exam_id = $1 ORDER BY q.position`, [examId]);
  const fixes = await db.query<any>('SELECT * FROM question_fixes WHERE exam_id = $1 ORDER BY created_at', [examId]);
  const attempts = await db.query<any>(`SELECT * FROM attempts WHERE exam_id = $1 AND submitted_at IS NOT NULL ORDER BY submitted_at`, [examId]);
  const answers = await db.query<any>(`SELECT w.attempt_id, w.question_id, w.value FROM answers w JOIN attempts a ON a.id = w.attempt_id WHERE a.exam_id = $1`, [examId]);
  const marks = await db.query<any>(`SELECT m.attempt_id, m.question_id, m.mark FROM theory_marks m JOIN attempts a ON a.id = m.attempt_id WHERE a.exam_id = $1`, [examId]);
  const ans = new Map<string, string>(answers.map((r) => [`${r.attempt_id}|${r.question_id}`, r.value]));
  const mk = new Map<string, number>(marks.map((r) => [`${r.attempt_id}|${r.question_id}`, Number(r.mark)]));
  const max = maxMarks(qs.map((q) => ({ marks: q.marks, elective: q.elective })), exam.elective_count);
  const passMark = Number(exam.settings.passMark) || 40;

  const rows: ResultRow[] = attempts.map((a) => {
    let objective = 0, theory = 0, unmarked = 0;
    for (const q of qs) {
      const answer = ans.get(`${a.id}|${q.id}`) ?? '';
      const f = fixes.filter((x) => x.question_id === q.id);
      const bonus = f.some((x) => x.mode === 'bonus') && (!q.elective || !!answer);
      if (!answer && !bonus) continue;
      if (q.type === 'theory') {
        const given = mk.get(`${a.id}|${q.id}`);
        if (given === undefined) unmarked++; else theory += given;
      } else if (bonus || answer === String(q.correct) || f.some((x) => x.mode === 'also' && answer === String(x.also))) objective += q.marks;
    }
    const adjustment = Number(a.adjustment);
    const total = Math.min(max, Math.max(0, objective + theory + adjustment));
    const percent = max ? (total / max) * 100 : 0;
    const pending = unmarked > 0;
    return {
      id: a.id, name: a.name, studentId: a.student_key, matric: a.matric, reg: a.reg, department: a.department, level: a.level, carryover: a.carryover,
      submittedAt: a.submitted_at, kind: a.submit_kind, receipt: a.receipt,
      objective: round1(objective), theory: round1(theory), adjustment, total: round1(total), percent: round1(percent), pending, unmarked,
      result: pending ? 'Theory pending' : percent >= passMark ? 'Pass' : 'Fail',
      grade: pending ? '' : gradeOf(percent, scale),
    };
  });
  const extra = (a: any) => detail ? {
    flags: a.flags as string[],
    answers: Object.fromEntries(answers.filter((w) => w.attempt_id === a.id).map((w) => [w.question_id, w.value])),
    marks: Object.fromEntries(marks.filter((m) => m.attempt_id === a.id).map((m) => [m.question_id, Number(m.mark)])),
  } : {};
  const detailed = detail ? rows.map((r, i) => ({ ...r, ...extra(attempts[i]) })) : rows;
  return { exam: { id: exam.id, title: exam.title, courseCode: exam.course_code, code: exam.code, max, passMark }, rows: detailed as (ResultRow & { flags?: string[]; answers?: Record<string, string>; marks?: Record<string, number> })[], fixes };
}
