import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { Db } from './db.js';
import { assertOwnImages } from './files.js';

// No I, L, O, 0 or 1: they get mixed up when read out loud.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newCode = () => Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

export const questionSchema = z.object({
  id: z.string().uuid().optional(),
  type: z.enum(['objective', 'truefalse', 'theory']),
  text: z.string().max(5000).default(''),
  image: z.string().max(60).default(''), // empty, or file:<id> from PUT /v1/images
  options: z.array(z.string().max(1000)).max(8).default([]),
  correct: z.number().int().min(-1).max(7).default(-1),
  answer: z.string().max(5000).default(''),
  rubric: z.string().max(3000).default(''),
  format: z.enum(['short', 'essay', 'number', 'photo']).default('short'),
  marks: z.number().int().min(0).max(1000).default(1),
  elective: z.boolean().default(false),
});
export type QuestionInput = z.infer<typeof questionSchema>;

export const studentSchema = z.object({
  matric: z.string().max(40).default(''), reg: z.string().max(40).default(''), name: z.string().max(150).default(''),
  department: z.string().max(100).default(''), level: z.string().max(10).default(''),
});

const setting = z.union([z.string().max(2000), z.boolean(), z.number()]);
export const examBodySchema = z.object({
  settings: z.record(z.string().max(40), setting).default({}),
  departments: z.array(z.string().max(100)).max(100).default([]),
  items: z.array(questionSchema).max(300).default([]),
  list: z.array(studentSchema).max(20000).default([]),
});
export type ExamBody = z.infer<typeof examBodySchema>;

/** What must be true before an exam can be published. Same rules as the Create exam page, checked again here. */
export function publishProblems(settings: Record<string, string | boolean | number>, items: QuestionInput[]): string[] {
  const out: string[] = [];
  const s = (k: string) => String(settings[k] ?? '').trim();
  if (!s('title')) out.push('Give the exam a title.');
  if (!s('code')) out.push('Enter the course code.');
  if (!s('date')) out.push('Choose the exam date.');
  if (!s('time')) out.push('Choose the start time.');
  if (!(Number(settings.minutes) >= 1)) out.push('Enter how many minutes the exam lasts.');
  if (!items.length) out.push('Add at least one question.');
  const electives = items.filter((q) => q.elective).length;
  const need = Number(settings.electiveCount);
  if (electives && !(need >= 1 && need <= electives)) out.push(`Electives to answer must be between 1 and ${electives}.`);
  items.forEach((q, i) => {
    const n = `Question ${i + 1}`;
    if (!q.text.trim() && !q.image) out.push(`${n}: type the question or upload a picture of it.`);
    if (q.marks < 1) out.push(`${n}: give it at least 1 mark.`);
    if (q.type === 'objective' && q.options.filter((o) => o.trim()).length < 2) out.push(`${n}: enter at least two options.`);
    if (q.type !== 'theory' && (q.correct < 0 || !q.options[q.correct]?.trim())) out.push(`${n}: select the correct answer.`);
    if (q.type === 'theory' && !q.answer.trim()) out.push(`${n}: enter the correct answer or marking points.`);
    if (q.type === 'theory' && q.rubric.trim()) {
      const sum = q.rubric.split('\n').reduce((t, l) => t + (Number(l.match(/(\d+(?:\.\d+)?)\s*$/)?.[1]) || 0), 0);
      if (sum !== q.marks) out.push(`${n}: the rubric adds up to ${sum} but the question is ${q.marks} marks.`);
    }
  });
  return out;
}

interface Row { id: string; code: string; status: 'draft' | 'published'; title: string; course_code: string; elective_count: number; ai_marking: boolean; settings: Record<string, any>; departments: string[]; created_at: Date; updated_at: Date; published_at: Date | null; taken_down_at?: Date | null; taken_down_reason?: string }

const summary = (e: Row, questions: number, students: number) => ({
  id: e.id, code: e.code, status: e.status, title: e.title, courseCode: e.course_code, questions, students,
  settings: e.settings, createdAt: e.created_at, updatedAt: e.updated_at, publishedAt: e.published_at,
  takenDown: e.taken_down_at ? e.taken_down_reason || 'No reason given' : null,
});

export async function listExams(db: Db, owner: string) {
  const rows = await db.query<Row & { questions: string; students: string }>(
    `SELECT e.*, (SELECT count(*) FROM questions q WHERE q.exam_id = e.id) AS questions, (SELECT count(*) FROM class_list c WHERE c.exam_id = e.id) AS students
     FROM exams e WHERE e.owner_id = $1 ORDER BY e.updated_at DESC`, [owner]);
  return rows.map((r) => summary(r, Number(r.questions), Number(r.students)));
}

