import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Db } from './db.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Applies every .sql file in migrations/ once, in name order. Safe to run on every start. */
export async function migrate(db: Db): Promise<string[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query<{ name: string }>('SELECT name FROM _migrations')).map((r) => r.name));
  const applied: string[] = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    // One simple-protocol request with several statements runs as a single transaction, so a failure leaves nothing half-applied.
    const record = `INSERT INTO _migrations (name) VALUES ('${file.replace(/'/g, "''")}')`;
    await db.exec(`${sql}\n;\n${record};`).catch((e) => { throw new Error(`Migration ${file} failed: ${e.message}`); });
    applied.push(file);
  }
  return applied;
}
