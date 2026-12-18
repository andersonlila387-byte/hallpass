import nodemailer, { type Transporter } from 'nodemailer';
import type { Db } from './db.js';
import { openKey, sealKey } from './ai.js';
import { putSetting } from './settings.js';

export interface Mail { to: string; subject: string; text: string }
export interface Mailer { send(mail: Mail): Promise<void>; /** Sends now and throws on failure (for the admin test button). */ sendNow?(mail: Mail): Promise<void> }

/** Development mailer: prints the message so you can click the link. */
export const consoleMailer: Mailer = { async send(m) { console.log(`\n--- email to ${m.to} ---\n${m.subject}\n${m.text}\n--- end ---\n`); } };

/** Test mailer: keeps messages in memory. */
export function memoryMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return { sent, async send(m) { sent.push(m); } };
}

/** Sends through any SMTP service (Brevo, Mailgun, SES, Zoho, a school mail server). `smtpUrl` looks like smtps://user:password@host:465. */
export function smtpTransport(smtpUrl: string): Transporter {
  return nodemailer.createTransport({ url: smtpUrl, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 } as any);
}

export function smtpMailer(transport: Transporter, from: string): Mailer & { check(): Promise<void> } {
  return {
    async send(m) {
      // Subject and address are single line text; nodemailer also refuses line breaks in them.
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text, headers: { 'Auto-Submitted': 'auto-generated' } });
    },
    check: async () => { await transport.verify(); },
  };
}

const RETRY_MINUTES = [1, 5, 15, 60, 240];
const errorText = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 300);

/**
 * Wraps a real mailer so a slow or failing mail service never fails the request (a sign-up still works).
 * A message that cannot be sent now goes to a small outbox and is retried by `startMailWorker`.
 */
export function reliableMailer(db: Db, transport: Mailer, log: (m: string) => void = () => {}): Mailer {
  return {
    sendNow: (m) => transport.send(m),
    async send(m) {
      try { await transport.send(m); }
      catch (e) {
        log(`Email to a lecturer could not be sent now, will retry: ${errorText(e)}`);
        await db.query(`INSERT INTO mail_outbox (to_address, subject, body, next_attempt_at, last_error) VALUES ($1, $2, $3, now() + interval '1 minute', $4)`, [m.to, m.subject, m.text, errorText(e)]);
      }
    },
  };
}

/** Retries what is due. Returns how many were delivered. */
export async function flushOutbox(db: Db, transport: Mailer, log: (m: string) => void = () => {}): Promise<number> {
  const due = await db.query<any>(
    `UPDATE mail_outbox SET next_attempt_at = now() + interval '10 minutes' WHERE id IN (SELECT id FROM mail_outbox WHERE status = 'waiting' AND next_attempt_at <= now() ORDER BY id LIMIT 20) RETURNING *`);
  let sent = 0;
  for (const r of due) {
    try {
      await transport.send({ to: r.to_address, subject: r.subject, text: r.body });
      await db.query('DELETE FROM mail_outbox WHERE id = $1', [r.id]);
      sent++;
    } catch (e) {
      const tries = r.attempts + 1;
      if (tries > RETRY_MINUTES.length + 1) {
        await db.query(`UPDATE mail_outbox SET status = 'failed', attempts = $2, last_error = $3, body = '' WHERE id = $1`, [r.id, tries, errorText(e)]);
        log(`Email gave up after ${tries} tries: ${errorText(e)}`);
      } else {
        await db.query(`UPDATE mail_outbox SET attempts = $2, last_error = $3, next_attempt_at = now() + make_interval(mins => $4) WHERE id = $1`, [r.id, tries, errorText(e), RETRY_MINUTES[tries - 2]]);
      }
    }
  }
  await db.query(`DELETE FROM mail_outbox WHERE status = 'failed' AND created_at < now() - interval '7 days'`);
  return sent;
}

export function startMailWorker(db: Db, transport: Mailer, log: (m: string) => void = () => {}, everyMs = 30_000) {
  let busy = false;
  const t = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await flushOutbox(db, transport, log); } catch (e) { log(`Mail worker failed: ${errorText(e)}`); } finally { busy = false; }
  }, everyMs);
  t.unref();
  return () => clearInterval(t);
}

export const outboxCounts = async (db: Db) => {
  const r = await db.query<{ status: string; n: string }>('SELECT status, count(*) AS n FROM mail_outbox GROUP BY status');
  const n = (s: string) => Number(r.find((x) => x.status === s)?.n ?? 0);
  return { waiting: n('waiting'), failed: n('failed') };
};

/* ---------- Settings kept by the admin (the live mail service) ---------- */

