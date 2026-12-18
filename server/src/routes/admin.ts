import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, publicUser, requireAdmin, type Ctx, type User } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { outboxCounts } from '../mailer.js';
import { defaultLimits, defaultPlatform, getSetting, putSetting, type Limits, type Platform } from '../settings.js';

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'unverified', 'suspended']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const reason = z.object({ reason: z.string().trim().min(3, 'Say why, so there is a record.').max(500) });
const idParam = z.object({ id: z.string().uuid() });
const settingsBody = z.object({
  platform: z.object({ name: z.string().trim().min(1).max(80), supportEmail: z.string().trim().toLowerCase().max(200), openSignup: z.boolean(), verifyEmail: z.boolean() }),
  limits: z.object({ maxStudents: z.number().int().min(1).max(100000), examsPerDay: z.number().int().min(1).max(1000), aiCalls: z.number().int().min(1).max(1000000), signupsPerHour: z.number().int().min(1).max(1000) }),
});

export async function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const guard = { preHandler: requireAdmin };

  app.get('/v1/admin/lecturers', guard, async (req) => {
    const q = parse(listQuery, req.query);
    const like = q.q ? `%${q.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = `role = 'lecturer' AND ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR lower(name) LIKE $2 OR lower(email) LIKE $2 OR lower(institution) LIKE $2)`;
    const rows = await db.query<User & { last_seen_at: Date | null; suspended_reason: string | null; exam_count: string; student_count: string }>(
      `SELECT u.*, (SELECT count(*) FROM exams e WHERE e.owner_id = u.id) AS exam_count, (SELECT count(*) FROM attempts a JOIN exams e ON e.id = a.exam_id WHERE e.owner_id = u.id AND a.status = 'in') AS student_count FROM users u WHERE ${where} ORDER BY created_at DESC, id LIMIT $3 OFFSET $4`, [q.status ?? null, like, q.pageSize, (q.page - 1) * q.pageSize]);
    const total = Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM users WHERE ${where}`, [q.status ?? null, like]))[0].n);
    const counts = await db.query<{ status: string; n: string }>("SELECT status, count(*) AS n FROM users WHERE role = 'lecturer' GROUP BY status");
    return {
      items: rows.map((u) => ({ ...publicUser(u), lastSeenAt: u.last_seen_at, suspendedReason: u.suspended_reason, exams: Number(u.exam_count), students: Number(u.student_count) })),
      total, page: q.page, pageSize: q.pageSize,
      counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])),
    };
  });

  const lecturerAction = (kind: 'suspend' | 'restore') => async (req: any) => {
    const { id } = parse(idParam, req.params);
    const why = kind === 'suspend' ? parse(reason, req.body).reason : null;
    const rows = kind === 'suspend'
      ? await db.query<User>(`UPDATE users SET status = 'suspended', suspended_reason = $2 WHERE id = $1 AND role = 'lecturer' RETURNING *`, [id, why])
      : await db.query<User>(`UPDATE users SET status = CASE WHEN email_verified_at IS NULL THEN 'unverified' ELSE 'active' END, suspended_reason = NULL WHERE id = $1 AND role = 'lecturer' AND status = 'suspended' RETURNING *`, [id]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'No such lecturer, or nothing to change.');
    if (kind === 'suspend') await db.query('DELETE FROM sessions WHERE user_id = $1', [id]); // signed out everywhere, at once
    await audit(db, req.user.id, `lecturer.${kind}`, { lecturer: id, email: rows[0].email, reason: why });
    return { user: publicUser(rows[0]) };
  };
  app.post('/v1/admin/lecturers/:id/suspend', guard, lecturerAction('suspend'));
  app.post('/v1/admin/lecturers/:id/restore', guard, lecturerAction('restore'));

  app.get('/v1/admin/settings', guard, async () => ({
    platform: await getSetting<Platform>(db, 'platform', defaultPlatform),
    limits: await getSetting<Limits>(db, 'limits', defaultLimits),
  }));

  app.put('/v1/admin/settings', guard, async (req) => {
    const b = parse(settingsBody, req.body);
    await putSetting(db, 'platform', b.platform);
    await putSetting(db, 'limits', b.limits);
    await audit(db, req.user!.id, 'settings.changed', b);
    return b;
  });

  /* ---------- Email (SMTP) ---------- */

  const oneLine = (max: number) => z.string().trim().max(max).refine((v) => !/[\r\n]/.test(v), 'Use a single line.');
  const smtpBody = z.object({
    host: oneLine(253).pipe(z.string().regex(/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i, 'That is not a server address like smtp.example.com.')),
    port: z.number().int().min(1).max(65535),
    security: z.enum(['ssl', 'starttls', 'none']),
    user: oneLine(200).default(''),
    pass: z.string().max(300).optional(),
    from: oneLine(200).pipe(z.string().regex(/^([^<>@]+<)?[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+>?$/, 'Write the sender like HallPass <no-reply@your-domain.edu.ng>.')),
  });

  const mailState = async () => ({
    source: await ctx.mail.source(), smtp: await ctx.mail.get(), from: ctx.config.mailFrom, canSavePassword: !!ctx.master, ...(await outboxCounts(db)),
    // Nothing secret: only the host of the environment setting is hinted, so the admin knows it exists.
    envConfigured: !!ctx.config.smtpUrl,
  });

  app.get('/v1/admin/mail', guard, mailState);

  app.put('/v1/admin/mail', { ...guard, ...ctx.limit(20, '1 minute') }, async (req) => {
    const b = parse(smtpBody, req.body);
    if (!ctx.master) throw new HttpError(503, 'no_master_key', 'This server cannot store a mail password yet. Whoever runs the server must set AI_MASTER_KEY first (see the server README).');
    const had = await ctx.mail.get();
    if (!b.pass && !had?.hasPassword && b.user) throw new HttpError(400, 'password_needed', 'Enter the mail account password.');
    await ctx.mail.save(b);
    await audit(db, req.user!.id, 'mail.settings', { host: b.host, port: b.port, security: b.security });
    return mailState();
  });

  /** Goes back to the server's own setting (or to printing emails). */
  app.delete('/v1/admin/mail', guard, async (req) => {
    await ctx.mail.clear();
    await audit(db, req.user!.id, 'mail.settings.remove', {});
    return mailState();
  });

  /**
   * Sends one message now and says plainly if it failed. With `settings` it tries what is typed in the form without saving it;
   * a blank password means the saved one.
   */
  app.post('/v1/admin/mail/test', { ...guard, ...ctx.limit(6, '1 minute') }, async (req) => {
    const b = parse(z.object({ to: z.string().trim().toLowerCase().email().max(200), settings: smtpBody.optional() }), req.body);
    const p = await getSetting<Platform>(db, 'platform', defaultPlatform);
    try { await ctx.mail.test(b.to, `Test email from ${p.name}`, 'If you can read this, HallPass can send email.', b.settings); }
    catch (e) { throw new HttpError(502, 'mail_failed', `The mail service refused the message: ${String((e as Error).message).replace(/\s+/g, ' ').slice(0, 250)}`); }
    await audit(db, req.user!.id, 'mail.test', {});
    return { ok: true, delivered: (await ctx.mail.source()) !== 'none' || !!b.settings };
  });

  app.get('/v1/admin/audit', guard, async (req) => {
    const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }), req.query);
    const rows = await db.query(`SELECT a.id, a.at, a.action, a.detail, u.email AS actor FROM audit a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT $1`, [limit]);
    return { items: rows };
  });
}
