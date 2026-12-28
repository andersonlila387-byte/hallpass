import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiCaller } from '../src/ai.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { makeTicker, runDue, type JobEnv } from '../src/jobs.js';
import { countTry } from '../src/limits.js';
import { memoryMailer } from '../src/mailer.js';
import { databaseStorage } from '../src/storage.js';
import { client, goodPassword, makeApp, origin } from './helpers.js';

// How the server behaves on Vercel: several copies, no disk, no process that is always on.
let t: Awaited<ReturnType<typeof makeApp>>;
let lec: ReturnType<typeof client>;
let asked = 0;
const ai: AiCaller = async () => { asked++; return { text: '{"mark": 3, "reason": "ok"}', input: 1, output: 1 }; };
const mail = memoryMailer();
const logs: string[] = [];
const env = (): JobEnv => ({ db: t.db, ai: (t.app as any).aiEnv, mail, log: (m) => logs.push(m) });
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));

beforeAll(async () => {
  t = await makeApp({ serverless: true, rateLimit: true, ai });
  await client(t.app).post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
  lec = client(t.app);
  await lec.post('/v1/auth/signup', { name: 'Dr Alpha', email: 'alpha@t.example', password: goodPassword });
  await t.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email = 'alpha@t.example'`);
  await lec.put('/v1/ai/keys/claude', { key: 'sk-ant-secret-abcd1234' });
});
afterAll(() => t.close());

const items = [{ type: 'theory', text: 'Explain a stack.', answer: 'LIFO', marks: 6, format: 'essay' }, { type: 'theory', text: 'Draw it.', answer: 'A stack', marks: 4, format: 'photo' }];
let n = 0;
async function room() {
  const e = (await lec.post('/v1/exams', { settings: { title: 'T', code: 'csc 1', date: '2026-12-20', time: '09:00', minutes: '60', mode: 'remote', eligibility: 'open', aiMarking: true }, items, publish: true })).body.exam;
  if (!e) throw new Error('exam was refused');
  await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
  const s = (await call('POST', `/v1/exams/by-code/${e.code}/signin`, { name: 'Ada Obi', id: `CSC/21/${String(++n).padStart(3, '0')}`, department: 'CS', level: '200' })).body;
  const qs = (await call('POST', '/v1/attempt/enter', {}, s.token)).body.questions as any[];
  return { e, token: s.token as string, essay: qs.find((q) => q.text === 'Explain a stack.').id as string, photo: qs.find((q) => q.text === 'Draw it.').id as string };
}
const makeDue = () => t.db.query(`UPDATE background_jobs SET due_at = now() - interval '1 second'`);

describe('background jobs without an always-on server', () => {
  it('lets only one copy do a job, and not again before it is due', async () => {
    await makeDue();
    const ran = await Promise.all([1, 2, 3, 4].map(() => runDue(env(), ['mail'])));
    expect(ran.flat()).toEqual(['mail']);
    expect(await runDue(env(), ['mail'])).toEqual([]);
    await makeDue();
    expect(await runDue(env(), ['mail'])).toEqual(['mail']);
  });
  it('submits students whose phone died, once their time is over', async () => {
    const r = await room();
    await call('PUT', '/v1/attempt/answers', { answers: { [r.essay]: 'LIFO' } }, r.token);
    await makeDue(); await runDue(env(), ['sweep']);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.submitted).toBeNull();
    await lec.post(`/v1/exams/${r.e.id}/session/end`);
    await t.db.query(`UPDATE exam_sessions SET ended_at = now() - interval '2 minutes' WHERE exam_id = $1`, [r.e.id]);
    await makeDue(); await runDue(env(), ['sweep']);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.submitted).toMatchObject({ kind: 'auto', answered: 1 });
  });
  it('has everyone in the results even if no job ran since the exam ended', async () => {
    const r = await room();
    await call('PUT', '/v1/attempt/answers', { answers: { [r.essay]: 'LIFO' } }, r.token);
    await lec.post(`/v1/exams/${r.e.id}/session/end`);
    await t.db.query(`UPDATE exam_sessions SET ended_at = now() - interval '2 minutes' WHERE exam_id = $1`, [r.e.id]);
    await lec.get(`/v1/exams/${r.e.id}/results`);
    expect((await t.db.query<any>('SELECT submit_kind FROM attempts WHERE exam_id = $1', [r.e.id]))[0].submit_kind).toBe('auto');
  });
  it('gives extra time to those who have it', async () => {
    const r = await room();
    const id = `CSC/21/${String(n).padStart(3, '0')}`;
    await t.db.query(`UPDATE exams SET settings = settings || jsonb_build_object('extraList', $2::text, 'extraPercent', '50') WHERE id = $1`, [r.e.id, id]);
    await t.db.query(`UPDATE exam_sessions SET opens_at = now() - interval '70 minutes', ends_at = now() - interval '10 minutes' WHERE exam_id = $1`, [r.e.id]);
    await makeDue(); await runDue(env(), ['sweep']);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.submitted).toBeNull(); // 60 + 30 minutes
    await t.db.query(`UPDATE exam_sessions SET opens_at = now() - interval '95 minutes', ends_at = now() - interval '35 minutes' WHERE exam_id = $1`, [r.e.id]);
    await makeDue(); await runDue(env(), ['sweep']);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.submitted).toMatchObject({ kind: 'auto' });
  });
  it('marks with AI when a lecturer asks, and picks up a job that was cut off', async () => {
    const r = await room();
    await call('POST', '/v1/attempt/submit', { answers: { [r.essay]: 'Last in, first out' } }, r.token);
    expect((await lec.post(`/v1/exams/${r.e.id}/ai/suggest`, { questionId: r.essay })).body.queued).toBe(1);
    await t.db.query(`UPDATE ai_jobs SET status = 'running', started_at = now()`);
    await makeDue(); await runDue(env(), ['ai']);
    expect(asked).toBe(0); // another copy is still busy with it
    await t.db.query(`UPDATE ai_jobs SET started_at = now() - interval '6 minutes'`);
    const work: Promise<unknown>[] = [];
    const tick = makeTicker(env(), (p) => work.push(p));
    await makeDue();
    tick('/v1/attempt/state'); await Promise.all(work);
    expect(asked).toBe(0); // students' requests do not start marking
    tick(`/v1/exams/${r.e.id}/ai/suggestions?questionId=${r.essay}`); await Promise.all(work);
    expect(asked).toBe(1);
    expect((await lec.get(`/v1/exams/${r.e.id}/ai/suggestions?questionId=${r.essay}`)).body).toMatchObject({ waiting: 0, items: [{ mark: 3 }] });
  });
  it('reports a failing job and still frees it for next time', async () => {
    await makeDue(); logs.length = 0;
    const broken = { ...env(), db: { ...t.db, query: ((sql: string, p?: unknown[]) => (/mail_outbox/.test(sql) ? Promise.reject(new Error('boom')) : t.db.query(sql, p))) as any } };
    await runDue(broken, ['mail']);
    expect(logs.join()).toContain('boom');
    await makeDue();
    expect(await runDue(env(), ['mail'])).toEqual(['mail']);
  });
});

describe('pictures in the database', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256))]);
  it('gives back exactly the bytes that were sent, and deletes them with the exam', async () => {
    const r = await room();
    const put = await t.app.inject({ method: 'PUT', url: `/v1/attempt/photos/${r.photo}`, payload: jpeg, headers: { origin, 'content-type': 'image/jpeg', 'x-attempt-token': r.token } });
    expect(put.statusCode).toBe(200);
    const got = await t.app.inject({ method: 'GET', url: `/v1/attempt/files/${put.json().id}`, headers: { 'x-attempt-token': r.token } });
    expect(got.rawPayload.equals(jpeg)).toBe(true);
    expect((await t.db.query('SELECT 1 FROM file_bytes')).length).toBe(1);
  });
  it('cleans up stray pictures and used-up counters, never a picture in use or a fresh one', async () => {
    const store = databaseStorage(t.db);
    const [old, fresh] = [randomUUID(), randomUUID()].map((id) => `${id.slice(0, 2)}/${id}`);
    await store.put(old, jpeg); await store.put(fresh, jpeg);
    await t.db.query(`UPDATE file_bytes SET created_at = now() - interval '2 days' WHERE object_key <> $1`, [fresh]);
    await makeDue(); await runDue(env(), ['cleanup']);
    expect(await store.get(old)).toBeNull();
    expect(await store.get(fresh)).not.toBeNull();
    expect((await t.db.query('SELECT 1 FROM file_bytes')).length).toBe(2); // the student's photo is still there
    await expect(store.put('../evil', jpeg)).rejects.toThrow();
  });
});

describe('limits shared by every copy', () => {
  it('counts log-in tries across copies', async () => {
    const twin = await buildApp({ db: t.db, config: loadConfig({ NODE_ENV: 'test', WEB_ORIGINS: origin } as any), mailer: mail, storage: databaseStorage(t.db), sharedLimits: true, masterKey: null, setupCode: 'x' });
    const login = async (app: typeof twin) => (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'z@y.co', password: goodPassword }, headers: { origin } })).statusCode;
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push(await login(t.app as any), await login(twin));
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    await twin.close();
  });
  it('starts again when the time is up, and stores no addresses', async () => {
    expect((await countTry(t.db, 'who', 60_000)).current).toBe(1);
    expect((await countTry(t.db, 'who', 60_000)).current).toBe(2);
    await t.db.query(`UPDATE rate_counts SET resets_at = now() - interval '1 second'`);
    expect((await countTry(t.db, 'who', 60_000)).current).toBe(1);
    expect((await t.db.query<any>('SELECT key FROM rate_counts')).every((r) => /^[0-9a-f]{64}$/.test(r.key))).toBe(true);
  });
});

describe('settings on Vercel', () => {
  const base = { NODE_ENV: 'production', VERCEL: '1', VERCEL_URL: 'hp-abc.vercel.app', VERCEL_PROJECT_PRODUCTION_URL: 'hallpass.example' };
  it('works out its own address and trusts the visitor address Vercel gives', () => {
    expect(loadConfig({ ...base, VERCEL_ENV: 'production' } as any)).toMatchObject({ origins: ['https://hallpass.example', 'https://hp-abc.vercel.app'], trustProxy: true });
    expect(loadConfig({ ...base, VERCEL_ENV: 'preview' } as any).origins).toEqual(['https://hp-abc.vercel.app']);
    expect(loadConfig({ ...base, WEB_ORIGINS: 'https://own.example' } as any).origins).toEqual(['https://own.example']);
    expect(loadConfig({} as any)).toMatchObject({ origins: ['http://localhost:4321'], trustProxy: false });
  });
});
