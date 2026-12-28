import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normId, sameName, stateOf, metresBetween, shuffled } from '../src/entry.js';
import { resetLimiter } from '../src/entry.js';
import { sha256 } from '../src/security.js';
import { client, goodPassword, makeApp, origin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let lec: ReturnType<typeof client>, other: ReturnType<typeof client>;
beforeAll(async () => {
  t = await makeApp();
  const admin = client(t.app);
  await admin.post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
  lec = client(t.app); other = client(t.app);
  await lec.post('/v1/auth/signup', { name: 'Dr Alpha', email: 'alpha@t.example', password: goodPassword });
  await other.post('/v1/auth/signup', { name: 'Dr Beta', email: 'beta@t.example', password: goodPassword });
  // Publishing needs a confirmed email.
  await t.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email IN ('alpha@t.example', 'beta@t.example')`);
});
beforeEach(() => resetLimiter());
afterAll(() => t.close());

const settings = (over: object = {}) => ({ title: 'CSC 205 Test', code: 'csc 205', date: '2026-12-20', time: '09:00', minutes: '60', students: '40', mode: 'remote', ...over });
const mcq = { type: 'objective', text: 'Which is FIFO?', options: ['Stack', 'Queue', 'Tree', 'Graph'], correct: 1, marks: 2 };
const theory = { type: 'theory', text: 'Explain a stack.', answer: 'LIFO with an example secret', marks: 6 };
const publish = async (over: object = {}, list: object[] = []) => {
  const r = await lec.post('/v1/exams', { settings: settings(over), items: [mcq, theory], list, publish: true });
  expect(r.status).toBe(201);
  return r.body.exam as { id: string; code: string };
};

let n = 0;
const student = (over: object = {}) => ({ name: 'Ada Obi', id: `CSC/21/${String(++n).padStart(3, '0')}`, kind: 'matric', department: 'Computer Science', level: '200', ...over });
const call = (method: 'GET' | 'POST', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));
const signin = (code: string, over: object = {}) => call('POST', `/v1/exams/by-code/${code}/signin`, student(over));
const start = (id: string, over: object = {}) => lec.post(`/v1/exams/${id}/session/start`, { countdownSeconds: 0, ...over });

describe('helpers', () => {
  it('tidies matric numbers', () => {
    expect(normId(' csc 21-001 ')).toBe('CSC/21/001');
    expect(normId('CSC/21/001')).toBe('CSC/21/001');
  });
  it('matches names in any order, with or without a middle name', () => {
    expect(sameName('Obi Ada', 'Ada Obi')).toBe(true);
    expect(sameName('Ada Chioma Obi', 'ada obi')).toBe(true);
    expect(sameName('Ada Obi', 'Ada Okoro')).toBe(false);
    expect(sameName('Ada', 'Ada Obi')).toBe(false);
  });
  it('measures distance and keeps the shuffle stable', () => {
    expect(metresBetween({ lat: 6.5, lng: 3.3 }, { lat: 6.5, lng: 3.3 })).toBe(0);
    expect(metresBetween({ lat: 6.5, lng: 3.3 }, { lat: 6.5009, lng: 3.3 })).toBeGreaterThan(90);
    expect(shuffled(10, 'A')).toEqual(shuffled(10, 'A'));
    expect([...shuffled(10, 'A')].sort((x, y) => x - y)).toEqual([...Array(10).keys()]);
  });
  it('reads the state of a session', () => {
    expect(stateOf(null)).toBe('waiting');
    const s: any = { opens_at: new Date(Date.now() + 60_000), ends_at: new Date(Date.now() + 3_600_000), paused_ms: 0, paused_at: null, ended: false, cancelled: false };
    expect(stateOf(s)).toBe('countdown');
    expect(stateOf({ ...s, opens_at: new Date(Date.now() - 1000) })).toBe('open');
    expect(stateOf({ ...s, opens_at: new Date(Date.now() - 1000), paused_at: new Date() })).toBe('paused');
    expect(stateOf({ ...s, ended: true })).toBe('ended');
    expect(stateOf({ ...s, cancelled: true })).toBe('cancelled');
  });
});

describe('looking up an exam by code', () => {
  it('shows only what a student needs, never questions, keys, the access code or the class list', async () => {
    const e = await publish({ accessCode: 'LETMEIN', eligibility: 'list' }, [{ matric: 'CSC/21/900', name: 'Listed Person' }]);
    const r = await call('GET', `/v1/exams/by-code/${e.code.toLowerCase()}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ code: e.code, state: 'waiting', title: 'CSC 205 Test', questions: 2, accessCodeRequired: true, eligibility: 'list', minutes: 60 });
    const text = JSON.stringify(r.body);
    for (const secret of ['LETMEIN', 'Listed Person', 'CSC/21/900', 'LIFO with an example secret', 'Which is FIFO']) expect(text).not.toContain(secret);
  });
  it('says so for an unknown code, a bad code and an unpublished exam', async () => {
    expect((await call('GET', '/v1/exams/by-code/ZZZZZZ')).status).toBe(404);
    expect((await call('GET', '/v1/exams/by-code/ab')).status).toBe(400);
    const d = (await lec.post('/v1/exams', { settings: settings(), items: [mcq] })).body.exam;
    const r = await call('GET', `/v1/exams/by-code/${d.code}`);
    expect(r.body.state).toBe('not_published');
    expect(JSON.stringify(r.body)).not.toContain('CSC 205 Test');
    expect((await signin(d.code)).status).toBe(409);
  });
});

