import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit, cookieName, publicUser, requireUser, startSession, type Ctx, type User } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { burnTime, checkPassword, hashPassword, newToken, passwordProblem, sha256 } from '../security.js';
import { defaultPlatform, getSetting, type Platform } from '../settings.js';

const email = z.string().trim().toLowerCase().email().max(200);
const password = z.string().max(200);

const signupBody = z.object({ name: z.string().trim().min(2).max(100), email, password, institution: z.string().trim().max(150).default('') });
const loginBody = z.object({ email, password: z.string().min(1).max(200) });
const tokenBody = z.object({ token: z.string().min(10).max(200) });
const resetBody = z.object({ token: z.string().min(10).max(200), password });

const maxTries = 5;
const lockMinutes = 15;
const isDuplicate = (e: any) => e?.code === '23505' || /duplicate key/i.test(String(e?.message));

export async function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, mailer, config } = ctx;
  const site = config.origins[0] ?? '';
  const platform = () => getSetting<Platform>(db, 'platform', defaultPlatform);

  async function sendLink(user: Pick<User, 'id' | 'email' | 'name'>, kind: 'verify' | 'reset') {
    const token = newToken();
    const ttl = kind === 'verify' ? 24 * 3_600_000 : 3_600_000;
    await db.query('INSERT INTO email_tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, $4)', [sha256(token), user.id, kind, new Date(Date.now() + ttl)]);
    const p = await platform();
    const link = `${site}/${kind === 'verify' ? 'verify' : 'reset'}?token=${token}`;
    await mailer.send(kind === 'verify'
      ? { to: user.email, subject: `Confirm your email for ${p.name}`, text: `Hello ${user.name},\n\nConfirm your email here (valid for 24 hours):\n${link}\n\nIf you did not sign up, ignore this message.` }
      : { to: user.email, subject: `Reset your ${p.name} password`, text: `Hello ${user.name},\n\nChoose a new password here (valid for 1 hour):\n${link}\n\nIf you did not ask for this, ignore this message.` });
  }

  /** Looks up a one-time token and marks it used in the same statement, so it can never work twice. */
  async function useToken(token: string, kind: 'verify' | 'reset') {
    const rows = await db.query<{ user_id: string }>(
      `UPDATE email_tokens SET used_at = now() WHERE token_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(token), kind]);
    if (!rows[0]) throw new HttpError(400, 'bad_link', 'This link has expired or was already used.');
    return rows[0].user_id;
  }

  app.get('/v1/platform', async () => { const p = await platform(); return { name: p.name, openSignup: p.openSignup, supportEmail: p.supportEmail }; });

  app.post('/v1/auth/signup', ctx.limit(10, '1 hour'), async (req, reply) => {
    const b = parse(signupBody, req.body);
    const p = await platform();
    if (!p.openSignup) throw new HttpError(403, 'signup_closed', 'New accounts are paused right now.');
    const problem = passwordProblem(b.password, b.email);
    if (problem) throw new HttpError(400, 'weak_password', problem, { fields: { password: problem } });
    const hashed = await hashPassword(b.password);
    try {
      const rows = await db.query<User>(
        `INSERT INTO users (email, name, role, status, institution, password_hash, email_verified_at)
         VALUES ($1, $2, 'lecturer', $3, $4, $5, $6) RETURNING *`,
        [b.email, b.name, p.verifyEmail ? 'unverified' : 'active', b.institution, hashed, p.verifyEmail ? null : new Date()]);
      const user = rows[0];
      await audit(db, user.id, 'signup');
      if (p.verifyEmail) { await sendLink(user, 'verify'); return reply.status(202).send({ status: 'check_email' }); }
      await startSession(ctx, req, reply, user, newToken());
      return reply.status(201).send({ user: publicUser(user) });
    } catch (e) {
      if (!isDuplicate(e)) throw e;
      // With email checking on, answer exactly as for a new person, so nobody can probe which emails are registered.
      if (p.verifyEmail) return reply.status(202).send({ status: 'check_email' });
      throw new HttpError(409, 'email_taken', 'An account with this email already exists.');
    }
  });

  app.post('/v1/auth/verify', ctx.limit(20, '1 hour'), async (req) => {
    const { token } = parse(tokenBody, req.body);
    const id = await useToken(token, 'verify');
    await db.query(`UPDATE users SET email_verified_at = now(), status = CASE WHEN status = 'unverified' THEN 'active' ELSE status END WHERE id = $1`, [id]);
    await audit(db, id, 'email.verified');
    return { ok: true };
  });

  app.post('/v1/auth/login', ctx.limit(10, '1 minute'), async (req, reply) => {
    const b = parse(loginBody, req.body);
    const user = (await db.query<User & { password_hash: string; failed_logins: number; locked_until: Date | null }>('SELECT * FROM users WHERE lower(email) = $1', [b.email]))[0];
    const wrong = new HttpError(401, 'bad_login', 'Email or password is not right.');
    if (!user) { await burnTime(b.password); throw wrong; }
    if (user.locked_until && user.locked_until.getTime() > Date.now()) {
      throw new HttpError(429, 'locked', 'Too many wrong tries. Try again in a few minutes, or reset your password.', { retryAfterSeconds: Math.ceil((user.locked_until.getTime() - Date.now()) / 1000) });
    }
    if (!(await checkPassword(user.password_hash, b.password))) {
      const tries = user.failed_logins + 1;
      await db.query('UPDATE users SET failed_logins = $2, locked_until = $3 WHERE id = $1', [user.id, tries >= maxTries ? 0 : tries, tries >= maxTries ? new Date(Date.now() + lockMinutes * 60_000) : null]);
      if (tries >= maxTries) await audit(db, user.id, 'login.locked');
      throw wrong;
    }
    if (user.status === 'suspended') throw new HttpError(403, 'suspended', 'This account is suspended. Contact support if you think this is a mistake.');
    await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_seen_at = now() WHERE id = $1', [user.id]);
    await startSession(ctx, req, reply, user, newToken());
    return { user: publicUser(user) };
  });

  app.post('/v1/auth/logout', async (req, reply) => {
    const token = req.cookies[cookieName];
    if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
    reply.clearCookie(cookieName, { path: '/' });
    return { ok: true };
  });

  app.get('/v1/auth/me', { preHandler: requireUser }, async (req) => ({ user: publicUser(req.user!) }));

  // Always the same answer, so nobody can find out who has an account.
  app.post('/v1/auth/forgot', ctx.limit(5, '1 hour'), async (req, reply) => {
    const b = parse(z.object({ email }), req.body);
    const user = (await db.query<User>("SELECT * FROM users WHERE lower(email) = $1 AND status <> 'suspended'", [b.email]))[0];
    if (user) await sendLink(user, 'reset');
    return reply.status(202).send({ ok: true });
  });

  app.post('/v1/auth/reset', ctx.limit(10, '1 hour'), async (req) => {
    const b = parse(resetBody, req.body);
    const id = await useToken(b.token, 'reset');
    const u = (await db.query<User>('SELECT * FROM users WHERE id = $1', [id]))[0];
    const problem = passwordProblem(b.password, u.email);
    if (problem) {
      // The link was spent by the check above; give the person a fresh one instead of locking them out.
      await sendLink(u, 'reset');
      throw new HttpError(400, 'weak_password', `${problem} We sent you a new link.`, { fields: { password: problem } });
    }
    const hashed = await hashPassword(b.password);
    await db.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [id, hashed]);
    await db.query('DELETE FROM sessions WHERE user_id = $1', [id]); // everyone signed in with the old password is signed out
    await audit(db, id, 'password.reset');
    return { ok: true };
  });
}
