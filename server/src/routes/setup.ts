import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, publicUser, startSession, type Ctx, type User } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { hashPassword, newToken, passwordProblem, sameSecret } from '../security.js';
import { putSetting, defaultLimits } from '../settings.js';

const body = z.object({
  code: z.string().min(1),
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().max(200),
  platformName: z.string().trim().min(1).max(80).default('HallPass'),
  supportEmail: z.string().trim().toLowerCase().max(200).default(''),
  openSignup: z.boolean().default(true),
  verifyEmail: z.boolean().default(true),
});

export async function setupRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const hasAdmin = async () => Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM users WHERE role = 'admin'"))[0].n) > 0;

  app.get('/v1/setup/status', async () => ({ needsSetup: !(await hasAdmin()) }));

  // First-run only. The one-time setup code is printed in the server's console, so only whoever runs the server can claim the admin account.
  app.post('/v1/setup', ctx.limit(5, '1 minute'), async (req, reply) => {
    const b = parse(body, req.body);
    if (await hasAdmin()) throw new HttpError(409, 'already_set_up', 'HallPass is already set up.');
    if (!sameSecret(b.code.trim(), ctx.setupCode)) throw new HttpError(403, 'bad_setup_code', 'The set-up code is not right. It is printed where the server runs.');
    const problem = passwordProblem(b.password, b.email);
    if (problem) throw new HttpError(400, 'weak_password', problem, { fields: { password: problem } });
    const passwordHash = await hashPassword(b.password);

    const user = await db.tx(async (q) => {
      await q('SELECT pg_advisory_xact_lock(7001)'); // two set-ups at once: the second sees the first
      if (Number((await q<{ n: string }>("SELECT count(*) AS n FROM users WHERE role = 'admin'"))[0].n) > 0) throw new HttpError(409, 'already_set_up', 'HallPass is already set up.');
      const rows = await q<User>(
        `INSERT INTO users (email, name, role, status, password_hash, email_verified_at) VALUES ($1, $2, 'admin', 'active', $3, now()) RETURNING *`,
        [b.email, b.name, passwordHash]);
      await q('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING', ['platform', JSON.stringify({ name: b.platformName, supportEmail: b.supportEmail, openSignup: b.openSignup, verifyEmail: b.verifyEmail })]);
      await q('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING', ['limits', JSON.stringify(defaultLimits)]);
      await q('INSERT INTO audit (actor_id, action) VALUES ($1, $2)', [rows[0].id, 'setup.done']);
      return rows[0];
    });
    await startSession(ctx, req, reply, user, newToken());
    return reply.status(201).send({ user: publicUser(user) });
  });
}
