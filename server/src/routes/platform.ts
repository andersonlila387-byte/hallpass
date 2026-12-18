import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, publicUser, requireAdmin, requireUser, type Ctx } from '../app.js';
import { getSetting, putSetting } from '../settings.js';
import { normId, stateOf, type SessionRow } from '../entry.js';
import { HttpError, parse } from '../errors.js';

export const reportKinds = ['Cheating tool', 'Spam link', 'Wrong results', 'Harassment', 'Data request', 'Bug'] as const;
const idParam = z.object({ id: z.string().uuid() });
const oneLine = (max: number) => z.string().trim().max(max).refine((v) => !/[\r\n]/.test(v), 'Use a single line.');
const reportBody = z.object({
  kind: z.enum(reportKinds),
  contact: oneLine(200).default(''),
  about: oneLine(200).default(''),
  detail: z.string().trim().min(10, 'Tell us a little more about what happened.').max(4000),
});

/** What an exam is doing right now, as the admin sees it. */
export function examState(status: string, s: SessionRow | null, now = Date.now()): 'draft' | 'scheduled' | 'live' | 'ended' {
  if (status !== 'published') return 'draft';
  const run = stateOf(s, now);
  if (run === 'ended') return 'ended';
  if (run === 'open' || run === 'paused') return 'live';
  return 'scheduled'; // waiting, countdown or cancelled: not running
}

