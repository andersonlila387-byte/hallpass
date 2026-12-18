import { loadConfig } from './config.js';
import { openDb } from './open.js';
import { migrate } from './migrate.js';

const db = await openDb(loadConfig());
console.log('Applied:', (await migrate(db)).join(', ') || 'nothing new');
await db.close();
