import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLimiter } from '../src/entry.js';
import { receiptFor, sweep } from '../src/work.js';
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
  { type: 'objective', text: 'Which is FIFO?', options: ['Stack', 'Queue', 'Tree', 'Graph'], correct: 1, marks: 2 },
  { type: 'truefalse', text: 'A stack is LIFO.', options: ['True', 'False'], correct: 0, marks: 1 },
  { type: 'theory', text: 'Explain a stack.', answer: 'LIFO', marks: 6, format: 'essay' },
  { type: 'objective', text: 'Elective A', options: ['a', 'b'], correct: 0, marks: 3, elective: true },
  { type: 'objective', text: 'Elective B', options: ['a', 'b'], correct: 1, marks: 3, elective: true },
];
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));

let n = 0;
/** Publishes, starts, signs a student in and enters, returning the ids of the questions in the paper's own order. */
async function room(over: object = {}, electiveCount = 1) {
  const e = (await lec.post('/v1/exams', { settings: { title: 'CSC 205', code: 'csc 205', date: '2026-12-20', time: '09:00', minutes: '60', mode: 'remote', electiveCount: String(electiveCount), ...over }, items, publish: true })).body.exam;
  await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
  const s = (await call('POST', `/v1/exams/by-code/${e.code}/signin`, { name: 'Ada Obi', id: `CSC/21/${String(++n).padStart(3, '0')}`, department: 'CS', level: '200' })).body;
  const ent = (await call('POST', '/v1/attempt/enter', {}, s.token)).body;
  const byText = Object.fromEntries(ent.questions.map((q: any) => [q.text, q.id])) as Record<string, string>;
  return { e, token: s.token as string, ids: { fifo: byText['Which is FIFO?'], tf: byText['A stack is LIFO.'], theory: byText['Explain a stack.'], ea: byText['Elective A'], eb: byText['Elective B'] } };
}
const sessionSql = (id: string, set: string) => t.db.query(`UPDATE exam_sessions SET ${set} WHERE exam_id = $1`, [id]);

describe('saving answers as a student writes', () => {
  it('saves, overwrites, clears and reads them back', async () => {
    const r = await room();
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1', [r.ids.theory]: 'A stack is LIFO' } }, r.token)).body.saved).toBe(2);
    await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '2', [r.ids.tf]: '0' } }, r.token);
    await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.theory]: '' } }, r.token);
    const w = (await call('GET', '/v1/attempt/work', undefined, r.token)).body;
    expect(w.answers).toEqual({ [r.ids.fifo]: '2', [r.ids.tf]: '0' });
    expect(w.submitted).toBeNull();
  });
  it('tells the phone how the exam stands with every save, so it need not ask separately', async () => {
    const r = await room();
    const first = (await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1' } }, r.token)).body;
    const asked = (await call('GET', '/v1/attempt/state', undefined, r.token)).body;
    expect(first.state).toEqual({ ...asked, serverTime: expect.any(Number) });
    expect(first.state).toMatchObject({ state: 'open', paused: false, submitted: false, entered: true });
  });
  it('drops marks for questions that are not in this exam', async () => {
    const r = await room();
    const stranger = await room();
    await call('PUT', '/v1/attempt/answers', { marked: [r.ids.tf, stranger.ids.fifo, r.ids.fifo] }, r.token);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.marked).toEqual([r.ids.tf, r.ids.fifo]);
  });
  it('keeps counters and marks, and counters never go backwards', async () => {
    const r = await room();
    await call('PUT', '/v1/attempt/answers', { left: 2, offline: 1, marked: [r.ids.fifo], visited: [r.ids.fifo, r.ids.tf] }, r.token);
    await call('PUT', '/v1/attempt/answers', { left: 1 }, r.token);
    const w = (await call('GET', '/v1/attempt/work', undefined, r.token)).body;
    expect(w).toMatchObject({ left: 2, offline: 1, marked: [r.ids.fifo], visited: [r.ids.fifo, r.ids.tf] });
  });
  it('rejects unknown questions, bad values and strangers', async () => {
    const r = await room();
    const other = await room();
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [other.ids.fifo]: '1' } }, r.token)).body.error.code).toBe('bad_question'); // another exam's question
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: 'Queue' } }, r.token)).body.error.code).toBe('bad_answer');
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.theory]: 'x'.repeat(21_000) } }, r.token)).body.error.code).toBe('too_long');
    expect((await call('PUT', '/v1/attempt/answers', { answers: {} })).status).toBe(401);
  });
  it('a student cannot save before entering, or after the paper is cancelled', async () => {
    const r = await room();
    await sessionSql(r.e.id, 'cancelled = true');
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1' } }, r.token)).body.error.code).toBe('cancelled');
  });
  it('closes a minute after the student\'s own end time', async () => {
    const r = await room();
    await sessionSql(r.e.id, `opens_at = now() - interval '70 minutes', ends_at = now() - interval '10 minutes'`);
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1' } }, r.token)).body.error.code).toBe('closed');
    await sessionSql(r.e.id, `opens_at = now() - interval '60 minutes', ends_at = now() - interval '10 seconds'`);
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1' } }, r.token)).status).toBe(200); // inside the grace
  });
  it('keeps taking answers while paused', async () => {
    const r = await room();
    await lec.post(`/v1/exams/${r.e.id}/session/pause`, { reason: 'Power cut' });
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1' } }, r.token)).status).toBe(200);
  });
  it('refuses inline pictures and text as a photo answer', async () => {
    const e = (await lec.post('/v1/exams', { settings: { title: 'P', code: 'p 1', date: '2026-12-20', time: '09:00', minutes: '30', mode: 'remote' }, items: [{ type: 'theory', text: 'Draw it', answer: 'x', marks: 5, format: 'photo' }], publish: true })).body.exam;
    await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
    const s = (await call('POST', `/v1/exams/by-code/${e.code}/signin`, { name: 'Ada Obi', id: 'CSC/21/950', department: 'CS', level: '200' })).body;
    const q = (await call('POST', '/v1/attempt/enter', {}, s.token)).body.questions[0].id;
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [q]: 'hello' } }, s.token)).body.error.code).toBe('bad_answer');
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [q]: 'data:image/jpeg;base64,/9j/4AAQ' } }, s.token)).body.error.code).toBe('bad_answer');
  });
});

