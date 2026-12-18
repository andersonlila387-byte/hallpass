import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { questionsForStudent } from '../src/exams.js';
import { client, goodPassword, makeApp } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let a: ReturnType<typeof client>, b: ReturnType<typeof client>, admin: ReturnType<typeof client>;
beforeAll(async () => {
  t = await makeApp();
  admin = client(t.app);
  await admin.post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
  a = client(t.app); b = client(t.app);
  await a.post('/v1/auth/signup', { name: 'Dr Alpha', email: 'alpha@t.example', password: goodPassword });
  await b.post('/v1/auth/signup', { name: 'Dr Beta', email: 'beta@t.example', password: goodPassword });
});
afterAll(() => t.close());

const settings = (over: object = {}) => ({ title: 'CSC 205 Test', code: 'csc 205', date: '2026-12-20', time: '09:00', minutes: '60', students: '40', electiveCount: '1', ...over });
const mcq = (over: object = {}) => ({ type: 'objective', text: 'Which is FIFO?', options: ['Stack', 'Queue', 'Tree', 'Graph'], correct: 1, marks: 2, ...over });
const theory = (over: object = {}) => ({ type: 'theory', text: 'Explain a stack.', answer: 'LIFO with an example', marks: 6, elective: true, ...over });
const body = (over: object = {}) => ({ settings: settings(), items: [mcq(), theory()], ...over });

describe('saving exams', () => {
  it('saves a draft with questions, keys and a class list, and reads it back', async () => {
    const r = await a.post('/v1/exams', body({ list: [{ matric: 'CSC/21/001', name: 'Ada Obi', department: 'Computer Science', level: '200' }, { reg: '2021/123', name: 'Tunde Bello' }] }));
    expect(r.status).toBe(201);
    const e = r.body.exam;
    expect(e.status).toBe('draft');
    expect(e.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/);
    expect(e.items).toHaveLength(2);
    expect(e.items[0]).toMatchObject({ type: 'objective', correct: 1, marks: 2 });
    expect(e.items[1].answer).toBe('LIFO with an example');
    expect(e.list).toHaveLength(2);
    expect(e.courseCode).toBe('CSC 205');
    const again = await a.get(`/v1/exams/${e.id}`);
    expect(again.body.exam.items.map((q: any) => q.text)).toEqual(['Which is FIFO?', 'Explain a stack.']);
  });

  it('allows an incomplete draft but refuses to publish it, and says what is missing', async () => {
    expect((await a.post('/v1/exams', { settings: { title: 'Half done' }, items: [] })).status).toBe(201);
    const r = await a.post('/v1/exams', { settings: { title: 'Half done' }, items: [], publish: true });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('not_ready');
    expect(r.body.error.problems).toEqual(expect.arrayContaining(['Enter the course code.', 'Add at least one question.']));
  });

  it('checks the questions when publishing', async () => {
    const bad = body({ publish: true, items: [mcq({ correct: -1 }), theory({ rubric: 'Definition: 2\nExample: 2' }), mcq({ options: ['Only one'] })] });
    const r = await a.post('/v1/exams', bad);
    expect(r.status).toBe(400);
    const p: string[] = r.body.error.problems;
    expect(p.some((x) => /Question 1: select the correct answer/.test(x))).toBe(true);
    expect(p.some((x) => /Question 2: the rubric adds up to 4 but the question is 6 marks/.test(x))).toBe(true);
    expect(p.some((x) => /Question 3: enter at least two options/.test(x))).toBe(true);
  });

  it('publishes a complete exam, and keeps it published when edited', async () => {
    const r = await a.post('/v1/exams', body({ publish: true }));
    expect(r.status).toBe(201);
    expect(r.body.exam.status).toBe('published');
    const id = r.body.exam.id;
    const edit = await a.put(`/v1/exams/${id}`, body({ settings: settings({ title: 'Renamed' }) }));
    expect(edit.body.exam.status).toBe('published');
    expect(edit.body.exam.title).toBe('Renamed');
    const broken = await a.put(`/v1/exams/${id}`, body({ items: [] }));
    expect(broken.status).toBe(400); // a live exam cannot be emptied
  });

  it('keeps question ids when they are sent back, so later answers still match', async () => {
    const e = (await a.post('/v1/exams', body())).body.exam;
    const [q1, q2] = e.items;
    const next = await a.put(`/v1/exams/${e.id}`, body({ items: [{ ...q2, marks: 8, rubric: '' }, { ...mcq({ text: 'Brand new' }) }] }));
    const items = next.body.exam.items;
    expect(items[0].id).toBe(q2.id);
    expect(items[0].marks).toBe(8);
    expect(items.map((q: any) => q.id)).not.toContain(q1.id); // dropped
    expect(items[1].text).toBe('Brand new');
    const keys = await t.db.query('SELECT count(*) AS n FROM question_keys k JOIN questions q ON q.id = k.question_id WHERE q.exam_id = $1', [e.id]);
    expect(Number((keys[0] as any).n)).toBe(2);
  });

  it('gives every exam its own code', async () => {
    const codes = new Set<string>();
    for (let i = 0; i < 6; i++) codes.add((await a.post('/v1/exams', body())).body.exam.code);
    expect(codes.size).toBe(6);
  });

  it('rejects bad input and oversized pictures', async () => {
    expect((await a.post('/v1/exams', { settings: {}, items: [{ type: 'essay', text: 'x' }] })).status).toBe(400);
    const r = await a.post('/v1/exams', { settings: {}, items: [mcq({ image: 'x'.repeat(500_000) })] });
    expect(r.status).toBe(400);
  });
});

