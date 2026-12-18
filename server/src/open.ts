import type { Config } from './config.js';
import { openPglite, openPostgres, type Db } from './db.js';

export const openDb = (c: Config): Promise<Db> => (c.databaseUrl ? openPostgres(c.databaseUrl) : openPglite(c.dataDir));