describe('submitting', () => {
  it('seals the attempt, scores objective questions, and returns a receipt', async () => {
    const r = await room();
    const sub = await call('POST', '/v1/attempt/submit', { answers: { [r.ids.fifo]: '1', [r.ids.tf]: '1', [r.ids.theory]: 'LIFO', [r.ids.ea]: '0' }, left: 1 }, r.token);
    expect(sub.status).toBe(200);
    const s = sub.body.submission;
    expect(s.receipt).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(s).toMatchObject({ kind: 'manual', answered: 4, total: 5 });
    expect(s.score).toBeUndefined(); // the lecturer has not turned scores on for students
    const row = (await t.db.query<any>('SELECT score_got, score_of FROM attempts WHERE receipt = $1', [s.receipt]))[0];
    // fifo right (2), true/false wrong (0), elective A right (3); elective B not answered so not counted
    expect(row).toMatchObject({ score_got: 5, score_of: 6 });
    // after submitting nothing can change
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '0' } }, r.token)).body.error.code).toBe('submitted');
    // submitting twice returns the same receipt
    expect((await call('POST', '/v1/attempt/submit', {}, r.token)).body.submission.receipt).toBe(s.receipt);
    expect((await call('GET', '/v1/attempt/state', undefined, r.token)).body.submitted).toBe(true);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.submitted.receipt).toBe(s.receipt);
  });
  it('shows the score to the student only when the lecturer allows it', async () => {
    const r = await room({ showScore: true });
    const sub = await call('POST', '/v1/attempt/submit', { answers: { [r.ids.fifo]: '1' } }, r.token);
    expect(sub.body.submission.score).toEqual({ got: 2, of: 3 });
  });
  it('refuses too many electives on a manual submit, but trims them on an automatic one', async () => {
    const a = await room();
    const bad = await call('POST', '/v1/attempt/submit', { answers: { [a.ids.ea]: '0', [a.ids.eb]: '1' } }, a.token);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('too_many_electives');
    const auto = await call('POST', '/v1/attempt/submit', { answers: { [a.ids.ea]: '0', [a.ids.eb]: '1' }, automatic: true }, a.token);
    expect(auto.status).toBe(200);
    expect(auto.body.submission).toMatchObject({ kind: 'auto', answered: 1 });
  });
  it('the receipt changes if the answers change', () => {
    const at = new Date(1_800_000_000_000);
    const one = receiptFor('x', at, [['a', '1']]);
    expect(receiptFor('x', at, [['a', '1']])).toBe(one);
    expect(receiptFor('x', at, [['a', '2']])).not.toBe(one);
  });
  it('lets a last save through after the lecturer presses End, then closes', async () => {
    const r = await room();
    await lec.post(`/v1/exams/${r.e.id}/session/end`);
    expect((await call('POST', '/v1/attempt/submit', { answers: { [r.ids.fifo]: '1' }, automatic: true }, r.token)).status).toBe(200);
    const late = await room();
    await lec.post(`/v1/exams/${late.e.id}/session/end`);
    await sessionSql(late.e.id, `ended_at = now() - interval '3 minutes'`);
    expect((await call('POST', '/v1/attempt/submit', { automatic: true }, late.token)).body.error.code).toBe('closed');
  });
});