export interface SmtpSettings { host: string; port: number; security: 'ssl' | 'starttls' | 'none'; user: string; pass: string; from: string }
export interface StoredSmtp { host: string; port: number; security: SmtpSettings['security']; user: string; passSealed: string; from: string }
/** What the website may see. The password is never included. */
export interface PublicSmtp { host: string; port: number; security: SmtpSettings['security']; user: string; from: string; hasPassword: boolean }
export type MailTransport = Pick<Transporter, 'sendMail' | 'verify'>;
export type TransportFactory = (s: SmtpSettings) => MailTransport;

export const realFactory: TransportFactory = (s) => nodemailer.createTransport({
  host: s.host, port: s.port, secure: s.security === 'ssl', requireTLS: s.security === 'starttls', ignoreTLS: s.security === 'none',
  auth: s.user || s.pass ? { user: s.user, pass: s.pass } : undefined,
  connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
});

const SEAL_ID = 'platform-smtp';

export interface MailService extends Mailer {
  sendNow(mail: Mail): Promise<void>;
  /** Where the settings come from right now: saved by the admin, the server's environment, or nowhere (emails are printed). */
  source(): Promise<'database' | 'environment' | 'none'>;
  get(): Promise<PublicSmtp | null>;
  save(input: Omit<SmtpSettings, 'pass'> & { pass?: string }): Promise<void>;
  clear(): Promise<void>;
  /** Sends one message and throws the mail service's own error. `candidate` tries settings that are not saved yet. */
  test(to: string, subject: string, text: string, candidate?: Omit<SmtpSettings, 'pass'> & { pass?: string }): Promise<void>;
  /** Called by the server at start-up to log whether the mail service answers. */
  check(): Promise<'ok' | 'none'>;
}

export function createMailService(o: { db: Db; master: Buffer | null; envUrl?: string; envFrom: string; factory?: TransportFactory; fallback?: Mailer }): MailService {
  const { db, master, factory = realFactory } = o;
  const fallback = o.fallback ?? consoleMailer;
  let cache: { at: number; value: StoredSmtp | null } | null = null;

  const stored = async (): Promise<StoredSmtp | null> => {
    if (cache && Date.now() - cache.at < 15_000) return cache.value;
    const rows = await db.query<{ value: StoredSmtp }>(`SELECT value FROM settings WHERE key = 'smtp'`);
    cache = { at: Date.now(), value: rows[0]?.value?.host ? rows[0].value : null };
    return cache.value;
  };
  const open = (s: StoredSmtp): SmtpSettings => {
    if (!master) throw new Error('The server has no master key, so the saved mail password cannot be read.');
    return { host: s.host, port: s.port, security: s.security, user: s.user, from: s.from, pass: s.passSealed ? openKey(master, SEAL_ID, s.passSealed) : '' };
  };
  const mailOf = (s: { from: string }, m: Mail) => ({ from: s.from, to: m.to, subject: m.subject, text: m.text, headers: { 'Auto-Submitted': 'auto-generated' } });

  const viaEnv = () => (o.envUrl ? smtpMailer(smtpTransport(o.envUrl), o.envFrom) : null);

  async function sendNow(m: Mail) {
    const s = await stored();
    if (s) { await factory(open(s)).sendMail(mailOf(s, m)); return; }
    const env = viaEnv();
    if (env) { await env.send(m); return; }
    await fallback.send(m);
  }

  return {
    send: sendNow,
    sendNow,
    async source() { return (await stored()) ? 'database' : o.envUrl ? 'environment' : 'none'; },
    async get() {
      const s = await stored();
      return s ? { host: s.host, port: s.port, security: s.security, user: s.user, from: s.from, hasPassword: !!s.passSealed } : null;
    },
    async save(input) {
      if (!master) throw new Error('no master key');
      const before = await stored();
      const passSealed = input.pass ? sealKey(master, SEAL_ID, input.pass) : before?.passSealed ?? '';
      const value: StoredSmtp = { host: input.host, port: input.port, security: input.security, user: input.user, from: input.from, passSealed };
      await putSetting(db, 'smtp', value);
      cache = null;
    },
    async clear() { await db.query(`DELETE FROM settings WHERE key = 'smtp'`); cache = null; },
    async test(to, subject, text, candidate) {
      const m = { to, subject, text };
      if (candidate) {
        const before = await stored();
        const pass = candidate.pass || (before && before.host === candidate.host && before.user === candidate.user ? open(before).pass : '');
        await factory({ ...candidate, pass }).sendMail(mailOf(candidate, m));
        return;
      }
      await sendNow(m);
    },
    async check() {
      const s = await stored();
      if (s) { await factory(open(s)).verify(); return 'ok'; }
      const env = viaEnv();
      if (env) { await env.check(); return 'ok'; }
      return 'none';
    },
  };
}