describe('who can see what', () => {
  it('requires sign-in', async () => {
    expect((await client(t.app).get('/v1/exams')).status).toBe(401);
    expect((await client(t.app).get('/v1/bank')).status).toBe(401);
  });

  it("keeps one lecturer's exams away from another, including admins", async () => {
    const mine = (await a.post('/v1/exams', body({ settings: settings({ title: 'Alpha private' }) }))).body.exam;
    expect((await b.get(`/v1/exams/${mine.id}`)).status).toBe(404);
    expect((await b.put(`/v1/exams/${mine.id}`, body())).status).toBe(404);
    expect((await b.delete(`/v1/exams/${mine.id}`)).status).toBe(404);
    expect((await b.post(`/v1/exams/${mine.id}/duplicate`, {})).status).toBe(404);
    expect(JSON.stringify((await b.get('/v1/exams')).body)).not.toContain('Alpha private');
    await admin.post('/v1/auth/login', { email: 'admin@t.example', password: goodPassword });
    expect((await admin.get(`/v1/exams/${mine.id}`)).status).toBe(404);
    expect((await a.get(`/v1/exams/${mine.id}`)).status).toBe(200); // still there for the owner
  });

  it('never includes answer keys in what a student would receive', async () => {
    const e = (await a.post('/v1/exams', body({ publish: true }))).body.exam;
    const qs = await questionsForStudent(t.db, e.id);
    expect(qs).toHaveLength(2);
    const text = JSON.stringify(qs);
    expect(text).not.toContain('LIFO with an example');
    for (const q of qs) expect(Object.keys(q)).not.toEqual(expect.arrayContaining(['correct']));
    expect(Object.keys(qs[0])).not.toContain('answer');
    expect(Object.keys(qs[0])).not.toContain('rubric');
  });
});

describe('limits and rules', () => {
  it('refuses an unconfirmed lecturer publishing, but lets them draft', async () => {
    const c = client(t.app);
    await admin.put('/v1/admin/settings', { platform: { name: 'HallPass', supportEmail: '', openSignup: true, verifyEmail: true }, limits: { maxStudents: 2000, examsPerDay: 5, aiCalls: 3000, signupsPerHour: 5 } });
    await c.post('/v1/auth/signup', { name: 'Dr Gamma', email: 'gamma@t.example', password: goodPassword });
    const token = t.mailer.sent.at(-1)!.text.match(/token=([\w-]+)/)![1];
    // Not confirmed yet: cannot log in session-wise? Login is allowed for unverified accounts.
    expect((await c.post('/v1/auth/login', { email: 'gamma@t.example', password: goodPassword })).status).toBe(200);
    expect((await c.post('/v1/exams', body())).status).toBe(201);
    const r = await c.post('/v1/exams', body({ publish: true }));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('verify_email');
    await c.post('/v1/auth/verify', { token });
    await c.post('/v1/auth/login', { email: 'gamma@t.example', password: goodPassword });
    expect((await c.post('/v1/exams', body({ publish: true }))).status).toBe(201);
  });

  it("enforces the admin's most-students limit", async () => {
    await admin.post('/v1/auth/login', { email: 'admin@t.example', password: goodPassword });
    const cur = (await admin.get('/v1/admin/settings')).body;
    await admin.put('/v1/admin/settings', { ...cur, limits: { ...cur.limits, maxStudents: 50 } });
    const r = await a.post('/v1/exams', body({ settings: settings({ students: '51' }) }));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('too_many_students');
    expect((await a.post('/v1/exams', body({ settings: settings({ students: '50' }) }))).status).toBe(201);
    await admin.put('/v1/admin/settings', cur);
  });
});