export async function platformRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireAdmin };

  /** Anyone may report a problem. Slowed down, and nothing from the sender is shown as HTML anywhere. */
  app.post('/v1/reports', ctx.limit(5, '1 hour'), async (req, reply) => {
    const b = parse(reportBody, req.body);
    await db.query('INSERT INTO reports (kind, contact, about, detail) VALUES ($1, $2, $3, $4)', [b.kind, b.contact, b.about, b.detail]);
    reply.code(201);
    return { ok: true };
  });

  app.get('/v1/admin/reports', guard, async (req) => {
    const q = parse(z.object({ status: z.enum(['open', 'resolved']).default('open') }), req.query);
    const rows = await db.query<any>(`SELECT r.*, u.name AS resolver FROM reports r LEFT JOIN users u ON u.id = r.resolved_by WHERE r.status = $1 ORDER BY r.created_at DESC LIMIT 200`, [q.status]);
    const counts = await db.query<{ status: string; n: string }>('SELECT status, count(*) AS n FROM reports GROUP BY status');
    return {
      items: rows.map((r) => ({ id: r.id, kind: r.kind, contact: r.contact, about: r.about, detail: r.detail, status: r.status, resolution: r.resolution, resolvedBy: r.resolver, resolvedAt: r.resolved_at, createdAt: r.created_at })),
      counts: { open: Number(counts.find((c) => c.status === 'open')?.n ?? 0), resolved: Number(counts.find((c) => c.status === 'resolved')?.n ?? 0) },
    };
  });

  app.post('/v1/admin/reports/:id/resolve', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    const { note } = parse(z.object({ note: z.string().trim().min(3, 'Write what you did, even one line.').max(1000) }), req.body);
    const rows = await db.query<any>(`UPDATE reports SET status = 'resolved', resolution = $2, resolved_by = $3, resolved_at = now() WHERE id = $1 AND status = 'open' RETURNING kind`, [id, note, req.user!.id]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'No such open report.');
    await audit(db, req.user!.id, 'report.resolve', { report: id, kind: rows[0].kind });
    return { ok: true };
  });

  /** Every exam on the platform, for the admin. No questions or answers are included. */
  app.get('/v1/admin/exams', guard, async (req) => {
    const q = parse(z.object({ q: z.string().trim().max(100).optional() }), req.query);
    const like = q.q ? `%${q.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const rows = await db.query<any>(
      `SELECT e.id, e.title, e.course_code, e.code, e.status, e.settings, e.taken_down_at, e.taken_down_reason, e.created_at, u.name AS owner, u.email AS owner_email,
              s.opens_at, s.ends_at, s.paused_at, s.paused_ms, s.ended, s.cancelled, s.pin, s.venue, s.created_at AS session_created,
              (SELECT count(*) FROM attempts a WHERE a.exam_id = e.id AND a.status = 'in') AS students,
              (SELECT count(*) FROM attempts a WHERE a.exam_id = e.id AND jsonb_array_length(a.flags) > 0) AS flags
       FROM exams e JOIN users u ON u.id = e.owner_id LEFT JOIN exam_sessions s ON s.exam_id = e.id
       WHERE ($1::text IS NULL OR lower(e.title) LIKE $1 OR lower(e.course_code) LIKE $1 OR lower(u.name) LIKE $1)
       ORDER BY e.created_at DESC LIMIT 300`, [like]);
    const now = Date.now();
    return {
      items: rows.map((r) => ({
        id: r.id, code: r.course_code || r.code, title: r.title, owner: r.owner, ownerEmail: r.owner_email,
        state: examState(r.status, r.opens_at ? (r as SessionRow) : null, now),
        students: Number(r.students), flags: Number(r.flags), date: String(r.settings?.date ?? '') || String(r.created_at.toISOString?.() ?? r.created_at).slice(0, 10),
        ai: !!r.ai_marking, takenDown: r.taken_down_at ? r.taken_down_reason || 'No reason given' : null,
      })),
    };
  });

  const takedown = (down: boolean) => async (req: any) => {
    const { id } = parse(idParam, req.params);
    const why = down ? parse(z.object({ reason: z.string().trim().min(3, 'Say why. The lecturer is shown this reason.').max(500) }), req.body).reason : '';
    const rows = await db.query<any>(
      down ? `UPDATE exams SET taken_down_at = now(), taken_down_reason = $2 WHERE id = $1 RETURNING course_code, title`
           : `UPDATE exams SET taken_down_at = NULL, taken_down_reason = '' WHERE id = $1 RETURNING course_code, title`, down ? [id, why] : [id]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'No such exam.');
    await audit(db, req.user.id, down ? 'exam.takedown' : 'exam.restore', { exam: id, code: rows[0].course_code, reason: why });
    return { ok: true };
  };
  app.post('/v1/admin/exams/:id/takedown', guard, takedown(true));
  app.post('/v1/admin/exams/:id/restore', guard, takedown(false));

  /** Totals for the admin Overview page. */
  app.get('/v1/admin/overview', guard, async () => {
    const n = async (sql: string) => Number((await db.query<{ n: string }>(sql))[0].n);
    const lecturers = await db.query<{ status: string; n: string }>(`SELECT status, count(*) AS n FROM users WHERE role = 'lecturer' GROUP BY status`);
    const c = (s: string) => Number(lecturers.find((l) => l.status === s)?.n ?? 0);
    const sessions = await db.query<any>(`SELECT s.*, e.status AS exam_status FROM exam_sessions s JOIN exams e ON e.id = s.exam_id WHERE e.taken_down_at IS NULL AND NOT s.ended AND NOT s.cancelled`);
    const now = Date.now();
    const live = sessions.filter((s) => examState('published', s, now) === 'live');
    const sitting = live.length ? Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM attempts WHERE exam_id = ANY($1::uuid[]) AND status = 'in' AND submitted_at IS NULL`, [live.map((s) => s.exam_id)]))[0].n) : 0;
    const weeks = await db.query<{ w: string; n: string }>(
      `SELECT to_char(date_trunc('week', created_at), 'YYYY-MM-DD') AS w, count(*) AS n FROM users WHERE role = 'lecturer' AND created_at >= date_trunc('week', now()) - interval '11 weeks' GROUP BY 1`);
    const start = new Date(); start.setUTCHours(0, 0, 0, 0); start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7) - 77);
    const signups = Array.from({ length: 12 }, (_, i) => { const d = new Date(start.getTime() + i * 7 * 86_400_000); const key = d.toISOString().slice(0, 10); return { week: key, n: Number(weeks.find((w) => w.w === key)?.n ?? 0) }; });
    const flagged = await db.query<any>(
      `SELECT e.id, e.course_code, e.title, u.name AS owner, count(*) AS flags FROM attempts a JOIN exams e ON e.id = a.exam_id JOIN users u ON u.id = e.owner_id
       WHERE jsonb_array_length(a.flags) > 0 AND e.taken_down_at IS NULL GROUP BY e.id, u.name HAVING count(*) >= 5 ORDER BY count(*) DESC LIMIT 5`);
    return {
      lecturers: c('active') + c('unverified') + c('suspended'), active: c('active'), unverified: c('unverified'),
      exams: await n('SELECT count(*) AS n FROM exams'), live: live.length, sitting,
      reportsOpen: await n(`SELECT count(*) AS n FROM reports WHERE status = 'open'`),
      signups, flagged: flagged.map((f) => ({ id: f.id, code: f.course_code, title: f.title, owner: f.owner, flags: Number(f.flags) })),
    };
  });
}

const profileBody = z.object({ name: oneLine(120).pipe(z.string().min(1, 'Enter your name.')), institution: oneLine(160).default('') });
const defaultKeys = ['session', 'department', 'passMark', 'minutes', 'late', 'radius', 'extraPercent'] as const;
const defaultsBody = z.object(Object.fromEntries(defaultKeys.map((k) => [k, z.string().trim().max(120)])) as Record<(typeof defaultKeys)[number], z.ZodString>).partial();

