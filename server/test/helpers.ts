import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { randomBytes } from 'node:crypto';
import { openPglite, openPostgres, type Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { memoryMailer } from '../src/mailer.js';
import { databaseStorage, memoryStorage } from '../src/storage.js';

export const origin = 'http://localhost:4321';
export const goodPassword = 'Correct-horse-2026';

/** The embedded Postgres, or, with TEST_DATABASE_URL set, a new database on that real Postgres server (it is dropped afterwards). */
async function openTestDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return openPglite();
  const name = `hp_test_${randomBytes(6).toString('hex')}`;
  const root = await openPostgres(url, { max: 1 });
  await root.exec(`CREATE DATABASE ${name}`);
  const own = new URL(url); own.pathname = `/${name}`;
  const db = await openPostgres(own.toString());
  return { ...db, close: async () => { await db.close(); await root.exec(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await root.close(); } };
}

export async function makeApp(opts: { /** As on Vercel: limits and pictures in the database. */ serverless?: boolean; rateLimit?: boolean; ai?: import('../src/ai.js').AiCaller; masterKey?: Buffer | null; mailer?: import('../src/mailer.js').Mailer; mailFactory?: import('../src/mailer.js').TransportFactory } = {}) {
  const db = await openTestDb();
  await migrate(db);
  const mailer = opts.mailer ?? memoryMailer();
  const config = loadConfig({ NODE_ENV: 'test', WEB_ORIGINS: origin } as any);
  const storage = memoryStorage();
  const app = await buildApp({ db, config, mailer, storage: opts.serverless ? databaseStorage(db) : storage, sharedLimits: opts.serverless, rateLimit: opts.rateLimit ?? false, ai: opts.ai, masterKey: opts.masterKey, mailFactory: opts.mailFactory, setupCode: 'TESTCODE-123' });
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
