import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import nodemailer from 'nodemailer';
import { flushOutbox, outboxCounts, reliableMailer, smtpMailer, type Mail, type Mailer } from '../src/mailer.js';
import { resetLimiter } from '../src/entry.js';
import { client, goodPassword, makeApp } from './helpers.js';

let t: Awaited<ReturnType<typeof makeApp>>;
beforeAll(async () => { t = await makeApp(); });
beforeEach(async () => { resetLimiter(); await t.db.query('DELETE FROM mail_outbox'); });
afterAll(() => t.close());

const mail: Mail = { to: 'lecturer@school.test', subject: 'Confirm your email for HallPass', text: 'Open https://example.test/verify?token=abc' };
function flaky(failures: number) {
  const sent: Mail[] = [];
  let left = failures;
  const m: Mailer = { async send(x) { if (left-- > 0) throw new Error('connection refused'); sent.push(x); } };
  return { m, sent };
}
const row = async () => (await t.db.query<any>('SELECT * FROM mail_outbox ORDER BY id DESC LIMIT 1'))[0];

describe('SMTP message', () => {
  it('is built with the From address, one recipient, plain text, and no way to inject extra headers', async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const out: any[] = [];
    const orig = transport.sendMail.bind(transport);
    transport.sendMail = (async (o: any) => { const r: any = await orig(o); out.push(JSON.parse(r.message)); return r; }) as any;
    await smtpMailer(transport, 'HallPass <no-reply@school.test>').send(mail);
    expect(out[0]).toMatchObject({ subject: mail.subject, text: mail.text });
    expect(out[0].from.address).toBe('no-reply@school.test');
    expect(out[0].to).toHaveLength(1);
    expect(out[0].to[0].address).toBe('lecturer@school.test');
    expect(out[0].headers['Auto-Submitted']).toBe('auto-generated');
    // a subject with line breaks cannot add a Bcc header
    await smtpMailer(transport, 'HallPass <no-reply@school.test>').send({ ...mail, subject: 'Hi\r\nBcc: victim@x.test' });
    expect(out[1].bcc).toBeUndefined();
    expect(JSON.stringify(out[1].headers)).not.toMatch(/victim/);
  });
});

