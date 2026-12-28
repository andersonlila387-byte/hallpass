import type { Db } from './db.js';
import { sha256 } from './security.js';

/** Counts one more try for `key` in the database, so the limit holds across every running copy of the server. */
export async function countTry(db: Db, key: string, windowMs: number): Promise<{ current: number; ttl: number }> {
  const r = (await db.query<{ n: number; ttl: string }>(
    `INSERT INTO rate_counts (key, n, resets_at) VALUES ($1, 1, now() + $2 * interval '1 millisecond')
     ON CONFLICT (key) DO UPDATE SET
       n = CASE WHEN rate_counts.resets_at <= now() THEN 1 ELSE rate_counts.n + 1 END,
       resets_at = CASE WHEN rate_counts.resets_at <= now() THEN EXCLUDED.resets_at ELSE rate_counts.resets_at END
     RETURNING n, EXTRACT(EPOCH FROM resets_at - now()) * 1000 AS ttl`, [sha256(key), windowMs]))[0];
  return { current: Number(r.n), ttl: Math.max(0, Math.round(Number(r.ttl))) };
}

type Done = (err: Error | null, res: { current: number; ttl: number } | null) => void;

/** Strict limits (log in, sign up, reset) are few and matter for safety. The roomy ones only stop floods and stay in memory, which costs nothing. */
const SHARED_UP_TO = 20;

/** A store for @fastify/rate-limit. */
export function sharedStore(db: Db) {
  return class SharedStore {
    private memory = new Map<string, { n: number; until: number }>();
    constructor(private o: any = {}) {}
    incr(key: string, done: Done, windowMs: number, max: number) {
      if (max <= SHARED_UP_TO) {
        const route = this.o.routeInfo ? `${this.o.routeInfo.method}${this.o.routeInfo.url}` : '';
        countTry(db, `${route}|${key}`, windowMs).then((r) => done(null, r), (e) => done(e, null));
        return;
      }
      const now = Date.now();
      let c = this.memory.get(key);
      if (!c || c.until <= now) {
        if (this.memory.size > 20_000) for (const [k, v] of this.memory) if (v.until <= now) this.memory.delete(k);
        this.memory.set(key, c = { n: 0, until: now + windowMs });
      }
      c.n++;
      done(null, { current: c.n, ttl: c.until - now });
    }
    child(routeOptions: any) { return new SharedStore(routeOptions); }
  };
}
