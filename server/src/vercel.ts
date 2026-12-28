// Where HallPass starts on Vercel. There is no always-on process: Vercel runs copies of this when requests come in.
// The database tables are brought up to date while deploying (npm run migrate), not here.
import Fastify from 'fastify';
import { attachDatabasePool, waitUntil } from '@vercel/functions';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openPostgres } from './db.js';
import { makeTicker, runDue, type JobEnv } from './jobs.js';
import { sameSecret } from './security.js';
import { databaseStorage } from './storage.js';

void Fastify; // Vercel recognises the server by this import

const config = loadConfig();
if (!config.databaseUrl) throw new Error('DATABASE_URL is missing. Connect the Neon database to this Vercel project.');
const db = await openPostgres(config.databaseUrl, { max: 5, onPool: attachDatabasePool });
const app = await buildApp({ db, config, logger: true, storage: databaseStorage(db), sharedLimits: true });
if (!config.setupCode) app.log.warn('SETUP_CODE is not set, so the admin account cannot be created yet.');
if (!app.aiEnv.master) app.log.warn('AI_MASTER_KEY is not set, so AI keys and mail passwords cannot be saved.');

const jobs: JobEnv = { db, ai: app.aiEnv, mail: app.mail, log: (m) => app.log.info(m) };
const tick = makeTicker(jobs, waitUntil);
app.addHook('onSend', async (req) => { if (!req.url.startsWith('/v1/cron')) tick(req.url); });

/** Vercel calls this once a day (see vercel.json) with the CRON_SECRET. */
app.get('/v1/cron/daily', async (req, reply) => {
  if (!config.cronSecret || !sameSecret(String(req.headers.authorization ?? ''), `Bearer ${config.cronSecret}`)) return reply.status(401).send({ error: { code: 'unauthorized', message: 'Not allowed.' } });
  return { ran: await runDue(jobs, ['sweep', 'mail', 'cleanup', 'ai']) };
});

// Not awaited at the end: Vercel takes over listen() while it loads this file and only starts the server afterwards, so waiting here would hang for ever.
await app.ready();
app.listen({ port: config.port, host: '0.0.0.0' }).catch((e) => { app.log.error(e); process.exit(1); });
