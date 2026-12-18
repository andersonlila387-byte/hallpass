import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { endMs, personalEndMs, hasExtraTime } from '../src/entry.js';
import { resetLimiter } from '../src/entry.js';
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

const settings = (over: object = {}) => ({ title: 'CSC 205', code: 'csc 205', date: '2026-12-20', time: '09:00', minutes: '60', mode: 'remote', ...over });
const items = [{ type: 'objective', text: 'Which is FIFO?', options: ['Stack', 'Queue', 'Tree', 'Graph'], correct: 1, marks: 2 }];
const publish = async (over: object = {}) => (await lec.post('/v1/exams', { settings: settings(over), items, publish: true })).body.exam as { id: string; code: string };
const call = (method: 'GET' | 'POST', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
let n = 0;
const signin = async (code: string) => (await call('POST', `/v1/exams/by-code/${code}/signin`, { name: 'Ada Obi', id: `CSC/21/${String(++n).padStart(3, '0')}`, kind: 'matric', department: 'CS', level: '200' })).body.token as string;
const signinAs = async (code: string, id: string) => (await call('POST', `/v1/exams/by-code/${code}/signin`, { name: 'Ada Obi', id, kind: 'matric', department: 'CS', level: '200' })).body.token as string;
const act = (id: string, what: string, body: object = {}) => lec.post(`/v1/exams/${id}/session/${what}`, body);
const runningExam = async (over: object = {}) => { const e = await publish(over); await act(e.id, 'start', { countdownSeconds: 0 }); return e; };

describe('time helpers', () => {
  const base: any = { opens_at: new Date(1_000_000), ends_at: new Date(1_000_000 + 3_600_000), paused_ms: 0, extra_ms: 0, paused_at: null };
  it('adds lost time, added time and a running pause', () => {
    expect(endMs(base, 2_000_000)).toBe(4_600_000);
    expect(endMs({ ...base, paused_ms: 60_000, extra_ms: 120_000 }, 2_000_000)).toBe(4_780_000);
    expect(endMs({ ...base, paused_at: new Date(1_500_000) }, 2_000_000)).toBe(4_600_000 + 500_000);
  });
  it('gives listed students a share of the planned length on top', () => {
    const set = { extraList: 'CSC/21/001, csc 21 002', extraPercent: '25' };
    expect(hasExtraTime(set, 'CSC/21/002')).toBe(true);
    expect(hasExtraTime(set, 'CSC/21/003')).toBe(false);
    expect(personalEndMs(base, set, ['CSC/21/001'], 2_000_000)).toBe(4_600_000 + 900_000);
    expect(personalEndMs(base, set, ['CSC/21/003'], 2_000_000)).toBe(4_600_000);
    expect(personalEndMs(base, { extraList: 'CSC/21/001' }, ['CSC/21/001'], 2_000_000)).toBe(4_600_000); // no percent set
  });
});

describe('pause and resume', () => {
  it('only the owner can control it, and only after it has started and the paper is open', async () => {
    const e = await publish();
    expect((await act(e.id, 'pause')).status).toBe(404); // not started
    await act(e.id, 'start', { countdownSeconds: 600 });
    expect((await act(e.id, 'pause')).body.error.code).toBe('not_running'); // countdown
    const run = await runningExam();
    for (const what of ['pause', 'resume', 'cancel']) expect((await other.post(`/v1/exams/${run.id}/session/${what}`, {})).status).toBe(404);
    expect((await other.post(`/v1/exams/${run.id}/session/extend`, { minutes: 5 })).status).toBe(404);
  });

  it('stops the clock for students, then gives the lost time back and logs it', async () => {
    const e = await runningExam();
    const token = await signin(e.code);
    const before = await call('GET', '/v1/attempt/state', undefined, token);
    const end0 = new Date(before.body.endsAt).getTime();
    expect((await act(e.id, 'pause', { reason: 'Power cut' })).body.session).toMatchObject({ state: 'paused', pauseReason: 'Power cut' });
    expect((await act(e.id, 'pause')).body.error.code).toBe('already_paused');
    // 90 seconds pass
    await t.db.query(`UPDATE exam_sessions SET paused_at = now() - interval '90 seconds' WHERE exam_id = $1`, [e.id]);
    const during = await call('GET', '/v1/attempt/state', undefined, token);
    expect(during.body).toMatchObject({ state: 'paused', paused: true, pauseReason: 'Power cut' });
    expect(new Date(during.body.endsAt).getTime()).toBeGreaterThanOrEqual(end0 + 89_000); // the end keeps moving away while paused
    expect((await call('POST', '/v1/attempt/enter', {}, token)).body.error.code).toBe('paused');
    const r = await act(e.id, 'resume');
    expect(r.body.session.state).toBe('open');
    expect(r.body.session.pausedMinutes).toBeGreaterThanOrEqual(1);
    const after = await call('GET', '/v1/attempt/state', undefined, token);
    expect(after.body.state).toBe('open');
    const end1 = new Date(after.body.endsAt).getTime();
    expect(end1 - end0).toBeGreaterThan(89_000);
    expect(end1 - end0).toBeLessThan(95_000);
    const log = (await lec.get(`/v1/exams/${e.id}/session`)).body.pauses;
    expect(log).toHaveLength(1);
    const sv = (await lec.get(`/v1/exams/${e.id}/session`)).body.session;
    expect(Math.abs(sv.serverTime - Date.now())).toBeLessThan(5000);
    expect(new Date(sv.endsAtBase).getTime()).toBe(new Date(sv.endsAt).getTime()); // not paused now: the same
    expect(log[0]).toMatchObject({ reason: 'Power cut' });
    expect(log[0].ms).toBeGreaterThan(89_000);
    expect((await act(e.id, 'resume')).body.error.code).toBe('not_paused');
  });

  it('a second pause adds to the first', async () => {
    const e = await runningExam();
    for (let i = 0; i < 2; i++) {
      await act(e.id, 'pause', { reason: `Pause ${i}` });
      await t.db.query(`UPDATE exam_sessions SET paused_at = now() - interval '60 seconds' WHERE exam_id = $1`, [e.id]);
      await act(e.id, 'resume');
    }
    const s = (await lec.get(`/v1/exams/${e.id}/session`)).body;
    expect(s.pauses).toHaveLength(2);
    expect(s.session.pausedMinutes).toBe(2);
  });

  it('ending while paused ends it', async () => {
    const e = await runningExam();
    await act(e.id, 'pause');
    expect((await act(e.id, 'end')).body.session.state).toBe('ended');
  });
});

describe('cancel and extra time', () => {
  it('cancel tells every student, and signing in is refused after', async () => {
    const e = await runningExam();
    const token = await signin(e.code);
    expect((await act(e.id, 'cancel')).body.session.state).toBe('cancelled');
    expect((await call('GET', '/v1/attempt/state', undefined, token)).body.state).toBe('cancelled');
    expect((await call('POST', '/v1/attempt/enter', {}, token)).body.error.code).toBe('cancelled');
    expect((await call('POST', `/v1/exams/by-code/${e.code}/signin`, { name: 'Late Person', id: 'CSC/21/990', department: 'CS', level: '200' })).body.error.code).toBe('cancelled');
  });

  it('adds minutes for everyone, but not once it has finished', async () => {
    const e = await runningExam();
    const token = await signin(e.code);
    const end0 = new Date((await call('GET', '/v1/attempt/state', undefined, token)).body.endsAt).getTime();
    expect((await act(e.id, 'extend', { minutes: 10 })).body.session.extraMinutes).toBe(10);
    expect((await act(e.id, 'extend', { minutes: 0 })).status).toBe(400);
    expect((await act(e.id, 'extend', { minutes: 500 })).status).toBe(400);
    const end1 = new Date((await call('GET', '/v1/attempt/state', undefined, token)).body.endsAt).getTime();
    expect(end1 - end0).toBe(600_000);
    await act(e.id, 'end');
    expect((await act(e.id, 'extend', { minutes: 5 })).body.error.code).toBe('not_running');
  });

  it('students named for extra time get their own later end, others do not', async () => {
    const e = await runningExam({ extraList: 'CSC/21/200', extraPercent: '25' });
    const a = await signinAs(e.code, 'csc 21 200');
    const b = await signinAs(e.code, 'CSC/21/201');
    const ea = new Date((await call('GET', '/v1/attempt/state', undefined, a)).body.endsAt).getTime();
    const eb = new Date((await call('GET', '/v1/attempt/state', undefined, b)).body.endsAt).getTime();
    expect(ea - eb).toBe(15 * 60_000); // 25% of 60 minutes
    const ent = await call('POST', '/v1/attempt/enter', {}, a);
    expect(new Date(ent.body.endsAt).getTime()).toBe(ea);
    // the public page shows only the exam's end, not anyone's extra time
    const pub = (await call('GET', `/v1/exams/by-code/${e.code}`)).body;
    expect(new Date(pub.endsAt).getTime()).toBe(eb);
  });
});