/** The whole exam for its owner, answer keys included. Students never get this. */
export async function getExam(db: Db, owner: string, id: string) {
  const e = (await db.query<Row>('SELECT * FROM exams WHERE id = $1 AND owner_id = $2', [id, owner]))[0];
  if (!e) return null;
  const qs = await db.query<any>(
    `SELECT q.*, k.correct, k.model_answer FROM questions q LEFT JOIN question_keys k ON k.question_id = q.id WHERE q.exam_id = $1 ORDER BY q.position`, [id]);
  const list = await db.query<any>('SELECT matric, reg, name, department, level FROM class_list WHERE exam_id = $1 ORDER BY position', [id]);
  return {
    ...summary(e, qs.length, list.length), departments: e.departments, aiMarking: e.ai_marking, electiveCount: e.elective_count,
    items: qs.map((q) => ({ id: q.id, type: q.type, text: q.text, image: q.image, options: q.options, correct: q.correct ?? -1, answer: q.model_answer ?? '', rubric: q.rubric, format: q.format, marks: q.marks, elective: q.elective })),
    list,
  };
}

/** Questions as a student sees them: no keys, no model answers, no rubric. */
export async function questionsForStudent(db: Db, examId: string) {
  return db.query<{ id: string; type: string; text: string; image: string; options: string[]; format: string; marks: number; elective: boolean }>(
    'SELECT id, type, text, image, options, format, marks, elective FROM questions WHERE exam_id = $1 ORDER BY position', [examId]);
}

/** Writes the settings, questions and class list. Questions keep their ids when the client sends them back, so later answers still match. */
export async function saveExam(db: Db, owner: string, id: string | null, body: ExamBody, status: 'draft' | 'published') {
  return db.tx(async (q) => {
    await assertOwnImages({ query: q }, owner, body.items.map((i) => i.image));
    const s = body.settings;
    const cols = [String(s.title ?? '').trim().slice(0, 200), String(s.code ?? '').trim().toUpperCase().slice(0, 40), Math.max(0, Number(s.electiveCount) || 0), !!s.aiMarking];
    let examId = id;
    if (!examId) {
      let code = newCode();
      // A taken code is checked first: a failed insert would abort the whole transaction.
      for (let tries = 0; (await q('SELECT 1 FROM exams WHERE code = $1', [code])).length; tries++) { if (tries > 20) throw new Error('no free exam code'); code = newCode(); }
      examId = (await q<{ id: string }>(
        `INSERT INTO exams (owner_id, code, status, title, course_code, elective_count, ai_marking, settings, departments, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, CASE WHEN $3 = 'published' THEN now() END) RETURNING id`,
        [owner, code, status, cols[0], cols[1], cols[2], cols[3], JSON.stringify(s), JSON.stringify(body.departments)]))[0].id;
    } else {
      await q(
        `UPDATE exams SET status = $2, title = $3, course_code = $4, elective_count = $5, ai_marking = $6, settings = $7::jsonb, departments = $8::jsonb,
           updated_at = now(), published_at = CASE WHEN $2 = 'published' THEN COALESCE(published_at, now()) ELSE NULL END WHERE id = $1`,
        [examId, status, cols[0], cols[1], cols[2], cols[3], JSON.stringify(s), JSON.stringify(body.departments)]);
    }
    // Questions: update the ones sent back with their id, add new ones, remove the rest.
    const existing = new Set((await q<{ id: string }>('SELECT id FROM questions WHERE exam_id = $1', [examId])).map((r) => r.id));
    const keep = new Set<string>();
    for (const [i, it] of body.items.entries()) {
      let qid = it.id && existing.has(it.id) ? it.id : null;
      const vals = [i, it.type, it.text, it.image, JSON.stringify(it.options), it.format, it.rubric, it.marks, it.elective];
      if (qid) {
        await q('UPDATE questions SET position=$2, type=$3, text=$4, image=$5, options=$6::jsonb, format=$7, rubric=$8, marks=$9, elective=$10 WHERE id=$1', [qid, ...vals]);
      } else {
        qid = (await q<{ id: string }>(
          'INSERT INTO questions (exam_id, position, type, text, image, options, format, rubric, marks, elective) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10) RETURNING id', [examId, ...vals]))[0].id;
      }
      keep.add(qid);
      await q('INSERT INTO question_keys (question_id, correct, model_answer) VALUES ($1,$2,$3) ON CONFLICT (question_id) DO UPDATE SET correct = EXCLUDED.correct, model_answer = EXCLUDED.model_answer', [qid, it.correct, it.answer]);
    }
    const drop = [...existing].filter((x) => !keep.has(x));
    if (drop.length) await q('DELETE FROM questions WHERE id = ANY($1::uuid[])', [drop]);
    await q('DELETE FROM class_list WHERE exam_id = $1', [examId]);
    for (let i = 0; i < body.list.length; i += 500) {
      const chunk = body.list.slice(i, i + 500);
      const params: unknown[] = [examId];
      const rows = chunk.map((s2, j) => { const b = params.length; params.push(i + j, s2.matric, s2.reg, s2.name, s2.department, s2.level); return `($1, $${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`; });
      await q(`INSERT INTO class_list (exam_id, position, matric, reg, name, department, level) VALUES ${rows.join(',')}`, params);
    }
    return examId!;
  });
}
