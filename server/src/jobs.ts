import type { Db } from './db.js';
import { requeueStale, runJobs, type AiEnv } from './ai.js';
import { flushOutbox, type Mailer } from './mailer.js';
import { sweep } from './work.js';

/**
 * Background work without an always-on server. Ordinary requests set it off: a job runs when it is due, after the answer
 * has been sent. The database hands each job to one copy of the server at a time. A daily call does whatever is left.
 */
export interface JobEnv { db: Db; ai: AiEnv; mail: Mailer; log: (m: string) => void }
export type JobName = 'sweep' | 'mail' | 'ai' | 'cleanup';

const SECOND = 1000;
/** `every`: how long to wait after a run. `lease`: when another copy may take over from one that died. AI stops before Vercel's 5 minutes. */
const jobs: Record<JobName, { every: number; lease: number; run: (e: JobEnv) => Promise<string | void> }> = {
  sweep: { every: 20 * SECOND, lease: 300 * SECOND, run: async (e) => { const n = await sweep(e.db); if (n) return `Auto-submitted ${n} unfinished exam${n === 1 ? '' : 's'}`; } },
  mail: { every: 60 * SECOND, lease: 300 * SECOND, run: async (e) => { await flushOutbox(e.db, e.mail, e.log); } },
  ai: { every: 2 * SECOND, lease: 300 * SECOND, run: async (e) => { await requeueStale(e.db); await runJobs(e.ai, 5000, Date.now() + 200 * SECOND); } },
  cleanup: {
    every: 12 * 3600 * SECOND, lease: 300 * SECOND,
    run: async (e) => {
      await e.db.query('DELETE FROM rate_counts WHERE resets_at < now()');
      await e.db.query('DELETE FROM sessions WHERE expires_at < now()');
      // Pictures whose owner row is gone. The day of waiting protects one that is being uploaded right now.
      await e.db.query(`DELETE FROM file_bytes b WHERE created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM files f WHERE f.object_key = b.object_key)`);
    },
  },
};

async function claim(db: Db, name: JobName): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO background_jobs (name, due_at) VALUES ($1, now() + $2 * interval '1 millisecond')
     ON CONFLICT (name) DO UPDATE SET due_at = EXCLUDED.due_at WHERE background_jobs.due_at <= now() RETURNING name`, [name, jobs[name].lease]);
  return r.length > 0;
}

/** Runs the named jobs that are due. Never throws. Returns the ones this copy ran. */
export async function runDue(env: JobEnv, names: JobName[]): Promise<JobName[]> {
  const ran: JobName[] = [];
  for (const name of names) {
    try {
      if (!(await claim(env.db, name))) continue;
      ran.push(name);
      try { const said = await jobs[name].run(env); if (said) env.log(said); }
      finally { await env.db.query(`UPDATE background_jobs SET due_at = now() + $2 * interval '1 millisecond' WHERE name = $1`, [name, jobs[name].every]); }
    } catch (e) { env.log(`Background job ${name} failed: ${(e as Error).message}`); }
  }
  return ran;
}

/** Called for every request. Asks the database at most once per `every` in each copy, so it adds next to nothing. */
export function makeTicker(env: JobEnv, keepAlive: (p: Promise<unknown>) => void) {
  const next = new Map<JobName, number>();
  return (url: string) => {
    const now = Date.now();
    const wanted: JobName[] = ['sweep', 'mail', 'cleanup'];
    if (url.includes('/ai/')) wanted.unshift('ai');
    for (const name of wanted) {
      if ((next.get(name) ?? 0) > now) continue;
      next.set(name, now + jobs[name].every);
      keepAlive(runDue(env, [name])); // side by side: marking takes minutes and must not hold up the others
    }
  };
}
