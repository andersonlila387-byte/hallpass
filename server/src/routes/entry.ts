import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { HttpError, parse } from '../errors.js';
import { endMs, personalEndMs, flag, metresBetween, normId, sameName, shuffled, stateOf, tooMany, type SessionRow } from '../entry.js';
import { questionsForStudent } from '../exams.js';
import { newToken, sameSecret, sha256 } from '../security.js';
import { makeNeedAttempt, type AttemptRow, type ExamRow } from '../attempt.js';

const codeParam = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6}$/, 'Exam codes have 6 letters and numbers.') });
const signinBody = z.object({
  name: z.string().trim().min(2, 'Enter your full name.').max(150).transform((s) => s.replace(/\s+/g, ' ')),
  id: z.string().trim().min(2, 'Enter your matric or registration number.').max(40),
  kind: z.enum(['matric', 'reg']).default('matric'),
  department: z.string().trim().min(1, 'Choose your department.').max(100),
  level: z.string().trim().min(1, 'Choose your level.').max(10),
  carryover: z.boolean().default(false),
  accessCode: z.string().trim().max(60).default(''),
  deviceId: z.string().trim().max(100).default(''),
});
const enterBody = z.object({
  pin: z.string().trim().max(10).default(''),
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000).default(0) }).optional(),
});