describe('list, duplicate and delete', () => {
  it('lists newest first with counts, duplicates as a draft, and deletes', async () => {
    const src = (await a.post('/v1/exams', body({ publish: true, list: [{ name: 'One' }] }))).body.exam;
    const list = (await a.get('/v1/exams')).body.items;
    expect(list[0].id).toBe(src.id);
    expect(list[0]).toMatchObject({ questions: 2, students: 1, status: 'published' });
    const copy = (await a.post(`/v1/exams/${src.id}/duplicate`, {})).body.exam;
    expect(copy.status).toBe('draft');
    expect(copy.title).toMatch(/\(copy\)$/);
    expect(copy.code).not.toBe(src.code);
    expect(copy.items[0].id).not.toBe(src.items[0].id);
    expect(copy.items[0].correct).toBe(1);
    expect((await a.delete(`/v1/exams/${copy.id}`)).status).toBe(200);
    expect((await a.get(`/v1/exams/${copy.id}`)).status).toBe(404);
    const orphans = await t.db.query('SELECT count(*) AS n FROM questions WHERE exam_id = $1', [copy.id]);
    expect(Number((orphans[0] as any).n)).toBe(0);
  });
});

describe('full list', () => {
  it('returns whole exams only for their owner when asked', async () => {
    const full = (await a.get('/v1/exams?full=1')).body.items;
    expect(full.length).toBeGreaterThan(3);
    expect(full[0]).toHaveProperty('items');
    expect(full[0]).toHaveProperty('list');
    const other = (await b.get('/v1/exams?full=1')).body.items;
    expect(other).toHaveLength(0);
    expect((await a.get('/v1/exams?full=2')).status).toBe(400);
  });
});

describe('question bank', () => {
  it('adds without duplicates, filters by course, edits, deletes, and is private', async () => {
    const q = mcq();
    const r1 = await a.post('/v1/bank', { course: 'csc 205', topic: 'Queues', questions: [q, { ...q, text: '  which is fifo?  ' }, theory()] });
    expect(r1.body).toEqual({ added: 2, skipped: 1 });
    expect((await a.post('/v1/bank', { course: 'CSC 205', questions: [q] })).body.added).toBe(0);
    expect((await a.post('/v1/bank', { course: 'MTH 101', questions: [q] })).body.added).toBe(1); // another course
    const list = (await a.get('/v1/bank?course=CSC%20205')).body.items;
    expect(list).toHaveLength(2);
    expect(list.find((x: any) => x.type === 'objective')).toMatchObject({ course: 'CSC 205', topic: 'Queues', difficulty: 'Medium', correct: 1 });

    expect((await b.get('/v1/bank')).body.items).toHaveLength(0);
    const id = list[0].id;
    const bad = await t.app.inject({ method: 'PATCH', url: `/v1/bank/${id}`, payload: { topic: 'x' }, headers: { origin: 'http://localhost:4321', cookie: b.cookie } });
    expect(bad.statusCode).toBe(404);
    const ok = await t.app.inject({ method: 'PATCH', url: `/v1/bank/${id}`, payload: { topic: 'Stacks', difficulty: 'Hard' }, headers: { origin: 'http://localhost:4321', cookie: a.cookie } });
    expect(ok.json().item).toMatchObject({ topic: 'Stacks', difficulty: 'Hard' });

    expect((await b.post('/v1/bank/delete', { ids: [id] })).body.deleted).toBe(0);
    expect((await a.post('/v1/bank/delete', { ids: [id] })).body.deleted).toBe(1);
    expect((await a.get('/v1/bank')).body.items).toHaveLength(2);
  });
});
