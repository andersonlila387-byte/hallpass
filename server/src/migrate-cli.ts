import { loadConfig } from './config.js';
import { openPostgres } from './db.js';
import { openDb } from './open.js';
import { migrate } from './migrate.js';

const config = loadConfig();
if (config.onVercel && !config.migrateUrl) throw new Error('DATABASE_URL is missing. Connect the Neon database to this Vercel project, then deploy again.');
const db = config.migrateUrl ? await openPostgres(config.migrateUrl) : await openDb(config);
console.log('Applied:', (await migrate(db)).join(', ') || 'nothing new');
await db.close();