describe('reliable delivery', () => {
  it('sends straight away when the mail service is fine, and leaves nothing behind', async () => {
    const { m, sent } = flaky(0);
    await reliableMailer(t.db, m).send(mail);
    expect(sent).toHaveLength(1);
    expect((await outboxCounts(t.db)).waiting).toBe(0);
  });

  it('does not fail the request when the service is down, keeps the message, and sends it on a later try', async () => {
    const { m, sent } = flaky(3);
    await expect(reliableMailer(t.db, m).send(mail)).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
    expect((await outboxCounts(t.db)).waiting).toBe(1);
    expect((await row()).last_error).toMatch(/connection refused/);

    expect(await flushOutbox(t.db, m)).toBe(0); // not due yet
    await t.db.query(`UPDATE mail_outbox SET next_attempt_at = now() - interval '1 second'`);
    expect(await flushOutbox(t.db, m)).toBe(0); // second failure
    await t.db.query(`UPDATE mail_outbox SET next_attempt_at = now() - interval '1 second'`);
    expect(await flushOutbox(t.db, m)).toBe(0); // third failure
    const r = await row();
    expect(r.attempts).toBe(3);
    expect(new Date(r.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000); // backed off
    await t.db.query(`UPDATE mail_outbox SET next_attempt_at = now() - interval '1 second'`);
    expect(await flushOutbox(t.db, m)).toBe(1); // works now
    expect(sent).toEqual([mail]);
    expect(await outboxCounts(t.db)).toEqual({ waiting: 0, failed: 0 });
  });

  it('gives up after several tries and clears the message text', async () => {
    const { m } = flaky(1000);
    await reliableMailer(t.db, m).send(mail);
    for (let i = 0; i < 8; i++) { await t.db.query(`UPDATE mail_outbox SET next_attempt_at = now() - interval '1 second' WHERE status = 'waiting'`); await flushOutbox(t.db, m); }
    expect(await outboxCounts(t.db)).toEqual({ waiting: 0, failed: 1 });
    const r = await row();
    expect(r.body).toBe(''); // the link in it is no longer kept
    await t.db.query(`DELETE FROM mail_outbox`);
  });

  it('a sign-up still works while the mail service is down, and the verification mail arrives later', async () => {
    const { m, sent } = flaky(1);
    let wrapped: Mailer;
    const t2 = await makeApp({ mailer: { send: (x) => wrapped.send(x) } });
    wrapped = reliableMailer(t2.db, m);
    const c = client(t2.app);
    const r = await c.post('/v1/auth/signup', { name: 'Dr Late', email: 'late@t.example', password: goodPassword });
    expect(r.status).toBe(202);
    expect(sent).toHaveLength(0);
    expect((await outboxCounts(t2.db)).waiting).toBe(1);
    await t2.db.query(`UPDATE mail_outbox SET next_attempt_at = now() - interval '1 second'`);
    expect(await flushOutbox(t2.db, m)).toBe(1);
    expect(sent[0].to).toBe('late@t.example');
    expect(sent[0].text).toMatch(/verify\?token=/);
    await t2.close();
  });
});

describe('admin mail settings', () => {
  const used: { host: string; user: string; pass: string; security: string; port: number }[] = [];
  const delivered: any[] = [];
  let failWith = '';
  const factory = (cfg: any) => ({
    async sendMail(o: any) { used.push(cfg); if (failWith) throw new Error(failWith); delivered.push(o); return {} as any; },
    async verify() { return true as const; },
  });
  let a: Awaited<ReturnType<typeof makeApp>>, admin: ReturnType<typeof client>, lec: ReturnType<typeof client>;
  const good = { host: 'smtp.example.com', port: 465, security: 'ssl', user: 'apikey', pass: 'S3cret-pass-123', from: 'HallPass <no-reply@school.edu.ng>' };
  beforeAll(async () => {
    a = await makeApp({ mailFactory: factory as any });
    admin = client(a.app); lec = client(a.app);
    await admin.post('/v1/setup', { code: 'TESTCODE-123', name: 'Admin', email: 'admin@t.example', password: goodPassword, verifyEmail: false });
    await lec.post('/v1/auth/signup', { name: 'Dr A', email: 'a@t.example', password: goodPassword });
    await a.db.query(`UPDATE users SET status = 'active', email_verified_at = now() WHERE email = 'a@t.example'`);
    await lec.post('/v1/auth/login', { email: 'a@t.example', password: goodPassword });
  });
  afterAll(() => a.close());
  beforeEach(() => { resetLimiter(); used.length = 0; delivered.length = 0; failWith = ''; });

  it('starts with nothing set up, and only the admin can see or change it', async () => {
    expect((await admin.get('/v1/admin/mail')).body).toMatchObject({ source: 'none', smtp: null, canSavePassword: true, waiting: 0, failed: 0 });
    expect((await lec.get('/v1/admin/mail')).status).toBe(403);
    expect((await lec.put('/v1/admin/mail', good)).status).toBe(403);
    expect((await lec.post('/v1/admin/mail/test', { to: 'x@y.test' })).status).toBe(403);
    expect((await client(a.app).get('/v1/admin/mail')).status).toBe(401);
  });

  it('rejects bad input', async () => {
    expect((await admin.put('/v1/admin/mail', { ...good, host: 'bad host!' })).status).toBe(400);
    expect((await admin.put('/v1/admin/mail', { ...good, port: 99999 })).status).toBe(400);
    expect((await admin.put('/v1/admin/mail', { ...good, from: 'no-address' })).status).toBe(400);
    expect((await admin.put('/v1/admin/mail', { ...good, from: 'A <a@b.co>\r\nBcc: x@y.co' })).status).toBe(400);
    expect((await admin.put('/v1/admin/mail', { ...good, pass: undefined })).body.error.code).toBe('password_needed');
  });

  it('saves settings with the password encrypted, and never sends the password back', async () => {
    const r = await admin.put('/v1/admin/mail', good);
    expect(r.body).toMatchObject({ source: 'database', smtp: { host: 'smtp.example.com', port: 465, security: 'ssl', user: 'apikey', hasPassword: true } });
    expect(JSON.stringify((await admin.get('/v1/admin/mail')).body)).not.toContain('S3cret');
    const stored = JSON.stringify((await a.db.query<any>(`SELECT value FROM settings WHERE key = 'smtp'`))[0].value);
    expect(stored).not.toContain('S3cret');
    expect((await a.db.query<any>(`SELECT 1 FROM audit WHERE action = 'mail.settings' AND detail::text LIKE '%S3cret%'`)).length).toBe(0);
  });

  it('uses the saved settings (with the real password) for the test message, and for the app\'s own emails', async () => {
    expect((await admin.post('/v1/admin/mail/test', { to: 'me@school.test' })).body.ok).toBe(true);
    expect(used[0]).toMatchObject({ host: 'smtp.example.com', user: 'apikey', pass: 'S3cret-pass-123', port: 465 });
    expect(delivered[0]).toMatchObject({ to: 'me@school.test', from: 'HallPass <no-reply@school.edu.ng>' });
    // an ordinary email from the app goes the same way
    await a.app.mail.send({ to: 'new@t.example', subject: 'Hello', text: 'x' });
    expect(delivered.at(-1)).toMatchObject({ to: 'new@t.example' });
    expect(used.at(-1)!.pass).toBe('S3cret-pass-123');
  });

  it('keeps the saved password when the form leaves it blank, and replaces it when one is typed', async () => {
    await admin.put('/v1/admin/mail', { ...good, pass: undefined, port: 587, security: 'starttls' });
    await admin.post('/v1/admin/mail/test', { to: 'me@school.test' });
    expect(used[0]).toMatchObject({ port: 587, security: 'starttls', pass: 'S3cret-pass-123' });
    used.length = 0;
    await admin.put('/v1/admin/mail', { ...good, pass: 'New-pass-456' });
    await admin.post('/v1/admin/mail/test', { to: 'me@school.test' });
    expect(used[0].pass).toBe('New-pass-456');
  });

  it('can test what is typed in the form without saving it', async () => {
    const same = await admin.post('/v1/admin/mail/test', { to: 'me@school.test', settings: { ...good, port: 2525, pass: undefined } });
    expect(same.body.ok).toBe(true);
    expect(used[0]).toMatchObject({ host: 'smtp.example.com', port: 2525, pass: 'New-pass-456' }); // blank password: the saved one
    // The saved password is never sent to a different server, so a form cannot be used to steal it.
    await admin.post('/v1/admin/mail/test', { to: 'me@school.test', settings: { ...good, host: 'other.example.com', pass: undefined } });
    expect(used[1]).toMatchObject({ host: 'other.example.com', pass: '' });
    expect((await admin.get('/v1/admin/mail')).body.smtp.host).toBe('smtp.example.com'); // nothing was saved
  });

  it('reports the mail service\'s own error when it refuses', async () => {
    failWith = 'Invalid login: 535 Authentication failed';
    const r = await admin.post('/v1/admin/mail/test', { to: 'me@school.test' });
    expect(r.status).toBe(502);
    expect(r.body.error.message).toContain('535 Authentication failed');
    expect(r.body.error.message).not.toContain('New-pass');
  });

  it('can be removed, which goes back to printing emails', async () => {
    expect((await admin.delete('/v1/admin/mail')).body).toMatchObject({ source: 'none', smtp: null });
  });
});