describe('signing in', () => {
  it('gives an open exam a secret token and lets the student in', async () => {
    const e = await publish();
    const r = await signin(e.code);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'in', state: 'waiting' });
    expect(r.body.token.length).toBeGreaterThan(30);
    const stored = await t.db.query<{ token_hash: string }>('SELECT token_hash FROM attempts WHERE exam_id = $1', [e.id]);
    expect(stored[0].token_hash).not.toBe(r.body.token); // only a hash is kept
  });
  it('rejects a bad token', async () => {
    expect((await call('GET', '/v1/attempt/state')).status).toBe(401);
    expect((await call('GET', '/v1/attempt/state', undefined, 'x'.repeat(40))).status).toBe(401);
  });
  it('checks the access code', async () => {
    const e = await publish({ accessCode: 'letmein' });
    expect((await signin(e.code, { accessCode: 'nope' })).status).toBe(403);
    expect((await signin(e.code, { accessCode: 'LETMEIN' })).status).toBe(201);
    // Guessing with a new student number each time runs out too, without locking out students who have the right code.
    const tries: number[] = [];
    for (let i = 0; i < 205; i++) tries.push((await signin(e.code, { id: `GUESS/${i}`, accessCode: 'nope' })).status);
    expect(tries[0]).toBe(403);
    expect(tries.at(-1)).toBe(429);
    expect((await signin(e.code, { id: 'CSC/21/777', accessCode: 'LETMEIN' })).status).toBe(201);
  });
  it('checks the class list: a match goes in, a stranger or a wrong name waits for the lecturer', async () => {
    const e = await publish({ eligibility: 'list' }, [{ matric: 'CSC/21/500', name: 'Ada Obi' }]);
    const ok = await signin(e.code, { id: 'csc 21 500', name: 'obi ada' });
    expect(ok.body.status).toBe('in');
    const wrong = await signin(e.code, { id: 'CSC/21/500', name: 'Someone Else' });
    // same person, already in: stays in (a changed name does not take back the seat)
    expect(wrong.body.status).toBe('in');
    const e2 = await publish({ eligibility: 'list' }, [{ matric: 'CSC/21/501', name: 'Ada Obi' }]);
    const bad = await signin(e2.code, { id: 'CSC/21/501', name: 'Someone Else' });
    expect(bad.body).toMatchObject({ status: 'pending' });
    expect(bad.body.reason).toMatch(/does not match the list \(listed as Ada Obi\)/);
    const stranger = await signin(e2.code, { id: 'CSC/21/999' });
    expect(stranger.body.reason).toBe('Not on the list');
  });
  it('flags a department or level that looks wrong, without blocking', async () => {
    const e = await publish({ level: '300', departments: undefined });
    const r = await signin(e.code, { level: '100' });
    expect(r.body.status).toBe('in');
    const flags = (await t.db.query<{ flags: string[] }>('SELECT flags FROM attempts WHERE exam_id = $1', [e.id]))[0].flags;
    expect(flags).toContain('level 100 is below this course');
  });
  it('signing in again replaces the old token', async () => {
    const e = await publish();
    const me = student();
    const one = await call('POST', `/v1/exams/by-code/${e.code}/signin`, { ...me, deviceId: 'phone-1' });
    const two = await call('POST', `/v1/exams/by-code/${e.code}/signin`, { ...me, deviceId: 'phone-2' });
    expect(two.status).toBe(200);
    expect((await call('GET', '/v1/attempt/state', undefined, one.body.token)).status).toBe(401);
    expect((await call('GET', '/v1/attempt/state', undefined, two.body.token)).status).toBe(200);
    expect(Number((await t.db.query<{ n: string }>('SELECT count(*) AS n FROM attempts WHERE exam_id = $1', [e.id]))[0].n)).toBe(1);
  });
  it('slows down someone guessing numbers', async () => {
    const e = await publish();
    const me = student();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await call('POST', `/v1/exams/by-code/${e.code}/signin`, me)).status;
    expect(last).toBe(429);
  });
  it('refuses once the exam has ended or been cancelled', async () => {
    const e = await publish();
    await start(e.id);
    await lec.post(`/v1/exams/${e.id}/session/end`);
    const r = await signin(e.code);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ended');
  });
});

