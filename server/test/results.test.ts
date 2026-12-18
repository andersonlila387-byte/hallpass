import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLimiter } from '../src/entry.js';
import { maxMarks } from '../src/results.js';
import { client, goodPassword, makeApp, origin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let lec: ReturnType<typeof client>, other: ReturnType<typeof client>;
beforeAll(async () => {
  t = await makeApp();
  await client(t.app).post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
  lec = client(t.app); other = client(t.app);
  await lec.post('/v1/auth/signup', { name: 'Dr Alpha', email: 'alpha@t.example', password: goodPassword });
  await other.post('/v1/auth/signup', { name: 'Dr Beta', email: 'beta@t.example', password: goodPassword });
  await t.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email IN ('alpha@t.example', 'beta@t.example')`);
});
beforeEach(() => resetLimiter());
afterAll(() => t.close());

const items = [
  { type: 'objective', text: 'Which is FIFO?', options: ['Stack', 'Queue', 'Tree'], correct: 1, marks: 2 },
  { type: 'truefalse', text: 'A stack is LIFO.', options: ['True', 'False'], correct: 0, marks: 2 },
  { type: 'theory', text: 'Explain a stack.', answer: 'LIFO', marks: 6, format: 'essay' },
];
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
let n = 0;
async function exam(settings: object = {}) {
  const e = (await lec.post('/v1/exams', { settings: { title: 'T', code: 'csc 1', date: '2026-12-20', time: '09:00', minutes: '60', mode: 'remote', eligibility: 'open', passMark: '50', ...settings }, items, publish: true })).body.exam;
  await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
  return e;
}
/** Signs a student in and submits the answers named by question text. */
async function submit(code: string, name: string, answers: Record<string, string>) {
  const s = (await call('POST', `/v1/exams/by-code/${code}/signin`, { name, id: `CSC/21/${String(++n).padStart(3, '0')}`, department: 'CS', level: '200' })).body;
  const qs = (await call('POST', '/v1/attempt/enter', {}, s.token)).body.questions;
  const byId: Record<string, string> = {};
  for (const [text, v] of Object.entries(answers)) byId[qs.find((q: any) => q.text === text).id] = v;
  await call('POST', '/v1/attempt/submit', { answers: byId }, s.token);
  return (await t.db.query<any>(`SELECT id FROM attempts WHERE token_hash IS NOT NULL AND name = $1 ORDER BY created_at DESC LIMIT 1`, [name]))[0].id as string;
}
const results = async (id: string) => (await lec.get(`/v1/exams/${id}/results`)).body;
const theoryId = (r: any) => r.questions.find((q: any) => q.type === 'theory').id;

describe('results and marking', () => {
  it('scores objective answers at once, holds theory as pending, then marks it', async () => {
    const e = await exam();
    const a = await submit(e.code, 'Ada One', { 'Which is FIFO?': '1', 'A stack is LIFO.': '0', 'Explain a stack.': 'last in first out' });
    let r = await results(e.id);
    expect(r.exam).toMatchObject({ max: 10, passMark: 50 });
    expect(r.rows[0]).toMatchObject({ objective: 4, theory: 0, pending: true, result: 'Theory pending', grade: '' });
    const q = theoryId(r);
    expect((await lec.put(`/v1/exams/${e.id}/marks`, { marks: [{ attemptId: a, questionId: q, mark: 5 }] })).status).toBe(200);
    r = await results(e.id);
    expect(r.rows[0]).toMatchObject({ objective: 4, theory: 5, total: 9, percent: 90, pending: false, result: 'Pass', grade: 'A' });
  });

  it('a student with no theory answer is not held up, and a wrong answer scores nothing', async () => {
    const e = await exam();
    await submit(e.code, 'Bola Two', { 'Which is FIFO?': '0' });
    const row = (await results(e.id)).rows[0];
    expect(row).toMatchObject({ objective: 0, pending: false, total: 0, result: 'Fail', grade: 'F' });
  });

  it('refuses marks above the question\'s marks, on objective questions, and for strangers', async () => {
    const e = await exam();
    const a = await submit(e.code, 'Ada One', { 'Explain a stack.': 'x' });
    const r = await results(e.id);
    const q = theoryId(r);
    const objective = r.questions.find((x: any) => x.type === 'objective').id;
    expect((await lec.put(`/v1/exams/${e.id}/marks`, { marks: [{ attemptId: a, questionId: q, mark: 7 }] })).body.error.code).toBe('too_high');
    expect((await lec.put(`/v1/exams/${e.id}/marks`, { marks: [{ attemptId: a, questionId: objective, mark: 1 }] })).body.error.code).toBe('bad_question');
    expect((await other.put(`/v1/exams/${e.id}/marks`, { marks: [{ attemptId: a, questionId: q, mark: 1 }] })).status).toBe(404);
    expect((await other.get(`/v1/exams/${e.id}/results`)).status).toBe(404);
  });

  it('applies an adjustment, capped between zero and the maximum', async () => {
    const e = await exam();
    const a = await submit(e.code, 'Ada One', { 'Which is FIFO?': '1' });
    await lec.put(`/v1/exams/${e.id}/attempts/${a}/adjustment`, { value: 100 });
    expect((await results(e.id)).rows[0]).toMatchObject({ total: 10, adjustment: 100 });
    await lec.put(`/v1/exams/${e.id}/attempts/${a}/adjustment`, { value: -100 });
    expect((await results(e.id)).rows[0].total).toBe(0);
  });

  it('a fix gives full marks to everyone, or also accepts another option, and is logged', async () => {
    const e = await exam();
    await submit(e.code, 'Ada One', { 'Which is FIFO?': '1', 'A stack is LIFO.': '1' });
    await submit(e.code, 'Bola Two', { 'Which is FIFO?': '2', 'A stack is LIFO.': '0' });
    let r = await results(e.id);
    const tf = r.questions.find((q: any) => q.text === 'A stack is LIFO.').id;
    const fifo = r.questions.find((q: any) => q.text === 'Which is FIFO?').id;
    expect((await lec.post(`/v1/exams/${e.id}/fixes`, { questionId: tf, mode: 'also', also: 1, note: 'Ambiguous wording' })).status).toBe(200);
    r = await results(e.id);
    expect(r.rows.map((x: any) => x.objective)).toEqual([4, 2]); // Ada: both right; Bola: only the true/false
    expect(r.fixes[0]).toMatchObject({ mode: 'also', also: 1, note: 'Ambiguous wording' });
    await lec.post(`/v1/exams/${e.id}/fixes`, { questionId: fifo, mode: 'bonus' });
    expect((await results(e.id)).rows.map((x: any) => x.objective)).toEqual([4, 4]);
    expect((await lec.post(`/v1/exams/${e.id}/fixes`, { questionId: fifo, mode: 'also', also: 9 })).body.error.code).toBe('bad_option');
    expect((await lec.post(`/v1/exams/${e.id}/fixes`, { questionId: theoryId(r), mode: 'bonus' })).body.error.code).toBe('bad_question');
  });

  it('lists answers for marking, hiding names when blind', async () => {
    const e = await exam();
    await submit(e.code, 'Ada One', { 'Explain a stack.': 'first answer' });
    await submit(e.code, 'Bola Two', { 'Explain a stack.': 'second answer' });
    const q = theoryId(await results(e.id));
    const open = (await lec.get(`/v1/exams/${e.id}/questions/${q}/answers`)).body;
    expect(open.question).toMatchObject({ marks: 6, modelAnswer: 'LIFO' });
    expect(open.items.map((i: any) => i.label).sort()).toEqual(['Ada One', 'Bola Two']);
    const blind = (await lec.get(`/v1/exams/${e.id}/questions/${q}/answers?blind=1`)).body;
    expect(JSON.stringify(blind.items)).not.toMatch(/Ada|Bola|CSC\/21/);
    expect(blind.items[0].label).toMatch(/^Student \d$/);
    expect((await other.get(`/v1/exams/${e.id}/questions/${q}/answers`)).status).toBe(404);
  });

  it('checks a receipt against the exam', async () => {
    const e = await exam();
    const a = await submit(e.code, 'Ada One', { 'Which is FIFO?': '1' });
    const code = (await t.db.query<any>('SELECT receipt FROM attempts WHERE id = $1', [a]))[0].receipt;
    expect((await lec.get(`/v1/exams/${e.id}/receipt/${code.toLowerCase()}`)).body).toMatchObject({ found: true, name: 'Ada One' });
    expect((await lec.get(`/v1/exams/${e.id}/receipt/0000-0000`)).body.found).toBe(false);
    expect((await lec.get(`/v1/exams/${e.id}/receipt/nonsense`)).status).toBe(400);
    expect((await other.get(`/v1/exams/${e.id}/receipt/${code}`)).status).toBe(404);
  });

  it('edits a student\'s details and deletes a result', async () => {
    const e = await exam();
    const a = await submit(e.code, 'Ada One', { 'Which is FIFO?': '1' });
    expect((await lec.patch(`/v1/exams/${e.id}/attempts/${a}`, { name: 'Ada Okafor', level: '300', carryover: true })).status).toBe(200);
    expect((await results(e.id)).rows[0]).toMatchObject({ name: 'Ada Okafor', level: '300', carryover: true });
    expect((await other.delete(`/v1/exams/${e.id}/attempts/${a}`)).status).toBe(404);
    expect((await lec.delete(`/v1/exams/${e.id}/attempts/${a}`)).status).toBe(200);
    expect((await results(e.id)).rows).toHaveLength(0);
  });

  it('keeps a grading scale per lecturer and rejects a broken one', async () => {
    expect((await lec.get('/v1/grade-scale')).body.scale).toMatchObject({ A: 70, E: 40 });
    expect((await lec.put('/v1/grade-scale', { A: 80, B: 65, C: 55, D: 45, E: 35 })).status).toBe(200);
    expect((await lec.put('/v1/grade-scale', { A: 60, B: 65, C: 55, D: 45, E: 35 })).body.error.code).toBe('bad_scale');
    const e = await exam();
    await submit(e.code, 'Ada One', { 'Which is FIFO?': '1', 'A stack is LIFO.': '0' }); // 4 of 10 = 40%
    expect((await results(e.id)).rows[0].grade).toBe('E'); // 40% is above the new E cut-off of 35
  });

  it('gives real overview numbers', async () => {
    const e = await exam();
    await submit(e.code, 'Ada One', { 'Which is FIFO?': '1', 'A stack is LIFO.': '0' });
    const o = (await lec.get('/v1/overview')).body;
    expect(o.exams).toBeGreaterThan(0);
    expect(o.perExam.find((x: any) => x.id === e.id)).toMatchObject({ submitted: 1, pending: 0, average: 40, passRate: 0 });
    expect((await other.get('/v1/overview')).body.perExam.some((x: any) => x.id === e.id)).toBe(false);
  });

  it('gives answers, marks and flags per student when detail is asked for', async () => {
    const e = await exam();
    const a = await submit(e.code, 'Ada One', { 'Which is FIFO?': '1', 'Explain a stack.': 'text' });
    const q = theoryId(await results(e.id));
    await lec.put(`/v1/exams/${e.id}/marks`, { marks: [{ attemptId: a, questionId: q, mark: 3 }] });
    const plain = (await results(e.id)).rows[0];
    expect(plain.answers).toBeUndefined();
    const d = (await lec.get(`/v1/exams/${e.id}/results?detail=1`)).body.rows[0];
    expect(d.marks).toEqual({ [q]: 3 });
    expect(d.answers[q]).toBe('text');
    expect(Array.isArray(d.flags)).toBe(true);
  });

  it('counts the best electives only', () => {
    expect(maxMarks([{ marks: 5, elective: false }, { marks: 4, elective: true }, { marks: 3, elective: true }, { marks: 2, elective: true }], 2)).toBe(12);
    expect(maxMarks([{ marks: 5, elective: false }, { marks: 4, elective: true }], 0)).toBe(9);
  });
});
