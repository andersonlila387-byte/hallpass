import { join } from 'node:path';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { randomBytes } from 'node:crypto';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './errors.js';
import { createMailService, reliableMailer, type MailService, type Mailer, type TransportFactory } from './mailer.js';
import { limitKey } from './attempt.js';
import { tooMany } from './entry.js';
import { countTry, sharedStore } from './limits.js';
import { sha256 } from './security.js';
import { setupRoutes } from './routes/setup.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { accountRoutes, platformRoutes, studentRoutes } from './routes/platform.js';
import { examRoutes } from './routes/exams.js';
import { bankRoutes } from './routes/bank.js';
import { entryRoutes } from './routes/entry.js';
import { runRoutes } from './routes/run.js';
import { workRoutes } from './routes/work.js';
import { monitorRoutes } from './routes/monitor.js';
import { resultsRoutes } from './routes/results.js';
import { aiRoutes } from './routes/ai.js';
import { fileRoutes } from './routes/files.js';
import { diskStorage, memoryStorage, type Storage } from './storage.js';
import { callProvider, loadMasterKey, type AiCaller } from './ai.js';

export interface User { id: string; email: string; name: string; role: 'admin' | 'lecturer'; status: 'unverified' | 'active' | 'suspended'; institution: string; created_at: Date; email_verified_at: Date | null }
export interface Ctx { db: Db; config: Config; mailer: Mailer; setupCode: string; ai: AiCaller; master: Buffer | null; storage: Storage; mail: MailService; /** Counts a try and says whether that is too many. */ tooMany: (key: string, max: number, windowMs: number) => Promise<boolean>; limit: (max: number, window: string) => { config?: { rateLimit: { max: number; timeWindow: string } } } }

declare module 'fastify' {
  interface FastifyRequest { user: User | null }
  interface FastifyInstance { setupCode: string; mail: MailService; aiEnv: import('./ai.js').AiEnv }
}

export const cookieName = 'hp_session';
const hours = 3_600_000;
export const sessionLength = { admin: 8 * hours, lecturer: 14 * 24 * hours };

export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: u.role, status: u.status, institution: u.institution, createdAt: u.created_at });

