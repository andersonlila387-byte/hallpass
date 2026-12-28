import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLimiter } from '../src/entry.js';
import { liveRow } from '../src/routes/monitor.js';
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
  { type: 'objective', text: 'Q1', options: ['a', 'b'], correct: 0, marks: 2 },
  { type: 'theory', text: 'Q2', answer: 'x', marks: 4, format: 'essay' },
];
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
let n = 0;
async function exam(settings: object = {}) {
  const e = (await lec.post('/v1/exams', { settings: { title: 'T', code: 'csc 1', date: '2026-12-20', time: '09:00', minutes: '60', mode: 'remote', eligibility: 'open', ...settings }, items, publish: true })).body.exam;
  await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
  return e;
}
async function student(code: string, enter = true) {
  const s = (await call('POST', `/v1/exams/by-code/${code}/signin`, { name: 'Ada Obi', id: `CSC/21/${String(++n).padStart(3, '0')}`, department: 'CS', level: '200' })).body;
  let qs: any[] = [];
  if (enter) qs = (await call('POST', '/v1/attempt/enter', {}, s.token)).body.questions;
  return { token: s.token as string, qs };
}

describe('live monitor', () => {
  it('shows waiting, writing and submitted students with progress', async () => {
    const e = await exam();
    await student(e.code, false);
    const w = await student(e.code);
    await call('PUT', '/v1/attempt/answers', { answers: { [w.qs[0].id]: '0' } }, w.token);
    const d = await student(e.code);
    await call('POST', '/v1/attempt/submit', { answers: { [d.qs[0].id]: '1' } }, d.token);
    const r = (await lec.get(`/v1/exams/${e.id}/live`)).body;
    expect(r.session.pin).toBe((await lec.get(`/v1/exams/${e.id}/session`)).body.session.pin); // the page shows it without a second request
    expect(r.summary).toMatchObject({ joined: 3, waiting: 1, writing: 1, submitted: 1, problems: 0 });
    expect(r.session.state).toBe('open');
    const byStatus = Object.fromEntries(r.rows.map((x: any) => [x.status, x]));
    expect(byStatus.Writing).toMatchObject({ answered: 1, total: 2, problem: false });
    expect(byStatus.Submitted.answered).toBe(1);
  });

  it('marks a silent writer as a network problem, and reports screen leaving', async () => {
    const e = await exam();
    const w = await student(e.code);
    await call('PUT', '/v1/attempt/answers', { left: 2 }, w.token);
    let row = (await lec.get(`/v1/exams/${e.id}/live`)).body.rows[0];
    expect(row).toMatchObject({ screen: true, network: false, problem: true });
    expect(row.warns).toContain('left screen 2×');
    await t.db.query(`UPDATE attempts SET last_seen_at = now() - interval '2 minutes' WHERE exam_id = $1`, [e.id]);
    row = (await lec.get(`/v1/exams/${e.id}/live`)).body.rows[0];
    expect(row.network).toBe(true);
  });

  it('does not call a paused exam\'s students silent', async () => {
    const e = await exam();
    await student(e.code);
    await lec.post(`/v1/exams/${e.id}/session/pause`, {});
    await t.db.query(`UPDATE attempts SET last_seen_at = now() - interval '5 minutes' WHERE exam_id = $1`, [e.id]);
    expect((await lec.get(`/v1/exams/${e.id}/live`)).body.rows[0].network).toBe(false);
  });

  it('counts people waiting for approval and keeps them out of the rows', async () => {
    const e = await exam({ eligibility: 'list', students: 'CSC/21/900' });
    await student(e.code, false); // not on the list: pending
    const r = (await lec.get(`/v1/exams/${e.id}/live`)).body;
    expect(r.summary.pending).toBe(1);
    expect(r.rows).toHaveLength(0);
  });

  it('is private to the exam\'s owner and needs a login', async () => {
    const e = await exam();
    expect((await other.get(`/v1/exams/${e.id}/live`)).status).toBe(404);
    expect((await client(t.app).get(`/v1/exams/${e.id}/live`)).status).toBe(401);
    expect((await client(t.app).get('/v1/live')).status).toBe(401);
  });

  it('the overview lists only my exams that have been started', async () => {
    const e = await exam();
    await student(e.code);
    await lec.post('/v1/exams', { settings: { title: 'Never started', code: 'x 1', date: '2026-12-20', time: '09:00', minutes: '30', mode: 'remote' }, items, publish: true });
    const mine = (await lec.get('/v1/live')).body.items;
    const row = mine.find((x: any) => x.id === e.id);
    expect(row).toMatchObject({ state: 'open', writing: 1, joined: 1 });
    expect(mine.some((x: any) => x.title === 'Never started')).toBe(false);
    expect((await other.get('/v1/live')).body.items.some((x: any) => x.id === e.id)).toBe(false);
  });

  it('keeps the first attempt when a retake is allowed', async () => {
    const e = await exam();
    const w = await student(e.code);
    const q1 = w.qs.find((q: any) => q.text === 'Q1').id;
    await call('POST', '/v1/attempt/submit', { answers: { [q1]: '0' }, left: 1 }, w.token);
    const id = (await lec.get(`/v1/exams/${e.id}/submissions`)).body.items[0].id;
    await lec.post(`/v1/exams/${e.id}/attempts/${id}/reopen`);
    const arch = (await lec.get(`/v1/exams/${e.id}/attempts/${id}/archive`)).body.items;
    expect(arch).toHaveLength(1);
    expect(arch[0]).toMatchObject({ kind: 'manual', score: { got: 2, of: 2 }, answers: { [q1]: '0' } });
    expect(arch[0].receipt).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    const row = (await lec.get(`/v1/exams/${e.id}/live`)).body.rows[0];
    expect(row).toMatchObject({ status: 'Writing', retook: true, answered: 0 });
    expect((await other.get(`/v1/exams/${e.id}/attempts/${id}/archive`)).status).toBe(404);
  });

  it('liveRow hides the lecturer-approval note and flags other problems', () => {
    const base = { id: 'a', name: 'N', student_key: 'k', matric: 'm', reg: '', department: 'd', level: '1', carryover: false, flags: ['approved by lecturer', 'different device'], left_count: 0, offline_count: 0, submit_kind: null, submitted_at: null, entered_at: new Date(), last_seen_at: new Date(), answered: 0, archived: 0 };
    const r = liveRow(base, 2, true, Date.now());
    expect(r.warns).toEqual(['different device']);
    expect(r.other).toBe(true);
  });
});
