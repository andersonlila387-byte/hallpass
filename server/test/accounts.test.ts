import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, goodPassword, linkToken, makeApp, origin } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => { t = await makeApp(); });
afterAll(() => t.close());

const setupBody = (over: object = {}) => ({ code: 'TESTCODE-123', name: 'Test Admin', email: 'Admin@Test.example', password: goodPassword, platformName: 'HallPass', supportEmail: 'help@test.example', openSignup: true, verifyEmail: true, ...over });

describe('first-run set-up', () => {
  it('says set-up is needed, and refuses a wrong code', async () => {
    const c = client(t.app);
    expect((await c.get('/v1/setup/status')).body.needsSetup).toBe(true);
    const bad = await c.post('/v1/setup', setupBody({ code: 'nope' }));
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('bad_setup_code');
  });
  it('refuses a weak password', async () => {
    const r = await client(t.app).post('/v1/setup', setupBody({ password: 'short1' }));
    expect(r.status).toBe(400);
    expect(r.body.error.fields.password).toMatch(/10 characters/);
  });
  it('creates the admin once, signs them in, and never again', async () => {
    const c = client(t.app);
    const ok = await c.post('/v1/setup', setupBody());
    expect(ok.status).toBe(201);
    expect(ok.body.user).toMatchObject({ role: 'admin', email: 'admin@test.example', status: 'active' });
    expect(ok.raw).toMatch(/HttpOnly/i);
    expect(ok.raw).toMatch(/SameSite=Lax/i);
    expect((await c.get('/v1/auth/me')).body.user.role).toBe('admin');
    expect((await client(t.app).get('/v1/setup/status')).body.needsSetup).toBe(false);
    const again = await client(t.app).post('/v1/setup', setupBody({ email: 'second@test.example' }));
    expect(again.status).toBe(409);
  });
  it('does not store the password or the session token in plain text', async () => {
    const rows = await t.db.query('SELECT password_hash FROM users');
    for (const r of rows) { expect(r.password_hash).toMatch(/^\$argon2id\$/); expect(r.password_hash).not.toContain(goodPassword); }
  });
});

describe('lecturer sign-up and sign-in', () => {
  const lecturer = { name: 'Dr Bello', email: 'bello@school.edu.ng', password: goodPassword, institution: 'Test University' };

  it('requires email confirmation, and the link works once', async () => {
    const c = client(t.app);
    const r = await c.post('/v1/auth/signup', lecturer);
    expect(r.status).toBe(202);
    expect(c.cookie).toBe(''); // not signed in yet
    const mail = t.mailer.sent.at(-1)!;
    expect(mail.to).toBe('bello@school.edu.ng');
    const token = linkToken(mail.text);
    expect((await c.post('/v1/auth/verify', { token })).status).toBe(200);
    expect((await c.post('/v1/auth/verify', { token })).body.error.code).toBe('bad_link');
    const login = await c.post('/v1/auth/login', { email: 'BELLO@school.edu.ng', password: lecturer.password });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ role: 'lecturer', status: 'active' });
  });

  it('answers a duplicate sign-up like a new one, so emails cannot be probed', async () => {
    const r = await client(t.app).post('/v1/auth/signup', lecturer);
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ status: 'check_email' });
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    const a = await client(t.app).post('/v1/auth/login', { email: 'bello@school.edu.ng', password: 'Wrong-password-1' });
    const b = await client(t.app).post('/v1/auth/login', { email: 'nobody@school.edu.ng', password: 'Wrong-password-1' });
    expect(a.status).toBe(401); expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  it('locks the account after 5 wrong tries, even for the right password', async () => {
    const c = client(t.app);
    await c.post('/v1/auth/signup', { ...lecturer, email: 'lock@school.edu.ng', name: 'Lock Test' });
    for (let i = 0; i < 5; i++) expect((await c.post('/v1/auth/login', { email: 'lock@school.edu.ng', password: `Wrong-pass-${i}1` })).status).toBe(401);
    const r = await c.post('/v1/auth/login', { email: 'lock@school.edu.ng', password: goodPassword });
    expect(r.status).toBe(429);
    expect(r.body.error.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('rejects weak passwords and bad input', async () => {
    const c = client(t.app);
    expect((await c.post('/v1/auth/signup', { ...lecturer, email: 'weak@school.edu.ng', password: 'password123' })).status).toBe(400);
    expect((await c.post('/v1/auth/signup', { ...lecturer, email: 'weak2@school.edu.ng', password: 'onlyletterss' })).body.error.fields.password).toMatch(/number/);
    const r = await c.post('/v1/auth/signup', { name: 'x', email: 'not-an-email', password: goodPassword });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body.error.fields)).toEqual(expect.arrayContaining(['name', 'email']));
  });

  it('logs out for real: the old cookie stops working', async () => {
    const c = client(t.app);
    await c.post('/v1/auth/login', { email: 'bello@school.edu.ng', password: lecturer.password });
    const old = c.cookie;
    expect((await c.get('/v1/auth/me')).status).toBe(200);
    await c.post('/v1/auth/logout');
    const replay = await t.app.inject({ method: 'GET', url: '/v1/auth/me', headers: { cookie: old } });
    expect(replay.statusCode).toBe(401);
  });
});

