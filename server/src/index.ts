import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './open.js';
import { migrate } from './migrate.js';
import { startSweeper } from './work.js';
import { requeueStale, startAiWorker } from './ai.js';
import { startMailWorker } from './mailer.js';

const config = loadConfig();
const db = await openDb(config);
const applied = await migrate(db);
const app = await buildApp({ db, config, logger: true });
if (applied.length) app.log.info(`Applied migrations: ${applied.join(', ')}`);

const needsSetup = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM users WHERE role = 'admin'"))[0].n) === 0;
if (needsSetup) console.log(`\nFirst run. Open the admin set-up page and enter this one-time code:\n\n    ${app.setupCode}\n`);

const stopSweeper = startSweeper(db, (m) => app.log.info(m));
app.mail.check().then(
  (r) => (r === 'ok' ? app.log.info('Email: connected to the mail service.') : app.log.warn(config.isProd ? 'Email: not set up. Emails are only printed here and lecturers cannot verify their address. The admin can add SMTP settings on the Email page.' : 'Email: not set up, emails are printed here.')),
  (e) => app.log.error(`Email: cannot reach the mail service (${e.message}). Messages will be retried.`));
const stopMail = startMailWorker(db, app.mail, (m) => app.log.warn(m));
await requeueStale(db, 0); // this is the only server, so anything still marked as running was cut off
const stopAi = startAiWorker(app.aiEnv, (m) => app.log.info(m));
await app.listen({ port: config.port, host: config.host });

const stop = async () => { stopSweeper(); stopAi(); stopMail(); await app.close(); await db.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
