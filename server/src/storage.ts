import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Db } from './db.js';

/** Where picture bytes are kept. The database only holds a key. A cloud (S3) version can replace the disk one without other changes. */
export interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
}

const safe = (key: string) => /^[0-9a-f]{2}\/[0-9a-f-]{36}$/.test(key);

export function diskStorage(dir: string): Storage {
  const path = (key: string) => { if (!safe(key)) throw new Error('bad storage key'); return join(dir, key); };
  return {
    async put(key, data) { const p = path(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, data, { mode: 0o600 }); },
    async get(key) { try { return await readFile(path(key)); } catch { return null; } },
    async remove(key) { await rm(path(key), { force: true }); },
  };
}

/** For hosting without a disk. Photos are shrunk on the phone first (about 100 to 300 KB each). */
export function databaseStorage(db: Db): Storage {
  return {
    async put(key, data) { if (!safe(key)) throw new Error('bad storage key'); await db.query('INSERT INTO file_bytes (object_key, data) VALUES ($1, $2) ON CONFLICT (object_key) DO UPDATE SET data = EXCLUDED.data', [key, data]); },
    async get(key) { const r = await db.query<{ data: Uint8Array }>('SELECT data FROM file_bytes WHERE object_key = $1', [key]); return r[0] ? Buffer.from(r[0].data) : null; },
    async remove(key) { await db.query('DELETE FROM file_bytes WHERE object_key = $1', [key]); },
  };
}

export function memoryStorage(): Storage & { size: () => number } {
  const m = new Map<string, Buffer>();
  return {
    async put(key, data) { m.set(key, data); },
    async get(key) { return m.get(key) ?? null; },
    async remove(key) { m.delete(key); },
    size: () => m.size,
  };
}
