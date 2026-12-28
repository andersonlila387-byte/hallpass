import { afterAll, beforeAll, expect, it } from 'vitest';
import { sha256 } from '../src/security.js';
import { client, goodPassword, makeApp, origin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => { t = await makeApp({ rateLimit: true }); });
afterAll(() => t.close());

it('slows down repeated sign-in attempts from one place', async () => {
  const c = client(t.app);
  const codes: number[] = [];
  for (let i = 0; i < 14; i++) codes.push((await c.post('/v1/auth/login', { email: 'x@y.co', password: 'Whatever-1234' })).status);
  expect(codes.slice(0, 10).every((s) => s === 401)).toBe(true);
  expect(codes.at(-1)).toBe(429);
});

it('counts exam requests per student, so many phones behind one mobile address do not block each other', async () => {
  // Students on mobile data often share one public address. Every request here comes from the same one.
  await t.db.query(`INSERT INTO users (email, name, role, status, password_hash) VALUES ('l@t.example', 'L', 'lecturer', 'active', 'x')`);
  await t.db.query(`INSERT INTO exams (owner_id, code, status, title, course_code) SELECT id, 'LIM001', 'published', 'T', 'T' FROM users WHERE email = 'l@t.example'`);
  const token = (i: number) => `student-token-number-${String(i).padStart(4, '0')}`;
  for (let i = 0; i < 40; i++) await t.db.query(`INSERT INTO attempts (exam_id, student_key, name, status, token_hash) SELECT id, $1, 'Ada', 'in', $2 FROM exams WHERE code = 'LIM001'`, [`S${i}`, sha256(token(i))]);
  const state = async (tok: string) => (await t.app.inject({ method: 'GET', url: '/v1/attempt/state', headers: { origin, 'x-attempt-token': tok } })).statusCode;

  const codes: number[] = [];
  for (let round = 0; round < 20; round++) for (let i = 0; i < 40; i++) codes.push(await state(token(i)));
  expect(codes).toHaveLength(800); // more than the 600 one address used to get
  expect(codes.every((c) => c === 200)).toBe(true);

  // Made-up tokens are still counted together, and running into the limit does not touch real students.
  const fake: number[] = [];
  for (let i = 0; i < 620; i++) fake.push(await state(`made-up-token-number-${i}`));
  expect(fake[0]).toBe(401);
  expect(fake.at(-1)).toBe(429);
  expect(await state(token(1))).toBe(200);

  // The token header does not buy extra tries anywhere else.
  const login = async (i: number) => (await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'z@y.co', password: goodPassword }, headers: { origin, 'x-attempt-token': token(i) } })).statusCode;
  const tries: number[] = [];
  for (let i = 0; i < 14; i++) tries.push(await login(i));
  expect(tries.at(-1)).toBe(429);
});
