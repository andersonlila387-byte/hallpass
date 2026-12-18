import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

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

export function memoryStorage(): Storage & { size: () => number } {
  const m = new Map<string, Buffer>();
  return {
    async put(key, data) { m.set(key, data); },
    async get(key) { return m.get(key) ?? null; },
    async remove(key) { m.delete(key); },
    size: () => m.size,
  };
}