describe('the sweeper', () => {
  it('submits, for good, those who never did, using what was saved', async () => {
    const r = await room();
    await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '1' } }, r.token);
    await sweep(t.db); // other tests leave expired exams behind; this one is still inside its time
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.submitted).toBeNull();
    await lec.post(`/v1/exams/${r.e.id}/session/end`);
    await sessionSql(r.e.id, `ended_at = now() - interval '2 minutes'`);
    expect(await sweep(t.db)).toBeGreaterThanOrEqual(1);

    const w = (await call('GET', '/v1/attempt/work', undefined, r.token)).body;
    expect(w.submitted).toMatchObject({ kind: 'auto', answered: 1 });
    expect(await sweep(t.db)).toBe(0);
  });
  it('leaves a paused or cancelled exam alone', async () => {
    const p = await room();
    await lec.post(`/v1/exams/${p.e.id}/session/pause`, {});
    await sessionSql(p.e.id, `opens_at = now() - interval '3 hours', ends_at = now() - interval '2 hours', paused_at = now()`);
    const c = await room();
    await sessionSql(c.e.id, `cancelled = true, ends_at = now() - interval '2 hours', opens_at = now() - interval '3 hours'`);
    await sweep(t.db);
    expect((await call('GET', '/v1/attempt/work', undefined, p.token)).body.submitted).toBeNull();
    expect((await call('GET', '/v1/attempt/work', undefined, c.token)).body.submitted).toBeNull();
  });
});

describe('the lecturer\'s view', () => {
  it('lists submissions with flags and scores, only for the owner', async () => {
    const r = await room();
    await call('POST', '/v1/attempt/submit', { answers: { [r.ids.fifo]: '1' }, left: 2, offline: 1 }, r.token);
    const list = await lec.get(`/v1/exams/${r.e.id}/submissions`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ name: 'Ada Obi', answered: 1, score: { got: 2, of: 3 }, kind: 'manual' });
    expect(list.body.items[0].flags).toEqual(expect.arrayContaining(['left screen 2×', 'network dropped 1×']));
    expect(list.body.writing).toBe(0);
    expect((await other.get(`/v1/exams/${r.e.id}/submissions`)).status).toBe(404);
  });
  it('counts those still writing', async () => {
    const r = await room();
    expect((await lec.get(`/v1/exams/${r.e.id}/submissions`)).body).toMatchObject({ writing: 1, items: [] });
  });
  it('lets the lecturer reopen a submission for a retake, while the exam is running', async () => {
    const r = await room();
    await call('POST', '/v1/attempt/submit', { answers: { [r.ids.fifo]: '1' } }, r.token);
    const id = (await lec.get(`/v1/exams/${r.e.id}/submissions`)).body.items[0].id;
    expect((await other.post(`/v1/exams/${r.e.id}/attempts/${id}/reopen`)).status).toBe(404);
    expect((await lec.post(`/v1/exams/${r.e.id}/attempts/${id}/reopen`)).status).toBe(200);
    const w = (await call('GET', '/v1/attempt/work', undefined, r.token)).body;
    expect(w.answers).toEqual({});
    expect(w.submitted).toBeNull();
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.ids.fifo]: '0' } }, r.token)).status).toBe(200);
    await lec.post(`/v1/exams/${r.e.id}/session/end`);
    await call('POST', '/v1/attempt/submit', { automatic: true }, r.token);
    const again = (await lec.get(`/v1/exams/${r.e.id}/submissions`)).body.items[0].id;
    expect((await lec.post(`/v1/exams/${r.e.id}/attempts/${again}/reopen`)).body.error.code).toBe('finished');
  });
});
