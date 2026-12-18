import { afterAll, beforeAll, expect, it } from 'vitest';
import { client, makeApp } from './helpers.js';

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