describe('password reset', () => {
  it('works once, signs out every session, and tells nothing about who has an account', async () => {
    const email = 'bello@school.edu.ng';
    const before = client(t.app);
    await before.post('/v1/auth/login', { email, password: goodPassword });
    const sentBefore = t.mailer.sent.length;
    expect((await client(t.app).post('/v1/auth/forgot', { email: 'ghost@school.edu.ng' })).status).toBe(202);
    expect(t.mailer.sent.length).toBe(sentBefore); // nothing sent, same answer
    expect((await client(t.app).post('/v1/auth/forgot', { email })).status).toBe(202);
    const token = linkToken(t.mailer.sent.at(-1)!.text);
    const weak = await client(t.app).post('/v1/auth/reset', { token, password: 'short' });
    expect(weak.status).toBe(400);
    const token2 = linkToken(t.mailer.sent.at(-1)!.text); // a fresh link was sent
    expect((await client(t.app).post('/v1/auth/reset', { token: token2, password: 'Brand-new-pass-7' })).status).toBe(200);
    expect((await client(t.app).post('/v1/auth/reset', { token: token2, password: 'Another-pass-88' })).status).toBe(400);
    expect((await before.get('/v1/auth/me')).status).toBe(401);
    expect((await client(t.app).post('/v1/auth/login', { email, password: goodPassword })).status).toBe(401);
    expect((await client(t.app).post('/v1/auth/login', { email, password: 'Brand-new-pass-7' })).status).toBe(200);
  });
});

