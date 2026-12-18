import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLimiter } from '../src/entry.js';
import { client, goodPassword, makeApp, origin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let admin: ReturnType<typeof client>, lec: ReturnType<typeof client>, anon: ReturnType<typeof client>;
beforeAll(async () => {
  t = await makeApp();
  admin = client(t.app); lec = client(t.app); anon = client(t.app);
  await admin.post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
  await lec.post('/v1/auth/signup', { name: 'Dr Alpha', email: 'alpha@t.example', password: goodPassword });
  await t.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email = 'alpha@t.example'`);
});
beforeEach(() => resetLimiter());
afterAll(() => t.close());

const items = [
  { type: 'objective', text: 'Which is FIFO?', options: ['Stack', 'Queue', 'Tree'], correct: 1, marks: 2 },
  { type: 'objective', text: 'Which is LIFO?', options: ['Stack', 'Queue', 'Tree'], correct: 0, marks: 2 },
];
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
let n = 0;
async function startExam(title: string) {
  const e = (await lec.post('/v1/exams', { settings: { title, code: 'csc 1', date: '2026-12-20', time: '09:00', minutes: '60', mode: 'remote', eligibility: 'open', passMark: '50' }, items, publish: true })).body.exam;
  await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
  return e;
}
async function student(code: string, name: string, answers: Record<string, string> | null) {
  const s = (await call('POST', `/v1/exams/by-code/${code}/signin`, { name, id: `CSC/21/${String(++n).padStart(3, '0')}`, department: 'CS', level: '200' })).body;
  const qs = (await call('POST', '/v1/attempt/enter', {}, s.token)).body.questions;
  if (answers) {
    const byId: Record<string, string> = {};
    for (const [text, v] of Object.entries(answers)) byId[qs.find((q: any) => q.text === text).id] = v;
    await call('POST', '/v1/attempt/submit', { answers: byId }, s.token);
  }
  return s;
}

describe('reports', () => {
  it('anyone can send one, with limits, and only the admin reads and resolves them', async () => {
    expect((await anon.post('/v1/reports', { kind: 'Bug', detail: 'short' })).status).toBe(400);
    expect((await anon.post('/v1/reports', { kind: 'Nonsense', detail: 'long enough detail here' })).status).toBe(400);
    expect((await anon.post('/v1/reports', { kind: 'Spam link', about: 'CSC 101', contact: 'a@b.test', detail: 'This exam page links to a spam site.' })).status).toBe(201);
    expect((await lec.get('/v1/admin/reports')).status).toBe(403);
    expect((await anon.get('/v1/admin/reports')).status).toBe(401);
    const open = (await admin.get('/v1/admin/reports')).body;
    expect(open.counts).toEqual({ open: 1, resolved: 0 });
    expect(open.items[0]).toMatchObject({ kind: 'Spam link', about: 'CSC 101', status: 'open' });
    expect((await admin.post(`/v1/admin/reports/${open.items[0].id}/resolve`, { note: '' })).status).toBe(400);
    expect((await admin.post(`/v1/admin/reports/${open.items[0].id}/resolve`, { note: 'Removed the link' })).status).toBe(200);
    expect((await admin.post(`/v1/admin/reports/${open.items[0].id}/resolve`, { note: 'again' })).status).toBe(404);
    const done = (await admin.get('/v1/admin/reports?status=resolved')).body;
    expect(done.items[0]).toMatchObject({ resolution: 'Removed the link', resolvedBy: 'Admin' });
  });
  it('slows down someone sending many', async () => {
    const limited = await makeApp({ rateLimit: true });
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await client(limited.app).post('/v1/reports', { kind: 'Bug', detail: 'Something is broken on the page.' })).status;
    expect(last).toBe(429);
    await limited.close();
  });
});

describe('admin exams, take-down and overview', () => {
  it('lists every exam with its state, and takes one down and back up', async () => {
    const e = await startExam('Live one');
    await student(e.code, 'Ada One', null);
    const list = (await admin.get('/v1/admin/exams')).body.items;
    expect(list.find((x: any) => x.id === e.id)).toMatchObject({ title: 'Live one', owner: 'Dr Alpha', state: 'live', students: 1, takenDown: null });
    expect((await lec.get('/v1/admin/exams')).status).toBe(403);

    expect((await admin.post(`/v1/admin/exams/${e.id}/takedown`, { reason: '' })).status).toBe(400);
    expect((await admin.post(`/v1/admin/exams/${e.id}/takedown`, { reason: 'Reported as a spam page' })).status).toBe(200);
    expect((await lec.post(`/v1/admin/exams/${e.id}/takedown`, { reason: 'x y z' })).status).toBe(403);
    expect((await admin.get('/v1/admin/exams')).body.items.find((x: any) => x.id === e.id).takenDown).toBe('Reported as a spam page');
    // students cannot find or enter it, and the lecturer is shown the reason
    expect((await call('GET', `/v1/exams/by-code/${e.code}`)).body.state).toBe('taken_down');
    expect((await call('POST', `/v1/exams/by-code/${e.code}/signin`, { name: 'Late Student', id: 'CSC/21/900', department: 'CS', level: '200' })).body.error.code).toBe('taken_down');
    expect((await lec.get(`/v1/exams/${e.id}`)).body.exam.takenDown).toBe('Reported as a spam page');
    expect((await admin.post(`/v1/admin/exams/${e.id}/restore`, {})).status).toBe(200);
    expect((await call('GET', `/v1/exams/by-code/${e.code}`)).body.state).toBe('open');
    expect((await admin.get('/v1/admin/audit')).body.items.some((a: any) => a.action === 'exam.takedown')).toBe(true);
  });

  it('shows real totals on the overview and counts on the lecturers list', async () => {
    const o = (await admin.get('/v1/admin/overview')).body;
    expect(o).toMatchObject({ lecturers: 1, active: 1, exams: 1, live: 1, sitting: 1, reportsOpen: 0 });
    expect(o.signups).toHaveLength(12);
    expect(o.signups.reduce((s: number, w: any) => s + w.n, 0)).toBe(1);
    expect((await lec.get('/v1/admin/overview')).status).toBe(403);
    const l = (await admin.get('/v1/admin/lecturers')).body.items[0];
    expect(l).toMatchObject({ name: 'Dr Alpha', exams: 1, students: 1 });
  });
});

describe('lecturer overview figures', () => {
  it('gives months, the latest exam bands, the most skipped question and flagged students', async () => {
    const e = await startExam('Marked one');
    await student(e.code, 'Top Student', { 'Which is FIFO?': '1', 'Which is LIFO?': '0' });
    await student(e.code, 'Weak Student', { 'Which is FIFO?': '0' });
    await student(e.code, 'Third Student', { 'Which is FIFO?': '0' });
    const id = (await t.db.query<any>(`SELECT id FROM attempts WHERE name = 'Weak Student'`))[0].id;
    await t.db.query(`UPDATE attempts SET flags = '["left screen 2×"]'::jsonb WHERE id = $1`, [id]);
    const o = (await lec.get('/v1/overview')).body;
    const m = new Date().getUTCMonth();
    expect(o.months[m]).toMatchObject({ sat: 3, passed: 1 });
    expect(o.latest).toMatchObject({ title: 'Marked one', total: 3, top: 1, fail: 2 });
    expect(o.skipped).toMatchObject({ number: 2, rate: 67 });
    expect(o.flagged).toBe(1);
  });
});

describe('profile and new-exam defaults', () => {
  it('lets a lecturer change their own name and institution, and nothing else', async () => {
    expect((await anon.patch('/v1/auth/profile', { name: 'X' })).status).toBe(401);
    expect((await lec.patch('/v1/auth/profile', { name: '' })).status).toBe(400);
    const r = await lec.patch('/v1/auth/profile', { name: 'Prof Alpha One', institution: 'University of Lagos', role: 'admin', email: 'evil@x.test' });
    expect(r.body.user).toMatchObject({ name: 'Prof Alpha One', institution: 'University of Lagos', role: 'lecturer', email: 'alpha@t.example' });
    expect((await lec.get('/v1/auth/me')).body.user.name).toBe('Prof Alpha One');
  });
  it('keeps each lecturer\'s defaults apart and only the known keys', async () => {
    expect((await lec.get('/v1/defaults')).body.defaults).toEqual({});
    expect((await lec.put('/v1/defaults', { passMark: '45', minutes: '90', hacker: 'x' })).body.defaults).toEqual({ passMark: '45', minutes: '90' });
    expect((await lec.get('/v1/defaults')).body.defaults).toEqual({ passMark: '45', minutes: '90' });
    expect((await admin.get('/v1/defaults')).body.defaults).toEqual({});
    expect((await lec.delete('/v1/defaults')).body.defaults).toEqual({});
    expect((await anon.get('/v1/defaults')).status).toBe(401);
  });
});

describe('the lecturer\'s student list', () => {
  it('adds, fills in blanks, edits, removes, and keeps lecturers apart', async () => {
    const other = client(t.app);
    await other.post('/v1/auth/signup', { name: 'Dr Beta', email: 'beta@t.example', password: goodPassword });
    await t.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email = 'beta@t.example'`);
    await other.post('/v1/auth/login', { email: 'beta@t.example', password: goodPassword });

    expect((await anon.get('/v1/students')).status).toBe(401);
    const r = await lec.post('/v1/students/bulk', { students: [
      { name: 'Ada One', matric: 'csc 21 001', department: 'Computer Science', level: '200' },
      { name: 'Bola Two', reg: '2021-0042' },
      { name: 'No Number' },
    ] });
    expect(r.body).toEqual({ added: 2, updated: 0, skipped: 1 });
    const again = await lec.post('/v1/students/bulk', { students: [{ name: 'Ada One', matric: 'CSC/21/001', reg: 'R/1' }, { name: 'Bola Two', reg: '2021/0042', level: '100' }] });
    expect(again.body).toEqual({ added: 0, updated: 2, skipped: 0 });
    const list = (await lec.get('/v1/students')).body.students;
    expect(list).toHaveLength(2);
    expect(list.find((s: any) => s.name === 'Ada One')).toMatchObject({ matric: 'CSC/21/001', reg: 'R/1', department: 'Computer Science' });
    expect((await other.get('/v1/students')).body.students).toEqual([]);

    const ada = list.find((s: any) => s.name === 'Ada One');
    const bola = list.find((s: any) => s.name === 'Bola Two');
    expect((await lec.patch(`/v1/students/${ada.id}`, { name: 'Ada Eze', matric: 'CSC/21/001', reg: '2021/0042' })).body.error.code).toBe('duplicate');
    expect((await lec.patch(`/v1/students/${ada.id}`, { name: 'Ada Eze' })).body.error.code).toBe('number_needed');
    expect((await lec.patch(`/v1/students/${ada.id}`, { name: 'Ada Eze', matric: 'CSC/21/001' })).body.student.name).toBe('Ada Eze');
    expect((await other.patch(`/v1/students/${ada.id}`, { name: 'Hijack', matric: 'X/1' })).status).toBe(404);
    expect((await other.post('/v1/students/delete', { ids: [ada.id] })).body.removed).toBe(0);
    expect((await lec.post('/v1/students/delete', { ids: [bola.id] })).body.removed).toBe(1);
    expect((await lec.get('/v1/students')).body.students).toHaveLength(1);
  });
});