/** The signed-in lecturer's own details and the values a new exam starts with. */
export async function accountRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  app.patch('/v1/auth/profile', guard, async (req) => {
    const b = parse(profileBody, req.body);
    const rows = await db.query<any>('UPDATE users SET name = $2, institution = $3 WHERE id = $1 RETURNING *', [req.user!.id, b.name, b.institution]);
    return { user: publicUser(rows[0]) };
  });

  app.get('/v1/defaults', guard, async (req) => ({ defaults: await getSetting<Record<string, string>>(db, `defaults.${req.user!.id}`, {}) }));
  app.put('/v1/defaults', guard, async (req) => {
    const b = parse(defaultsBody, req.body);
    await putSetting(db, `defaults.${req.user!.id}`, b);
    return { defaults: b };
  });
  app.delete('/v1/defaults', guard, async (req) => {
    await db.query('DELETE FROM settings WHERE key = $1', [`defaults.${req.user!.id}`]);
    return { defaults: {} };
  });
}

const studentIn = z.object({
  name: oneLine(120).pipe(z.string().min(1)),
  matric: oneLine(40).default('').transform(normId),
  reg: oneLine(40).default('').transform(normId),
  department: oneLine(120).default(''),
  level: oneLine(10).default(''),
});
const outStudent = (r: any) => ({ id: r.id, name: r.name, matric: r.matric, reg: r.reg, department: r.department, level: r.level });

/** The lecturer's own student list: upload, add, edit, remove. Always scoped to the signed-in lecturer. */
export async function studentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireUser };

  app.get('/v1/students', guard, async (req) =>
    ({ students: (await db.query<any>('SELECT * FROM students WHERE owner_id = $1 ORDER BY lower(name) LIMIT 50000', [req.user!.id])).map(outStudent) }));

  /** Adds new students; a student already on the list (same number) only has blanks filled in. */
  app.post('/v1/students/bulk', { ...guard, ...ctx.limit(30, '1 minute') }, async (req) => {
    const b = parse(z.object({ students: z.array(studentIn).min(1).max(5000) }), req.body);
    let added = 0, updated = 0, skipped = 0;
    await db.tx(async (q) => {
      for (const s of b.students) {
        if (!s.matric && !s.reg) { skipped++; continue; }
        const known = (await q<any>('SELECT * FROM students WHERE owner_id = $1 AND ((matric <> \'\' AND matric = $2) OR (reg <> \'\' AND reg = $3)) LIMIT 1', [req.user!.id, s.matric, s.reg]))[0];
        if (known) {
          const next = { matric: known.matric || s.matric, reg: known.reg || s.reg, department: known.department || s.department, level: known.level || s.level };
          if (next.matric !== known.matric || next.reg !== known.reg || next.department !== known.department || next.level !== known.level) {
            // a number that another of this lecturer's students already uses cannot be filled in
            const clash = (await q<any>('SELECT 1 FROM students WHERE owner_id = $1 AND id <> $2 AND ((matric <> \'\' AND matric = $3) OR (reg <> \'\' AND reg = $4))', [req.user!.id, known.id, next.matric, next.reg])).length;
            if (clash) { skipped++; continue; }
            await q('UPDATE students SET matric = $2, reg = $3, department = $4, level = $5 WHERE id = $1', [known.id, next.matric, next.reg, next.department, next.level]);
            updated++;
          }
        } else { await q('INSERT INTO students (owner_id, matric, reg, name, department, level) VALUES ($1, $2, $3, $4, $5, $6)', [req.user!.id, s.matric, s.reg, s.name, s.department, s.level]); added++; }
      }
    });
    return { added, updated, skipped };
  });

  app.patch('/v1/students/:id', guard, async (req) => {
    const { id } = parse(idParam, req.params);
    const s = parse(studentIn, req.body);
    if (!s.matric && !s.reg) throw new HttpError(400, 'number_needed', 'Enter the full name and at least one number.');
    const clash = (await db.query('SELECT 1 FROM students WHERE owner_id = $1 AND id <> $2 AND ((matric <> \'\' AND matric = $3) OR (reg <> \'\' AND reg = $4))', [req.user!.id, id, s.matric, s.reg])).length;
    if (clash) throw new HttpError(409, 'duplicate', 'Another student already has that number.');
    const rows = await db.query<any>('UPDATE students SET name = $3, matric = $4, reg = $5, department = $6, level = $7 WHERE id = $1 AND owner_id = $2 RETURNING *', [id, req.user!.id, s.name, s.matric, s.reg, s.department, s.level]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'No such student.');
    return { student: outStudent(rows[0]) };
  });

  app.post('/v1/students/delete', guard, async (req) => {
    const b = parse(z.object({ ids: z.array(z.string().uuid()).min(1).max(5000) }), req.body);
    const rows = await db.query<any>('DELETE FROM students WHERE owner_id = $1 AND id = ANY($2::uuid[]) RETURNING id', [req.user!.id, b.ids]);
    return { removed: rows.length };
  });
}
