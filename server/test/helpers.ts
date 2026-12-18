import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { memoryMailer } from '../src/mailer.js';
import { memoryStorage } from '../src/storage.js';

export const origin = 'http://localhost:4321';
export const goodPassword = 'Correct-horse-2026';

export async function makeApp(opts: { rateLimit?: boolean; ai?: import('../src/ai.js').AiCaller; masterKey?: Buffer | null; mailer?: import('../src/mailer.js').Mailer; mailFactory?: import('../src/mailer.js').TransportFactory } = {}) {
  const db = await openPglite();
  await migrate(db);
  const mailer = opts.mailer ?? memoryMailer();
  const config = loadConfig({ NODE_ENV: 'test', WEB_ORIGINS: origin } as any);
  const storage = memoryStorage();
  const app = await buildApp({ db, config, mailer, storage, rateLimit: opts.rateLimit ?? false, ai: opts.ai, masterKey: opts.masterKey, mailFactory: opts.mailFactory, setupCode: 'TESTCODE-123' });
  return { app, db, mailer: mailer as ReturnType<typeof memoryMailer>, storage, close: async () => { await app.close(); await db.close(); } };
}

/** A tiny browser: keeps the session cookie between calls. */
export function client(app: FastifyInstance) {
  let cookie = '';
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method, url, payload: body as any, headers: { origin, ...(cookie ? { cookie } : {}), ...headers } });
    const set = res.headers['set-cookie'];
    const raw = Array.isArray(set) ? set[0] : set;
    if (raw) cookie = raw.startsWith('hp_session=;') || /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(raw) ? '' : raw.split(';')[0];
    return { status: res.statusCode, body: res.json() as any, headers: res.headers, raw: raw ?? '' };
  };
  return { get: (u: string) => call('GET', u), post: (u: string, b?: unknown, h?: Record<string, string>) => call('POST', u, b ?? {}, h), put: (u: string, b?: unknown) => call('PUT', u, b), patch: (u: string, b?: unknown) => call('PATCH', u, b), get cookie() { return cookie; }, delete: (u: string) => call('DELETE', u) };
}

export const linkToken = (text: string) => text.match(/token=([\w-]+)/)![1];
