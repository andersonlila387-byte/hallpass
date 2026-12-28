// One small interface over two Postgres drivers: PGlite (embedded, for development and tests) and pg (production).
import pg from 'pg';

export type Row = Record<string, any>;
export type Query = <T extends Row = Row>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Db {
  query: Query;
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openPglite(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite'); // large, and not needed in production
  const lite = new PGlite(dir); // no dir = in memory
  await lite.waitReady;
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    exec: async (sql) => { await lite.exec(sql); },
    tx: (fn) => lite.transaction((t) => fn(async (sql, params) => (await t.query(sql, params as any[])).rows as any)),
    close: () => lite.close(),
  };
}

export async function openPostgres(url: string, o: { max?: number; onPool?: (pool: pg.Pool) => void } = {}): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: o.max ?? 10, connectionTimeoutMillis: 15_000, ...(o.onPool ? { idleTimeoutMillis: 5_000 } : {}) });
  // A resting connection can be cut by the other side (Neon sleeps when unused). Without this the whole server would stop.
  pool.on('error', (e) => console.error(`Database connection closed: ${e.message}`));
  o.onPool?.(pool);
  await pool.query('select 1');
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows as any,
    exec: async (sql) => { await pool.query(sql); },
    async tx(fn) {
      const c = await pool.connect();
      let broken = false;
      try {
        await c.query('BEGIN');
        const out = await fn(async (sql, params) => (await c.query(sql, params as any[])).rows as any);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => { broken = true; });
        throw e;
      } finally { c.release(broken); }
    },
    close: () => pool.end(),
  };
}