export const requireUser = async (req: FastifyRequest) => { if (!req.user) throw new HttpError(401, 'sign_in', 'Sign in first.'); };
export const requireAdmin = async (req: FastifyRequest) => {
  if (!req.user) throw new HttpError(401, 'sign_in', 'Sign in first.');
  if (req.user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Only the admin can do this.');
};

export interface Options { db: Db; config: Config; mailer?: Mailer; rateLimit?: boolean; setupCode?: string; logger?: boolean; ai?: AiCaller; masterKey?: Buffer | null; storage?: Storage; mailFactory?: TransportFactory; /** Several copies of the server may run: count strict limits in the database. */ sharedLimits?: boolean }

export async function buildApp(o: Options) {
  const { db, config } = o;
  const app = Fastify({ logger: o.logger ?? false, trustProxy: config.trustProxy, bodyLimit: 1_000_000 });
  const setupCode = o.setupCode ?? config.setupCode ?? randomBytes(9).toString('base64url');
  app.decorate('setupCode', setupCode);
  app.decorateRequest('user', null);

  await app.register(cors, { origin: config.origins, credentials: true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'], maxAge: 600 });
  await app.register(cookie);
  if (o.rateLimit !== false) await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute', keyGenerator: limitKey, ...(o.sharedLimits ? { store: sharedStore(db) as any } : {}) });

  const master = o.masterKey === undefined ? loadMasterKey(config) : o.masterKey;
  const mail = createMailService({ db, master, envUrl: config.smtpUrl, envFrom: config.mailFrom, factory: o.mailFactory });
  app.decorate('mail', mail);
  const ctx: Ctx = {
    db, config, mail, mailer: o.mailer ?? reliableMailer(db, mail, (m) => app.log.warn(m)), setupCode, ai: o.ai ?? callProvider, master,
    storage: o.storage ?? (config.env === 'test' ? memoryStorage() : diskStorage(join(config.dataDir, 'files'))),
    tooMany: o.sharedLimits ? async (key, max, ms) => (await countTry(db, `try|${key}`, ms)).current > max : async (key, max, ms) => tooMany(key, max, ms),
    limit: (max, timeWindow) => (o.rateLimit === false ? {} : { config: { rateLimit: { max, timeWindow } } }),
  };

  // Sign-in state comes from the cookie. Only a hash of the token is stored in the database.
  app.addHook('onRequest', async (req) => {
    const token = req.cookies[cookieName];
    if (!token) return;
    const rows = await db.query<User>(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.status <> 'suspended'`, [sha256(token)]);
    req.user = rows[0] ?? null;
  });

  // Browsers always send Origin on cross-site writes. Refuse any that is not one of our websites.
  const allowed = new Set(config.origins);
  app.addHook('onRequest', async (req) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const origin = req.headers.origin;
    if (origin && !allowed.has(origin)) throw new HttpError(403, 'bad_origin', 'This website is not allowed to use HallPass.');
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    if (req.url.startsWith('/v1/auth') || req.url.startsWith('/v1/admin') || req.url.startsWith('/v1/setup') || req.url.startsWith('/v1/exams') || req.url.startsWith('/v1/bank') || req.url.startsWith('/v1/live') || req.url.startsWith('/v1/overview') || req.url.startsWith('/v1/ai') || req.url.startsWith('/v1/grade-scale') || req.url.startsWith('/v1/attempt') || req.url.includes('/signin')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: { code: err.code, message: err.message, ...err.extra } });
    if (err.statusCode === 429) return reply.status(429).send({ error: { code: 'slow_down', message: 'Too many tries. Wait a little and try again.' } });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: { code: 'bad_request', message: 'The request was not understood.' } });
    req.log.error(err);
    return reply.status(500).send({ error: { code: 'server_error', message: 'Something went wrong on our side.' } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'not_found', message: 'Not found.' } }));

  app.get('/v1/health', async () => {
    const db_ok = await db.query('SELECT 1').then(() => true, () => false);
    return { ok: db_ok, database: db_ok, time: Date.now() };
  });
  app.get('/v1/time', async () => ({ now: Date.now() }));

  await app.register(async (r) => setupRoutes(r, ctx));
  await app.register(async (r) => authRoutes(r, ctx));
  await app.register(async (r) => adminRoutes(r, ctx));
  await app.register(async (r) => platformRoutes(r, ctx));
  await app.register(async (r) => accountRoutes(r, ctx));
  await app.register(async (r) => studentRoutes(r, ctx));
  await app.register(async (r) => examRoutes(r, ctx));
  await app.register(async (r) => bankRoutes(r, ctx));
  await app.register(async (r) => entryRoutes(r, ctx));
  await app.register(async (r) => runRoutes(r, ctx));
  await app.register(async (r) => workRoutes(r, ctx));
  await app.register(async (r) => monitorRoutes(r, ctx));
  await app.register(async (r) => resultsRoutes(r, ctx));
  await app.register(async (r) => aiRoutes(r, ctx));
  await app.register(async (r) => fileRoutes(r, ctx));
  app.decorate('aiEnv', { db, master: ctx.master, caller: ctx.ai });
  return app;
}

/** Starts a session and sets the cookie. The token itself is never stored. */
export async function startSession(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, user: Pick<User, 'id' | 'role'>, token: string) {
  const ms = sessionLength[user.role];
  await ctx.db.query(
    'INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent) VALUES ($1, $2, $3, $4, $5)',
    [user.id, sha256(token), new Date(Date.now() + ms), req.ip, String(req.headers['user-agent'] ?? '').slice(0, 200)]);
  reply.setCookie(cookieName, token, { httpOnly: true, secure: ctx.config.isProd, sameSite: 'lax', path: '/', maxAge: Math.floor(ms / 1000) });
}

export const audit = (db: Db, actor: string | null, action: string, detail: object = {}) =>
  db.query('INSERT INTO audit (actor_id, action, detail) VALUES ($1, $2, $3::jsonb)', [actor, action, JSON.stringify(detail)]);
