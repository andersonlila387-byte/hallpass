// The question bank. The server holds the real copy; this file keeps a copy in the browser so pages can read it quickly.
import { get, set, type Question } from './store';
import { api } from './api';

export interface BankQuestion extends Question {
  id: string;
  course: string; // e.g. "CSC 205"
  topic: string;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  at: number;
}

export const bankKey = 'hallpass.bank';
export const loadBank = () => get<BankQuestion[]>(bankKey, []);
const cache = (list: BankQuestion[]) => set(bankKey, list);
export const typeName = { objective: 'Objective', truefalse: 'True or false', theory: 'Theory' } as const;

/** What the correct answer is, in a few words. */
export function answerOf(q: Question): string {
  if (q.type === 'theory') return q.answer ? 'Marking points' : 'None set';
  if (q.correct < 0) return 'Not set';
  return q.type === 'truefalse' ? (q.correct === 0 ? 'True' : 'False') : `Option ${'ABCD'[q.correct]}`;
}

const wire = (q: Question) => ({ type: q.type, text: q.text, image: q.image, options: q.options, correct: q.correct, answer: q.answer, rubric: q.rubric ?? '', format: q.format, marks: Math.max(0, Math.round(q.marks)), elective: false });

/** Loads the bank from the server and keeps the copy. */
export async function refreshBank(): Promise<BankQuestion[]> {
  const { items } = await api<{ items: BankQuestion[] }>('GET', '/v1/bank');
  cache(items);
  return items;
}

/** Saves questions from an exam. A question that is already in the bank for that course is not added twice. */
export async function addToBank(questions: Question[], course: string, topic = ''): Promise<{ added: number; skipped: number }> {
  const r = await api<{ added: number; skipped: number }>('POST', '/v1/bank', { course, topic, questions: questions.map(wire) });
  await refreshBank();
  return r;
}

/** Adds or edits one question from the Question bank page. */
export async function saveBankQuestion(q: BankQuestion, editing: boolean): Promise<BankQuestion[]> {
  if (editing) await api('PATCH', `/v1/bank/${q.id}`, { course: q.course, topic: q.topic, difficulty: q.difficulty, question: wire(q) });
  else await api('POST', '/v1/bank', { course: q.course, topic: q.topic, difficulty: q.difficulty, questions: [wire(q)] });
  return refreshBank();
}

export async function removeFromBank(ids: string[]): Promise<BankQuestion[]> {
  await api('POST', '/v1/bank/delete', { ids });
  return refreshBank();
}

/** Used once, to move a bank that only existed in this browser up to the server. */
export const legacyBank = (): BankQuestion[] => loadBank().filter((q) => !/^[0-9a-f]{8}-/i.test(q.id));
export { wire as bankWire };
