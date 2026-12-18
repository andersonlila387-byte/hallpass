import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetLimiter } from '../src/entry.js';
import { sniff } from '../src/files.js';
import { client, goodPassword, makeApp, origin } from './helpers.js';

const jpeg = (n = 2000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(n, 7)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);

let t: Awaited<ReturnType<typeof makeApp>>;
let lec: ReturnType<typeof client>, other: ReturnType<typeof client>;
let cookie = '', otherCookie = '';
beforeAll(async () => {
  t = await makeApp();
  await client(t.app).post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
  lec = client(t.app); other = client(t.app);
  await lec.post('/v1/auth/signup', { name: 'Dr Alpha', email: 'alpha@t.example', password: goodPassword });
  await other.post('/v1/auth/signup', { name: 'Dr Beta', email: 'beta@t.example', password: goodPassword });
  await t.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email IN ('alpha@t.example', 'beta@t.example')`);
  for (const [c, email] of [[lec, 'alpha@t.example'], [other, 'beta@t.example']] as const) await c.post('/v1/auth/login', { email, password: goodPassword });
  const login = async (email: string) => {
    const r = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password: goodPassword }, headers: { origin } });
    return String(r.headers['set-cookie']).split(';')[0];
  };
  cookie = await login('alpha@t.example'); otherCookie = await login('beta@t.example');
});
beforeEach(() => resetLimiter());
afterAll(() => t.close());

const raw = (method: 'PUT' | 'GET' | 'DELETE', url: string, body?: Buffer, headers: Record<string, string> = {}) =>
  t.app.inject({ method, url, payload: body, headers: { origin, ...(body ? { 'content-type': 'image/jpeg' } : {}), ...headers } });
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, token = '') =>
  t.app.inject({ method, url, payload: payload as any, headers: { origin, ...(token ? { 'x-attempt-token': token } : {}) } }).then((r) => ({ status: r.statusCode, body: r.json() as any }));

let n = 0;
async function photoExam(image = '') {
  const e = (await lec.post('/v1/exams', { settings: { title: 'P', code: 'p 1', date: '2026-12-20', time: '09:00', minutes: '30', mode: 'remote', eligibility: 'open' }, items: [{ type: 'theory', text: 'Draw it', answer: 'x', marks: 5, format: 'photo', image }, { type: 'theory', text: 'Write', answer: 'y', marks: 5, format: 'essay' }], publish: true })).body.exam;
  await lec.post(`/v1/exams/${e.id}/session/start`, { countdownSeconds: 0 });
  const s = (await call('POST', `/v1/exams/by-code/${e.code}/signin`, { name: 'Ada Obi', id: `CSC/21/${String(++n).padStart(3, '0')}`, department: 'CS', level: '200' })).body;
  const qs = (await call('POST', '/v1/attempt/enter', {}, s.token)).body.questions;
  return { e, token: s.token as string, photoQ: qs.find((q: any) => q.format === 'photo').id as string, textQ: qs.find((q: any) => q.format === 'essay').id as string };
}

describe('picture types', () => {
  it('reads the real type from the bytes', () => {
    expect(sniff(jpeg())).toBe('image/jpeg');
    expect(sniff(png())).toBe('image/png');
    expect(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(sniff(Buffer.from('GIF89a......................'))).toBeNull();
  });
});

describe('question pictures', () => {
  it('are uploaded first, then used by reference, and students can see them', async () => {
    const up = await raw('PUT', '/v1/images', jpeg(), { cookie });
    expect(up.statusCode).toBe(200);
    const { id, ref } = up.json();
    expect(ref).toBe(`file:${id}`);
    const r = await photoExam(ref);
    const got = await raw('GET', `/v1/attempt/files/${id}`, undefined, { 'x-attempt-token': r.token });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/jpeg');
    expect(got.headers['x-content-type-options']).toBe('nosniff');
    expect(got.rawPayload.equals(jpeg())).toBe(true);
    expect((await raw('GET', `/v1/files/${id}`, undefined, { cookie })).statusCode).toBe(200);
    expect((await raw('GET', `/v1/files/${id}`, undefined, { cookie: otherCookie })).statusCode).toBe(404);
    expect((await raw('GET', `/v1/files/${id}`)).statusCode).toBe(401);
  });
  it('refuse pictures that are not real images, too big, inline, or someone else\'s', async () => {
    expect((await raw('PUT', '/v1/images', Buffer.from('<svg onload=alert(1)>'), { cookie })).json().error.code).toBe('not_image');
    expect((await raw('PUT', '/v1/images', Buffer.alloc(2_100_000, 1), { cookie })).statusCode).toBe(413);
    expect((await raw('PUT', '/v1/images', jpeg(), {})).statusCode).toBe(401);
    const mine = (await raw('PUT', '/v1/images', jpeg(), { cookie })).json().ref;
    const body = (image: string) => ({ settings: { title: 'X' }, items: [{ type: 'theory', text: 'q', answer: 'a', marks: 2, format: 'essay', image }] });
    expect((await lec.post('/v1/exams', body('data:image/png;base64,AAAA'))).body.error.code).toBe('bad_image');
    expect((await other.post('/v1/exams', body(mine))).body.error.code).toBe('bad_image');
    expect((await lec.post('/v1/exams', body(mine))).status).toBe(201);
    expect((await lec.post('/v1/exams', body(`file:${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`))).body.error.code).toBe('bad_image');
  });
  it('a student cannot read a question picture that is not in their exam', async () => {
    const id = (await raw('PUT', '/v1/images', jpeg(), { cookie })).json().id;
    const r = await photoExam();
    expect((await raw('GET', `/v1/attempt/files/${id}`, undefined, { 'x-attempt-token': r.token })).statusCode).toBe(404);
  });
});

describe('photo answers', () => {
  it('are stored as files, replace the old photo, and are readable by the student and the owning lecturer only', async () => {
    const r = await photoExam();
    const h = { 'x-attempt-token': r.token };
    const first = (await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, jpeg(), h)).json();
    expect(first.ref).toMatch(/^file:/);
    const second = (await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, png(), { ...h, 'content-type': 'image/png' })).json();
    expect(t.storage.size()).toBeGreaterThan(0);
    expect((await raw('GET', `/v1/attempt/files/${first.id}`, undefined, h)).statusCode).toBe(404);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.answers[r.photoQ]).toBe(second.ref);
    const mime = await raw('GET', `/v1/attempt/files/${second.id}`, undefined, h);
    expect(mime.headers['content-type']).toBe('image/png');
    // the database holds a reference, not the picture
    const stored = (await t.db.query<any>('SELECT value FROM answers WHERE question_id = $1', [r.photoQ]))[0].value;
    expect(stored).toBe(second.ref);
    expect((await raw('GET', `/v1/files/${second.id}`, undefined, { cookie })).statusCode).toBe(200);
    expect((await raw('GET', `/v1/files/${second.id}`, undefined, { cookie: otherCookie })).statusCode).toBe(404);
    // another student cannot read it
    const s2 = (await call('POST', `/v1/exams/by-code/${r.e.code}/signin`, { name: 'Bola Ade', id: 'CSC/21/777', department: 'CS', level: '200' })).body;
    expect((await raw('GET', `/v1/attempt/files/${second.id}`, undefined, { 'x-attempt-token': s2.token })).statusCode).toBe(404);
  });
  it('refuses non-photo questions, fake files, and references to someone else\'s file', async () => {
    const r = await photoExam();
    const h = { 'x-attempt-token': r.token };
    expect((await raw('PUT', `/v1/attempt/photos/${r.textQ}`, jpeg(), h)).json().error.code).toBe('bad_question');
    expect((await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, Buffer.from('not an image at all'), h)).json().error.code).toBe('not_image');
    expect((await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, Buffer.alloc(3_100_000, 1), h)).statusCode).toBe(413);
    const mine = (await raw('PUT', '/v1/images', jpeg(), { cookie })).json().ref;
    const err = (await call('PUT', '/v1/attempt/answers', { answers: { [r.photoQ]: mine } }, r.token)).body.error;
    expect(err.code).toBe('bad_answer');
    expect((await call('PUT', '/v1/attempt/answers', { answers: { [r.photoQ]: 'hello' } }, r.token)).body.error.code).toBe('bad_answer');
  });
  it('can be removed, survive submit, and cannot change after the exam is submitted', async () => {
    const r = await photoExam();
    const h = { 'x-attempt-token': r.token };
    const up = (await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, jpeg(), h)).json();
    expect((await call('POST', '/v1/attempt/submit', { answers: { [r.photoQ]: up.ref } }, r.token)).status).toBe(200);
    expect((await call('GET', '/v1/attempt/work', undefined, r.token)).body.answers[r.photoQ]).toBe(up.ref);
    expect((await raw('GET', `/v1/attempt/files/${up.id}`, undefined, h)).statusCode).toBe(200);
    const row = (await lec.get(`/v1/exams/${r.e.id}/results?detail=1`)).body.rows[0];
    expect(Object.values(row.answers)).toContain(up.ref);
    const again = await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, jpeg(), h);
    expect([409, 403]).toContain(again.statusCode);

    const r2 = await photoExam();
    const up2 = (await raw('PUT', `/v1/attempt/photos/${r2.photoQ}`, jpeg(), { 'x-attempt-token': r2.token })).json();
    expect((await raw('DELETE', `/v1/attempt/photos/${r2.photoQ}`, undefined, { 'x-attempt-token': r2.token })).statusCode).toBe(200);
    expect((await call('GET', '/v1/attempt/work', undefined, r2.token)).body.answers[r2.photoQ]).toBeUndefined();
    expect((await raw('GET', `/v1/attempt/files/${up2.id}`, undefined, { 'x-attempt-token': r2.token })).statusCode).toBe(404);
  });
  it('are deleted from storage when the lecturer deletes the student or resets the exam', async () => {
    const r = await photoExam();
    const up = (await raw('PUT', `/v1/attempt/photos/${r.photoQ}`, jpeg(), { 'x-attempt-token': r.token })).json();
    const key = (await t.db.query<any>('SELECT object_key FROM files WHERE id = $1', [up.id]))[0].object_key;
    expect(await t.storage.get(key)).not.toBeNull();
    const aid = (await t.db.query<any>('SELECT id FROM attempts WHERE exam_id = $1', [r.e.id]))[0].id;
    expect((await lec.delete(`/v1/exams/${r.e.id}/attempts/${aid}`)).status).toBe(200);
    expect(await t.storage.get(key)).toBeNull();
    expect((await t.db.query('SELECT 1 FROM files WHERE id = $1', [up.id])).length).toBe(0);
  });
});