describe('the lecturer starts the exam', () => {
  it('only the owner can start it, once, and venue exams need a pin', async () => {
    const e = await publish();
    expect((await other.post(`/v1/exams/${e.id}/session/start`, {})).status).toBe(404);
    const s = await start(e.id);
    expect(s.status).toBe(201);
    expect(s.body.session.pin).toMatch(/^\d{4}$/);
    expect((await start(e.id)).status).toBe(409);
    const v = await publish({ mode: 'venue', venue: 'Hall B' });
    expect((await start(v.id)).status).toBe(400);
    expect((await start(v.id, { venue: { name: 'Hall B', lat: 6.5, lng: 3.3 } })).status).toBe(201);
  });
  it('shows the start on the public lookup', async () => {
    const e = await publish();
    await start(e.id, { countdownSeconds: 600 });
    const r = await call('GET', `/v1/exams/by-code/${e.code}`);
    expect(r.body.state).toBe('countdown');
    expect(new Date(r.body.endsAt).getTime()).toBeGreaterThan(new Date(r.body.opensAt).getTime());
  });
});

describe('entering the exam', () => {
  it('will not open before the start, then gives the questions without the answers', async () => {
    const e = await publish();
    const me = await signin(e.code);
    const early = await call('POST', '/v1/attempt/enter', {}, me.body.token);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('not_open');
    await start(e.id);
    const r = await call('POST', '/v1/attempt/enter', {}, me.body.token);
    expect(r.status).toBe(200);
    expect(r.body.questions).toHaveLength(2);
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('LIFO with an example secret');
    expect(JSON.stringify(r.body.questions)).not.toMatch(/"correct"/);
    expect(new Date(r.body.endsAt).getTime()).toBeGreaterThan(Date.now());
    const st = await call('GET', '/v1/attempt/state', undefined, me.body.token);
    expect(st.body).toMatchObject({ status: 'in', state: 'open', entered: true });
  });
  it('a student waiting for approval cannot enter until the lecturer says yes', async () => {
    const e = await publish({ eligibility: 'list' }, [{ matric: 'CSC/21/700', name: 'Ada Obi' }]);
    await start(e.id);
    const me = await signin(e.code, { id: 'CSC/21/701', name: 'Walk In' });
    expect(me.body.status).toBe('pending');
    expect((await call('POST', '/v1/attempt/enter', {}, me.body.token)).body.error.code).toBe('pending');
    const reqs = await lec.get(`/v1/exams/${e.id}/requests`);
    expect(reqs.body.items).toHaveLength(1);
    expect(reqs.body.items[0]).toMatchObject({ name: 'Walk In', reason: 'Not on the list', status: 'pending' });
    expect(reqs.body.inside).toHaveLength(0);
    expect((await other.get(`/v1/exams/${e.id}/requests`)).status).toBe(404);
    expect((await other.post(`/v1/exams/${e.id}/requests/${reqs.body.items[0].id}/approve`)).status).toBe(404);
    expect((await lec.post(`/v1/exams/${e.id}/requests/${reqs.body.items[0].id}/approve`)).status).toBe(200);
    expect((await call('GET', '/v1/attempt/state', undefined, me.body.token)).body.status).toBe('in');
    expect((await call('POST', '/v1/attempt/enter', {}, me.body.token)).status).toBe(200);
    expect((await lec.get(`/v1/exams/${e.id}/requests`)).body.inside.map((x: any) => x.name)).toEqual(['Walk In']);
  });
  it('a rejected student stays out', async () => {
    const e = await publish({ eligibility: 'list' }, [{ matric: 'CSC/21/710', name: 'Ada Obi' }]);
    await start(e.id);
    const me = await signin(e.code, { id: 'CSC/21/711', name: 'Walk In' });
    const reqs = await lec.get(`/v1/exams/${e.id}/requests`);
    await lec.post(`/v1/exams/${e.id}/requests/${reqs.body.items[0].id}/reject`);
    expect((await call('POST', '/v1/attempt/enter', {}, me.body.token)).body.error.code).toBe('rejected');
  });
  it('venue exams need the hall code, and lock after too many wrong tries', async () => {
    const e = await publish({ mode: 'venue', venue: 'Hall B', verifyLocation: false });
    const s = await start(e.id, { venue: { name: 'Hall B', lat: 6.5, lng: 3.3 } });
    const me = await signin(e.code);
    const bad = await call('POST', '/v1/attempt/enter', { pin: '0000' === s.body.session.pin ? '1111' : '0000' }, me.body.token);
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('bad_pin');
    expect((await call('POST', '/v1/attempt/enter', { pin: s.body.session.pin }, me.body.token)).status).toBe(200);
    // once inside, a refresh does not ask for the code again
    expect((await call('POST', '/v1/attempt/enter', {}, me.body.token)).status).toBe(200);

    const other2 = await signin(e.code);
    let last: any;
    const wrong = s.body.session.pin === '0000' ? '1111' : '0000';
    for (let i = 0; i < 8; i++) last = await call('POST', '/v1/attempt/enter', { pin: wrong }, other2.body.token);
    const locked = await call('POST', '/v1/attempt/enter', { pin: s.body.session.pin }, other2.body.token);
    expect(locked.status).toBe(429);
    expect(locked.body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(last.status).toBe(403);
  });
  it('notes how far a student is from the venue, and a missing location', async () => {
    const e = await publish({ mode: 'venue', venue: 'Hall B', hallPin: false, radius: '100' });
    await start(e.id, { venue: { name: 'Hall B', lat: 6.5, lng: 3.3 } });
    const far = await signin(e.code);
    expect((await call('POST', '/v1/attempt/enter', { location: { lat: 6.51, lng: 3.3, accuracy: 10 } }, far.body.token)).status).toBe(200);
    const none = await signin(e.code);
    expect((await call('POST', '/v1/attempt/enter', {}, none.body.token)).status).toBe(200);
    const near = await signin(e.code);
    expect((await call('POST', '/v1/attempt/enter', { location: { lat: 6.5001, lng: 3.3, accuracy: 10 } }, near.body.token)).status).toBe(200);
    const flags = async (tok: string) => (await t.db.query<{ flags: string[] }>('SELECT flags FROM attempts WHERE token_hash = $1', [sha256(tok)]))[0]?.flags ?? [];
    expect((await flags(far.body.token)).join()).toMatch(/\d+ m from venue/);
    expect(await flags(none.body.token)).toContain('location not shared');
    expect((await flags(near.body.token)).join()).not.toMatch(/from venue|not shared/);
  });
  it('shuts out a student who arrives after the late-entry time, but not one already inside', async () => {
    const e = await publish({ late: '5' });
    await start(e.id);
    const early = await signin(e.code);
    await call('POST', '/v1/attempt/enter', {}, early.body.token);
    const late = await signin(e.code);
    await t.db.query('UPDATE exam_sessions SET opens_at = now() - interval \'20 minutes\', ends_at = now() + interval \'40 minutes\' WHERE exam_id = $1', [e.id]);
    const r = await call('POST', '/v1/attempt/enter', {}, late.body.token);
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('too_late');
    expect((await call('POST', '/v1/attempt/enter', {}, early.body.token)).status).toBe(200);
  });
  it('is closed once the lecturer ends it, or cancels it', async () => {
    const e = await publish();
    await start(e.id);
    const me = await signin(e.code);
    await t.db.query('UPDATE exam_sessions SET cancelled = true WHERE exam_id = $1', [e.id]);
    expect((await call('POST', '/v1/attempt/enter', {}, me.body.token)).body.error.code).toBe('cancelled');
    expect((await call('GET', '/v1/attempt/state', undefined, me.body.token)).body.state).toBe('cancelled');
  });
  it('gives each student a steady order of their own', async () => {
    const e = await publish();
    await t.db.query(`UPDATE exams SET settings = settings || '{"shuffleQuestions": true}'::jsonb WHERE id = $1`, [e.id]);
    await start(e.id);
    const me = await signin(e.code);
    const a = await call('POST', '/v1/attempt/enter', {}, me.body.token);
    const b = await call('POST', '/v1/attempt/enter', {}, me.body.token);
    expect(a.body.questions.map((q: any) => q.id)).toEqual(b.body.questions.map((q: any) => q.id));
  });
});

describe('sessions and CORS', () => {
  it('lets the student site send the attempt token header cross-site', async () => {
    const res = await t.app.inject({ method: 'OPTIONS', url: '/v1/attempt/state', headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-attempt-token' } });
    expect(res.statusCode).toBeLessThan(300);
    expect(String(res.headers['access-control-allow-headers'] ?? '').toLowerCase()).toContain('x-attempt-token');
  });
  it('the lecturer can clear a run and start again; others cannot', async () => {
    const e = await publish();
    await start(e.id);
    const me = await signin(e.code);
    expect((await other.post(`/v1/exams/${e.id}/session/reset`)).status).toBe(404);
    expect((await lec.post(`/v1/exams/${e.id}/session/reset`)).status).toBe(200);
    expect((await call('GET', '/v1/attempt/state', undefined, me.body.token)).status).toBe(401);
    expect((await start(e.id)).status).toBe(201);
  });
  it('the lecturer can read and end the session', async () => {
    const e = await publish();
    expect((await lec.get(`/v1/exams/${e.id}/session`)).body.session).toBeNull();
    await start(e.id);
    expect((await lec.get(`/v1/exams/${e.id}/session`)).body.session.state).toBe('open');
    expect((await lec.post(`/v1/exams/${e.id}/session/end`)).body.session.state).toBe('ended');
    expect((await other.get(`/v1/exams/${e.id}/session`)).status).toBe(404);
  });
});