export async function entryRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  app.decorateRequest('attempt', null);

  const loadExam = async (code: string) => (await db.query<ExamRow>('SELECT * FROM exams WHERE code = $1', [code]))[0];
  const loadSession = async (examId: string) => (await db.query<SessionRow>('SELECT * FROM exam_sessions WHERE exam_id = $1', [examId]))[0] ?? null;

  const needAttempt = makeNeedAttempt(db);

  /** Public: what a student needs to see before signing in. Never questions, keys, the access code or the class list. */
  app.get('/v1/exams/by-code/:code', ctx.limit(300, '1 minute'), async (req) => {
    const { code } = parse(codeParam, req.params);
    const e = await loadExam(code);
    if (!e) throw new HttpError(404, 'no_exam', 'We could not find that exam code. Check it and try again.');
    if (e.status !== 'published') return { code, state: 'not_published', serverTime: Date.now() };
    if ((e as any).taken_down_at) return { code, state: 'taken_down', serverTime: Date.now() };
    const s = await loadSession(e.id);
    const set = e.settings;
    const questions = Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM questions WHERE exam_id = $1', [e.id]))[0].n);
    return {
      id: e.id, code, state: stateOf(s), serverTime: Date.now(), opensAt: s?.opens_at ?? null, endsAt: s ? new Date(endMs(s)) : null,
      title: e.title, courseCode: e.course_code, date: set.date ?? '', time: set.time ?? '', minutes: Number(set.minutes) || 0,
      mode: set.mode === 'remote' ? 'remote' : 'venue', venue: String(set.venue ?? ''), questions,
      eligibility: set.eligibility === 'list' ? 'list' : 'open', accessCodeRequired: !!String(set.accessCode ?? '').trim(),
      departments: e.departments, instructions: String(set.instructions ?? ''), strikes: Number(set.strikes) || 0, electiveCount: e.elective_count,
      semester: String(set.semester ?? ''), session: String(set.session ?? ''), kind: String(set.kind ?? ''), supervisor: String(set.supervisor ?? ''),
      late: Number(set.late) || 0, shuffleOptions: flag(set, 'shuffleOptions', false),
      hallPin: flag(set, 'hallPin', true), verifyLocation: flag(set, 'verifyLocation', true), fullScreen: flag(set, 'fullScreen', false),
      hasElectives: !!(await db.query('SELECT 1 FROM questions WHERE exam_id = $1 AND elective LIMIT 1', [e.id])).length,
    };
  });

  app.post('/v1/exams/by-code/:code/signin', ctx.limit(300, '1 minute'), async (req, reply) => {
    const { code } = parse(codeParam, req.params);
    const b = parse(signinBody, req.body);
    const e = await loadExam(code);
    if (!e) throw new HttpError(404, 'no_exam', 'We could not find that exam code. Check it and try again.');
    if (e.status !== 'published') throw new HttpError(409, 'not_published', 'This exam has not been published yet. Ask your lecturer.');
    if ((e as any).taken_down_at) throw new HttpError(409, 'taken_down', 'This exam is not available right now. Ask your lecturer.');
    const session = await loadSession(e.id);
    const run = stateOf(session);
    if (run === 'cancelled') throw new HttpError(409, 'cancelled', 'This exam was cancelled by your lecturer. Wait for instructions.');
    if (run === 'ended') throw new HttpError(409, 'ended', 'This exam has ended.');

    const set = e.settings;
    const id = normId(b.id);
    // Someone guessing numbers gets slowed down. The hall may share one network, so this is per student number, not per network.
    if (tooMany(`${e.id}:${id}`, 10, 10 * 60_000)) throw new HttpError(429, 'slow_down', 'Too many tries for this number. Wait a few minutes and try again.');

    const need = String(set.accessCode ?? '').trim();
    if (need && !sameSecret(b.accessCode.toUpperCase(), need.toUpperCase())) throw new HttpError(403, 'bad_access_code', 'That access code is not correct.');

    // Things the lecturer may want to look at. Nobody is blocked for these.
    const flags: string[] = [];
    const level = Number(b.level), courseLevel = Number(set.level) || 0;
    if (e.departments.length && !e.departments.includes(b.department)) flags.push(`department: ${b.department}`);
    if (courseLevel && level < courseLevel) flags.push(`level ${level} is below this course`);
    if (courseLevel && level > courseLevel && !b.carryover) flags.push(`level ${level}, carryover not ticked`);

    const list = await db.query<{ matric: string; reg: string; name: string }>('SELECT matric, reg, name FROM class_list WHERE exam_id = $1', [e.id]);
    const hit = list.find((s) => (s.matric && normId(s.matric) === id) || (s.reg && normId(s.reg) === id));
    const key = hit ? normId(hit.matric || hit.reg) : id;
    const matric = hit?.matric ? normId(hit.matric) : b.kind === 'matric' ? id : '';
    const reg = hit?.reg ? normId(hit.reg) : b.kind === 'reg' ? id : '';
    const listMode = set.eligibility === 'list';
    const matches = !listMode || (!!hit && sameName(hit.name, b.name));
    const reason = matches ? '' : hit ? `Name does not match the list (listed as ${hit.name})` : 'Not on the list';

    const token = newToken();
    const existing = (await db.query<AttemptRow>('SELECT * FROM attempts WHERE exam_id = $1 AND student_key = $2', [e.id, key]))[0];
    let attempt: AttemptRow;
    if (!existing) {
      attempt = (await db.query<AttemptRow>(
        `INSERT INTO attempts (exam_id, student_key, matric, reg, name, department, level, carryover, status, reason, flags, token_hash, device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13) RETURNING *`,
        [e.id, key, matric, reg, b.name, b.department, b.level, b.carryover, matches ? 'in' : 'pending', reason, JSON.stringify(flags), sha256(token), b.deviceId]))[0];
    } else {
      // Signing in again (a new phone, a refresh) replaces the old token, so only the latest device keeps working.
      const moved = existing.entered_at && b.deviceId && existing.device_id && existing.device_id !== b.deviceId;
      const nextFlags = moved ? [...new Set([...existing.flags, 'signed in from a new device'])] : existing.flags;
      const status = existing.status === 'pending' && matches ? 'in' : existing.status;
      attempt = (await db.query<AttemptRow>(
        `UPDATE attempts SET token_hash = $2, device_id = $3, status = $4, flags = $5::jsonb, last_seen_at = now(),
           department = CASE WHEN entered_at IS NULL THEN $6 ELSE department END, level = CASE WHEN entered_at IS NULL THEN $7 ELSE level END,
           carryover = CASE WHEN entered_at IS NULL THEN $8 ELSE carryover END
         WHERE id = $1 RETURNING *`,
        [existing.id, sha256(token), b.deviceId || existing.device_id, status, JSON.stringify(nextFlags), b.department, b.level, b.carryover]))[0];
    }
    return reply.status(existing ? 200 : 201).send({
      token, status: attempt.status, reason: attempt.status === 'pending' ? attempt.reason : '', state: run,
      id: e.id, student: { name: attempt.name, id: attempt.student_key }, serverTime: Date.now(),
    });
  });

  /** Polled by the student's phone: approval, countdown, open, paused, ended. Tiny on purpose. */
  app.get('/v1/attempt/state', { preHandler: needAttempt, ...ctx.limit(600, '1 minute') }, async (req) => {
    const a = req.attempt!, s = a.session, now = Date.now();
    const late = Math.max(1, Number(a.exam.settings.late) || 0);
    return {
      status: a.status, reason: a.status === 'pending' ? a.reason : '', state: stateOf(s, now), serverTime: now, entered: !!a.entered_at, submitted: !!a.submitted_at,
      opensAt: s?.opens_at ?? null, endsAt: s ? new Date(personalEndMs(s, a.exam.settings, [a.student_key, a.matric, a.reg], now)) : null, paused: !!s?.paused_at, pauseReason: s?.paused_at ? s.pause_reason : '',
      entryClosesAt: s ? new Date(s.opens_at.getTime() + late * 60_000) : null,
      student: { name: a.name, id: a.student_key },
    };
  });

  /** Hall code and location, then the questions (never the answers), in this student's own order. */
  app.post('/v1/attempt/enter', { preHandler: needAttempt, ...ctx.limit(120, '1 minute') }, async (req) => {
    const a = req.attempt!, s = a.session, set = a.exam.settings;
    const b = parse(enterBody, req.body);
    if ((a.exam as any).taken_down_at) throw new HttpError(409, 'taken_down', 'This exam is not available right now. Ask your lecturer.');
    if (a.status === 'pending') throw new HttpError(403, 'pending', 'Your lecturer has not approved you yet.');
    if (a.status === 'rejected') throw new HttpError(403, 'rejected', 'Your lecturer did not allow you into this exam. See your invigilator.');
    const now = Date.now();
    const run = stateOf(s, now);
    if (run === 'cancelled') throw new HttpError(409, 'cancelled', 'This exam was cancelled by your lecturer. Do not write anything. Wait for instructions.');
    if (run === 'ended') throw new HttpError(409, 'ended', 'This exam has ended.');
    if (run === 'waiting' || run === 'countdown') throw new HttpError(409, 'not_open', 'The exam has not opened yet.', { state: run });
    if (run === 'paused') throw new HttpError(409, 'paused', 'The exam is paused. Your time is stopped.', { state: run });
    const sess = s!;
    const first = !a.entered_at;
    const cutoff = sess.opens_at.getTime() + Math.max(1, Number(set.late) || 0) * 60_000;
    if (first && now > cutoff) throw new HttpError(403, 'too_late', 'The time to enter has passed, so you can no longer take this exam. See your invigilator.');

    const venueMode = set.mode !== 'remote';
    if (first && venueMode && flag(set, 'hallPin', true)) {
      if (a.pin_locked_until && a.pin_locked_until.getTime() > now) throw new HttpError(429, 'locked', 'Too many wrong codes. Wait a minute and try again.', { retryAfterSeconds: Math.ceil((a.pin_locked_until.getTime() - now) / 1000) });
      if (!sameSecret(b.pin, sess.pin)) {
        const tries = a.pin_tries + 1;
        await db.query('UPDATE attempts SET pin_tries = $2, pin_locked_until = $3 WHERE id = $1', [a.id, tries >= 8 ? 0 : tries, tries >= 8 ? new Date(now + 60_000) : null]);
        throw new HttpError(403, 'bad_pin', 'That code is not correct.');
      }
    }

    const flags = [...a.flags];
    if (first && venueMode && sess.venue && flag(set, 'verifyLocation', true)) {
      if (!b.location) flags.push('location not shared');
      else {
        const away = metresBetween(sess.venue, b.location);
        if (away > sess.venue.radius + b.location.accuracy) flags.push(`${Math.round(away)} m from venue`);
      }
    }
    if (first) await db.query('UPDATE attempts SET entered_at = now(), pin_tries = 0, flags = $2::jsonb WHERE id = $1', [a.id, JSON.stringify(flags)]);

    const questions = await questionsForStudent(db, a.exam_id);
    const order = flag(set, 'shuffleQuestions', true) ? shuffled(questions.length, a.student_key) : questions.map((_, i) => i);
    return {
      questions: order.map((i) => questions[i]), endsAt: new Date(personalEndMs(sess, set, [a.student_key, a.matric, a.reg], now)), serverTime: now,
      shuffleOptions: flag(set, 'shuffleOptions', false), electiveCount: a.exam.elective_count, strikes: Number(set.strikes) || 0,
    };
  });
}