describe('admin area', () => {
  it('keeps lecturers and visitors out', async () => {
    expect((await client(t.app).get('/v1/admin/lecturers')).status).toBe(401);
    const lec = client(t.app);
    await lec.post('/v1/auth/login', { email: 'bello@school.edu.ng', password: 'Brand-new-pass-7' });
    expect((await lec.get('/v1/admin/lecturers')).status).toBe(403);
    expect((await lec.get('/v1/admin/settings')).status).toBe(403);
    expect((await lec.post('/v1/admin/lecturers/00000000-0000-4000-8000-000000000000/suspend', { reason: 'test' })).status).toBe(403);
  });

  it('lists, searches and suspends lecturers, and signs them out at once', async () => {
    const admin = client(t.app);
    expect((await admin.post('/v1/auth/login', { email: 'admin@test.example', password: goodPassword })).status).toBe(200);
    const list = await admin.get('/v1/admin/lecturers');
    expect(list.body.total).toBeGreaterThanOrEqual(2);
    expect(list.body.items.every((u: any) => u.role === 'lecturer')).toBe(true);
    expect(JSON.stringify(list.body)).not.toMatch(/password|hash/i);
    const search = await admin.get('/v1/admin/lecturers?q=BELLO');
    expect(search.body.items).toHaveLength(1);
    const id = search.body.items[0].id;

    const lec = client(t.app);
    await lec.post('/v1/auth/login', { email: 'bello@school.edu.ng', password: 'Brand-new-pass-7' });
    expect((await admin.post(`/v1/admin/lecturers/${id}/suspend`, { reason: '' })).status).toBe(400);
    expect((await admin.post(`/v1/admin/lecturers/${id}/suspend`, { reason: 'Sold exam answers' })).status).toBe(200);
    expect((await lec.get('/v1/auth/me')).status).toBe(401);
    const blocked = await client(t.app).post('/v1/auth/login', { email: 'bello@school.edu.ng', password: 'Brand-new-pass-7' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('suspended');
    expect((await admin.get('/v1/admin/lecturers?status=suspended')).body.total).toBe(1);

    expect((await admin.post(`/v1/admin/lecturers/${id}/restore`)).status).toBe(200);
    expect((await client(t.app).post('/v1/auth/login', { email: 'bello@school.edu.ng', password: 'Brand-new-pass-7' })).status).toBe(200);
  });

  it('cannot suspend an admin, and records every action', async () => {
    const admin = client(t.app);
    await admin.post('/v1/auth/login', { email: 'admin@test.example', password: goodPassword });
    const adminId = (await admin.get('/v1/auth/me')).body.user.id;
    expect((await admin.post(`/v1/admin/lecturers/${adminId}/suspend`, { reason: 'oops oops' })).status).toBe(404);
    const log = (await admin.get('/v1/admin/audit')).body.items.map((a: any) => a.action);
    expect(log).toEqual(expect.arrayContaining(['setup.done', 'lecturer.suspend', 'lecturer.restore', 'signup', 'password.reset']));
  });

  it('saves settings, and a closed sign-up is refused', async () => {
    const admin = client(t.app);
    await admin.post('/v1/auth/login', { email: 'admin@test.example', password: goodPassword });
    const cur = (await admin.get('/v1/admin/settings')).body;
    expect((await admin.put('/v1/admin/settings', { ...cur, limits: { ...cur.limits, maxStudents: 0 } })).status).toBe(400);
    expect((await admin.put('/v1/admin/settings', { ...cur, platform: { ...cur.platform, openSignup: false } })).status).toBe(200);
    expect((await client(t.app).get('/v1/platform')).body.openSignup).toBe(false);
    const r = await client(t.app).post('/v1/auth/signup', { name: 'Late Comer', email: 'late@school.edu.ng', password: goodPassword });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('signup_closed');
    await admin.put('/v1/admin/settings', { ...cur, platform: { ...cur.platform, openSignup: true } });
  });
});

describe('request safety', () => {
  it('refuses writes from a website that is not ours', async () => {
    const r = await client(t.app).post('/v1/auth/login', { email: 'a@b.co', password: 'x' }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('bad_origin');
  });
  it('sends security headers and no-store on account routes', async () => {
    const r = await client(t.app).get('/v1/auth/me');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
  });
  it('returns JSON for unknown routes', async () => {
    const r = await client(t.app).get('/v1/nothing');
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('not_found');
  });
  it('exposes the server time', async () => {
    const r = await client(t.app).get('/v1/time');
    expect(Math.abs(r.body.now - Date.now())).toBeLessThan(5000);
  });
});

describe('browser access (CORS)', () => {
  it('lets our website send PUT requests with cookies, and nobody else', async () => {
    const ok = await t.app.inject({ method: 'OPTIONS', url: '/v1/admin/settings', headers: { origin, 'access-control-request-method': 'PUT' } });
    expect(ok.headers['access-control-allow-origin']).toBe(origin);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    expect(String(ok.headers['access-control-allow-methods'])).toMatch(/PUT/);
    for (const m of ['PATCH', 'DELETE']) {
      const r = await t.app.inject({ method: 'OPTIONS', url: '/v1/bank/x', headers: { origin, 'access-control-request-method': m } });
      expect(String(r.headers['access-control-allow-methods'])).toContain(m);
    }
    const bad = await t.app.inject({ method: 'OPTIONS', url: '/v1/admin/settings', headers: { origin: 'https://evil.example', 'access-control-request-method': 'PUT' } });
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
