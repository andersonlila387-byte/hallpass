import { randomUUID } from 'node:crypto';
import type { Db, Query } from './db.js';
import { HttpError } from './errors.js';
import type { Storage } from './storage.js';

export const MAX_ANSWER_PHOTO = 3_000_000;
export const MAX_QUESTION_IMAGE = 2_000_000;

const REF = /^file:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const refOf = (id: string) => `file:${id}`;
export const idOfRef = (v: string) => REF.exec(v)?.[1] ?? null;

/** The real type, from the first bytes, never from what the browser claims. SVG and everything else is refused. */
export function sniff(b: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export function readImage(body: unknown, max: number) {
  if (!Buffer.isBuffer(body) || !body.length) throw new HttpError(400, 'no_file', 'Send the picture as the body of the request.');
  if (body.length > max) throw new HttpError(413, 'too_big', 'That picture is too big. Take it again from further away or use a smaller one.');
  const mime = sniff(body);
  if (!mime) throw new HttpError(400, 'not_image', 'That file is not a JPEG, PNG or WebP picture.');
  return { data: body, mime };
}

export async function storeFile(db: Db, storage: Storage, f: { kind: 'question' | 'answer'; ownerId?: string; attemptId?: string; questionId?: string; data: Buffer; mime: string }) {
  const id = randomUUID();
  const key = `${id.slice(0, 2)}/${id}`;
  await storage.put(key, f.data);
  try {
    await db.query('INSERT INTO files (id, kind, owner_id, attempt_id, question_id, object_key, mime, bytes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, f.kind, f.ownerId ?? null, f.attemptId ?? null, f.questionId ?? null, key, f.mime, f.data.length]);
  } catch (e) { await storage.remove(key); throw e; }
  return id;
}

/** Question pictures must be files this lecturer uploaded. Old inline pictures are not accepted any more. */
export async function assertOwnImages(q: { query: Query }, owner: string, images: string[]) {
  const ids = [...new Set(images.filter(Boolean).map((v) => {
    const id = idOfRef(v);
    if (!id) throw new HttpError(400, 'bad_image', 'Upload the picture first, then use it in the question.');
    return id;
  }))];
  if (!ids.length) return;
  const found = await q.query<{ id: string }>(`SELECT id FROM files WHERE kind = 'question' AND owner_id = $1 AND id = ANY($2::uuid[])`, [owner, ids]);
  if (found.length !== ids.length) throw new HttpError(400, 'bad_image', 'One of the pictures was not found. Upload it again.');
}

/** Deletes stored bytes for files already removed from the database. Failures are ignored: a stray file is harmless, a failed request is not. */
export async function dropObjects(storage: Storage, keys: string[]) {
  await Promise.all(keys.map((k) => storage.remove(k).catch(() => {})));
}

export const attemptFileKeys = async (db: Db, where: 'attempt' | 'exam', id: string) =>
  (await db.query<{ object_key: string }>(
    where === 'attempt' ? 'SELECT object_key FROM files WHERE attempt_id = $1' : 'SELECT f.object_key FROM files f JOIN attempts a ON a.id = f.attempt_id WHERE a.exam_id = $1', [id])).map((r) => r.object_key);
