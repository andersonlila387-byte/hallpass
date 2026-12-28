# HallPass server

Node 24, Fastify, PostgreSQL. Steps 1 to 10 of [SERVER-PLAN.md](../SERVER-PLAN.md): project setup, accounts, exams and questions, student entry, session control, writing and submitting, live monitor, marking and results, AI marking, pictures and photo answers.

## Run it
```
cd server
npm install
npm run dev        # http://127.0.0.1:3000
npm test           # all tests
```
- **Database:** with no `DATABASE_URL`, an embedded Postgres (PGlite) keeps its files in `server/data`. In production set `DATABASE_URL` to a real Postgres. The same SQL runs on both.
- **First run:** the console prints a one-time set-up code. `POST /v1/setup` needs it, so only the person running the server can create the admin account. Set `SETUP_CODE` to choose your own.
- **Email:** the admin sets it up in the app: **Admin > Email** (server address, port, security, username, password, sender, and a "Send test email" button that tries the typed details before saving). The password is stored encrypted (it needs `AI_MASTER_KEY`) and is never shown again. Without saved settings the server falls back to `SMTP_URL` and `MAIL_FROM` from the environment (for example `smtps://user:password@smtp.example.com:465`), and without either, emails are printed in the server console. Messages that cannot be sent at once never fail the request: they wait in an outbox and are retried after 1, 5, 15, 60 and 240 minutes, then marked failed (text cleared) and purged after 7 days. API: `GET|PUT|DELETE /v1/admin/mail`, `POST /v1/admin/mail/test`. Set up SPF and DKIM for the sending domain.
- **AI keys:** set `AI_MASTER_KEY` (32 random bytes, base64) in production; without it lecturers cannot save AI keys. In development a key file is made in the data folder. Lose the master key and every stored AI key becomes unreadable (lecturers just add them again).
- **Email:** set `SMTP_URL` (for example `smtps://user:password@smtp.example.com:465`) and `MAIL_FROM`. Without them emails are printed in the server console, and in production lecturers cannot verify their address. Messages that cannot be sent at once (the mail service is down or slow) never fail the request: they wait in a small outbox and are retried after 1, 5, 15, 60 and 240 minutes, then marked failed and kept for 7 days (their text is cleared). Admin: `GET /v1/admin/mail` (is it set up, how many waiting or failed) and `POST /v1/admin/mail/test {to}` (sends one message now and reports the mail service's error). Set up SPF and DKIM for the sending domain.
- **Behind a proxy or load balancer:** set `TRUST_PROXY=true`. Set `WEB_ORIGINS` to your website addresses.

- **On Vercel with Neon:** see [HOSTING.md](../HOSTING.md). It starts from `src/vercel.ts` instead of `src/index.ts`; background work is in `src/jobs.ts`.
- **Tests on a real Postgres:** set `TEST_DATABASE_URL` (for example `postgres://postgres@127.0.0.1:5432/postgres`). Every test file makes its own database there and drops it. Without it the embedded one is used.

## Run it with the website
1. Start the server (`npm run dev` in `server`). It prints a one-time set-up code.
2. Build and open the website (`npm run build` then `npm run preview` in `web`, address http://localhost:4321).
3. Open /admin. With no admin yet it sends you to set-up, where you enter the code.
The website finds the server at `PUBLIC_API_URL` (set when building; default http://localhost:3000; `/` means the website's own address). Set the server's `WEB_ORIGINS` to the website address.

## Endpoints
`GET /v1/health` · `GET /v1/time` · `GET /v1/platform` · `GET /v1/setup/status` · `POST /v1/setup`
`POST /v1/auth/signup | verify | login | logout | forgot | reset` · `GET /v1/auth/me`
`GET /v1/admin/lecturers` · `POST /v1/admin/lecturers/:id/suspend | restore` · `GET|PUT /v1/admin/settings` · `GET /v1/admin/audit`

`GET|POST /v1/exams` · `GET|PUT|DELETE /v1/exams/:id` · `POST /v1/exams/:id/duplicate`
`GET|POST /v1/bank` · `PATCH /v1/bank/:id` · `POST /v1/bank/delete`

Student entry (no account for students):
`GET /v1/exams/by-code/:code` · `POST /v1/exams/by-code/:code/signin` · `GET /v1/attempt/state` · `POST /v1/attempt/enter` (token in the `x-attempt-token` header)
Lecturer side: `POST /v1/exams/:id/session/start | pause | resume | end | cancel | extend` · `POST /v1/exams/:id/session/reset` · `GET /v1/exams/:id/session` · `GET /v1/exams/:id/requests` · `POST /v1/exams/:id/requests/:attemptId/approve | reject`

Writing: `PUT /v1/attempt/answers` (save what changed) · `GET /v1/attempt/work` · `POST /v1/attempt/submit`. Lecturer: `GET /v1/exams/:id/submissions` · `POST /v1/exams/:id/attempts/:attemptId/reopen`.

Answers are kept by question id and saved as the student writes, so a lost phone loses nothing. A submit seals the attempt, scores objective questions on the server (answer keys never leave it) and returns a receipt code. Saves and submits are accepted until a minute after the student's own end time or the lecturer pressing End; a background sweep (every 20 seconds) submits anyone left over with the answers already saved. Theory marking is step 8.

Live monitor (lecturer, own exams only): `GET /v1/exams/:id/live` (every admitted student with status Waiting/Writing/Submitted, answers so far, warnings, network/screen/other problem flags, plus a summary and the people still waiting for approval) · `GET /v1/live` (one line per started exam) · `GET /v1/exams/:id/attempts/:attemptId/archive` (first attempts kept when a retake was allowed).

A student who is writing while the exam is running and has not been heard from for a minute is shown as a network problem. Any save, state check or submit counts as being heard from. A retake never deletes the first attempt: it is copied to an archive first.

Results (lecturer, own exams only): `GET /v1/exams/:id/results` (every submitted student: objective, theory, adjustment, total, percent, Pass/Fail/Theory pending, grade; plus the paper's maximum, pass mark, fixes and questions) · `GET /v1/exams/:id/questions/:questionId/answers[?blind=1]` (answers to mark; blind hides names) · `PUT /v1/exams/:id/marks` · `PUT /v1/exams/:id/attempts/:attemptId/adjustment` · `POST /v1/exams/:id/fixes` (bonus or also-accept) · `GET /v1/exams/:id/receipt/:code` · `PATCH|DELETE /v1/exams/:id/attempts/:attemptId` · `GET|PUT /v1/grade-scale` · `GET /v1/overview`.

Totals are worked out on every read from the stored answers, marks and fixes, so they cannot drift. A fix changes everyone's result at once and is kept in a log. Not built on the server: spreadsheet export (the website builds grade sheets from `/results`) and AI marking (step 9).

AI (lecturer): `GET|PUT /v1/ai/account` (active and backup provider, monthly token limit, models; plus this month's use) · `PUT|DELETE /v1/ai/keys/:provider` (keys are encrypted, never sent back, only the last four characters) · `POST /v1/exams/:id/ai/suggest {questionId, attemptIds?}` (queues answers) · `GET /v1/exams/:id/ai/suggestions?questionId=` · `POST /v1/exams/:id/ai/accept {items:[{attemptId, questionId, mark?}]}`.

The server makes every call to the AI provider, in a background queue stored in the database (one job per answer). Only the question, the model answer, the rubric and the student's answer text are sent: never a name or number. The answer is wrapped as data, and answers that try to steer the marker are flagged and cannot be accepted without the lecturer's own mark. A suggestion becomes a mark only when the lecturer accepts it. Identical answers share one call. When a key is rejected or credit runs out the backup provider is tried, then the answers are paused with a message; suggesting again retries them.

Pictures (lecturer): `PUT /v1/images` (raw JPEG, PNG or WebP body, up to 2 MB) returns `{id, ref}`; put `ref` (`file:<id>`) in a question's `image`. `GET /v1/files/:id` reads a question picture of yours or a photo answer in one of your exams. Students: `PUT /v1/attempt/photos/:questionId` (raw body, up to 3 MB, replaces the old photo and sets the answer to `file:<id>`), `DELETE` the same path, `GET /v1/attempt/files/:id` (their own photos and the pictures in their exam). The type is read from the file's first bytes, so SVG and other files are refused. Files are kept on disk under `DATA_DIR/files` (back this folder up with the database); the database holds only keys. Deleting a student or resetting an exam deletes their photos. Not built yet: S3-compatible storage, deleting unused question pictures, the 12-month retention sweep.

Pausing stops the clock for everyone and resuming gives the lost time back (every pause is logged). Students named in the exam's extra-time list get their own later end time, worked out on the server. A student's phone reads `serverTime` from each poll, so a wrong phone clock does not matter.

A student signs in with name and matric number and gets a secret token for that one exam (only its hash is stored; signing in again on a new phone replaces it). The class list, name match, access code, hall code, late-entry cutoff and venue distance are all checked on the server. Wrong sign-in tries per student number are limited, and the hall code locks for a minute after 8 wrong tries. The public lookup never returns questions, keys, the access code or the class list.

An exam is saved as one document (settings, questions, class list). Publishing re-checks everything on the server and needs a confirmed email. Answer keys sit in their own table and are never part of what students receive. Question pictures are stored inside the exam for now (size limited); real file storage is step 10.

### Platform, profile and register (migrations 011, 012)
- `POST /v1/reports` (public, 5 an hour). Admin: `GET /v1/admin/reports`, `POST /v1/admin/reports/:id/resolve`, `GET /v1/admin/exams`, `POST /v1/admin/exams/:id/takedown` and `/restore`, `GET /v1/admin/overview`.
- A taken-down exam refuses new entry (409 `taken_down`); students already writing can still submit.
- `PATCH /v1/auth/profile`, `GET|PUT|DELETE /v1/defaults`.
- `GET /v1/students`, `POST /v1/students/bulk`, `PATCH /v1/students/:id`, `POST /v1/students/delete`.
- `GET /v1/overview` also returns `months`, `latest`, `skipped` and `flagged` for the dashboard.

## Security in this step
Argon2id passwords, only a hash of the session token is stored, HttpOnly SameSite cookies, lock after 5 wrong tries, same answer for unknown emails (sign-in, sign-up, reset), one-time email links, origin check on writes, rate limits, audit log. Tests cover each.
