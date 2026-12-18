# Frontend: what still needs connecting to the server

Everything below still reads or writes the browser's own storage (`localStorage` / `sessionStorage`) or shows sample data. Each row says what to replace it with and which server step (see SERVER-PLAN.md section 10) makes that possible.

How to use: when a server step is done, work through its rows, build, test in the browser, then tick the box. Update this file as the web changes.

Rule while moving over: the server is the source of truth. Where a page needs to read synchronously, load from the server first and keep a short-lived copy in the browser. Never keep answer keys in the browser for students.

## Already connected
- [x] Admin set-up, login, logout, forgot password (`admin-setup.ts`, `admin-login.ts`, `api.ts`)
- [x] Admin session guard, header, lecturers list, suspend and restore, rules and limits, activity log (`admin-live.ts`, `admin.ts`)
- [x] Lecturer sign-up, log in, log out, forgot password, dashboard guard, `/verify`, `/reset` (`auth.ts`, `dash-live.ts`)

## Step 3: exams and questions (done, except the lecturer defaults row)
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `scripts/exam-form.ts` (Create exam, 6 steps) | Saves exam to `hallpass.exams` (`STORE_KEY`) | `POST/PUT /v1/exams`, publish with `POST /v1/exams/:id/publish`; show server errors from publish checks |
| [x] | `pages/exams/index.astro` (Exams list, delete) | Reads and deletes in `STORE_KEY` | `GET /v1/exams`, `DELETE /v1/exams/:id`, duplicate |
| [x] | `scripts/store.ts` `findExam()` | Reads `STORE_KEY` plus built-in samples | Done through a per-lecturer copy: `dash-live.ts` loads all exams with `GET /v1/exams?full=1` before lecturer pages run (`exams-api.ts`). The copy is cleared on log out or when another lecturer signs in. Remove it as steps 5 to 8 move each page to the server |
| [x] | `scripts/bank.ts`, `scripts/question-bank.ts`, bank picker in `exam-form.ts` | `hallpass.bank` | `GET/POST/PATCH/DELETE /v1/bank` |
| [x] | `scripts/share.ts` `examCode()` | Code is computed in the browser from the exam id | Use the unique code the server gives the exam |
| [x] | Class list upload in `exam-form.ts` / `sheet.ts` | Students kept in exam object | Saved with the exam on the server |
| [ ] | `students.ts` register (`addToRegister`, `hallpass.register`) | Local list of every student seen | Students page built from the server (needs attempts, step 4 onward) |
| [x] | Question pictures in `exam-form.ts` (`shrinkImage`) | Data URLs inside the exam | Files through `PUT /v1/images` (step 10) |
| [x] | `pages/exams/start.astro`, `share.ts` Share panel | Read the exam from `STORE_KEY` | Read through the server copy |
| [ ] | `scripts/settings.ts`, `scripts/profile.ts` (`hallpass.defaults`, `hallpass.profile`) | Lecturer defaults and display name kept locally | Profile defaults saved on the server account (name, institution already exist) |

## Step 4: student entry (done; answers still stay on the student's device until step 6)
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `scripts/exam-entry.ts`, `pages/exam.astro` (`/exam/CODE` wizard) | Finds the exam in this browser (`findByCode`) | `GET /v1/exams/by-code/:code` (public facts, never questions), `POST /v1/exams/by-code/:code/signin` (class list, access code, returns the attempt token; keep it in `sessionStorage`, send it as the `x-attempt-token` header), `GET /v1/attempt/state` (polled) |
| [x] | `exam-entry.ts` join requests, approval waiting (`hallpass.req.*`, `hallpass.in.*`) | Local | Join requests on the server: students wait with status `pending` (poll `GET /v1/attempt/state`); lecturers use `GET /v1/exams/:id/requests` and `POST .../requests/:attemptId/approve|reject` (needs a screen on the Start page and Students page) |
| [x] | Hall PIN and location check in `exam-entry.ts` / `take.ts` | Compared in the browser | `POST /v1/attempt/enter {pin, location}` checks PIN (locks after 8 wrong tries) and distance on the server, and returns the questions in this student's own order, without answers. `take.ts` must stop reading the exam from `findExam()` (that is step 6) |

### Left over from step 4
- [ ] `take.ts` still saves answers and the submit record on the student's device, so the lecturer cannot see them from another device (step 6). Score display is off for server students until the server marks objective answers
- [ ] Live monitor still reads local `hallpass.in.*` (step 7); the Start page already shows who joined from the server

## Step 5: session control (done for server exams; built-in samples stay local)
Server routes: `POST /v1/exams/:id/session/start|end|pause|resume|cancel|extend|reset`, `GET .../session` (also returns the pause log). Pause reason goes in `{reason}`, extend takes `{minutes}` (1 to 180, for everyone). Extra time for named students (`extraList`, `extraPercent`) is applied by the server to each student's own `endsAt`. Students poll `GET /v1/attempt/state` (`paused`, `pauseReason`, `endsAt`, `serverTime`).
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `pages/exams/start.astro` (start, countdown, pause, resume, end, cancel, extra time) | `hallpass.session.*` | `POST .../session/start\|pause\|resume\|end\|cancel\|extend` |
| [x] | `scripts/store.ts` `clock()` and `take.ts` timer | Uses the device clock | Server time from `GET /v1/time`; `take.ts` already polls `GET /v1/attempt/state`. Remaining: mirror `paused` and the personal `endsAt` (replace the local `extraList` rule in `endsAt()`), and use the server pause log on the Start page |
| [x] | Outage pause screen in `take.ts` | Local flag | Pause state from the server |

## Step 6: writing and submitting (done for server exams; Start page submissions list done; retake button waits for step 7)
Server routes (student, header `x-attempt-token`): `PUT /v1/attempt/answers {answers: {questionId: value}, left, offline, marked, visited}` (send only what changed; values are the option number or the written text or a photo data URL), `GET /v1/attempt/work` (answers, counters, and the submitted record, for a refresh or a new phone), `POST /v1/attempt/submit {answers?, automatic, left, offline}` (returns the receipt; safe to repeat). `GET /v1/attempt/state` now has `submitted`. Answers are keyed by question **id**, not position: `take.ts` currently uses the index in `items`, and each question from `/attempt/enter` already carries its `id`. Writes are accepted until a minute after the student's end time (or the lecturer's End); a sweeper submits anyone left over. Lecturer: `GET /v1/exams/:id/submissions`, `POST /v1/exams/:id/attempts/:attemptId/reopen` (retake). Score shows to students only if the exam's `showScore` setting is on.
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `scripts/take.ts`, `take-tools.ts`, `pages/take.astro` (exam room) | Answers saved to `hallpass.work.*` and `hallpass.subs.*` | `PUT /v1/attempt/answers` in batches, phone outbox for bad networks, `POST /v1/attempt/submit` |
| [x] | Questions loaded in `take.ts` | Whole exam including answer keys from `findExam` | Done in step 4: `POST /v1/attempt/enter` returns questions without keys, in this student's order |
| [x] | Receipt code and receipt check | Made in the browser (`receiptCode`) | Receipt comes back from `POST /v1/attempt/submit` and `GET /v1/attempt/work`; a lecturer-side receipt check can compare against `receipt` in `GET /v1/exams/:id/submissions` |
| [x] | Flags (left screen, offline) | Local counters | Sent as `left` and `offline` with each save (the server keeps the highest). Battery and the in-app browser blocker stay on the device |
| [x] | Start page Submissions list | `hallpass.subs.*` | `GET /v1/exams/:id/submissions` (done). The "Allow retake" button lives in the live monitor (`monitor-view.ts`, `live.ts allowRetake`): move it to `POST .../attempts/:attemptId/reopen` in step 7. The exam room already handles a reopened attempt (clears and starts again) |

- [ ] Results, grade sheets, Students and the live monitor still read the old browser copy of submissions, so they show nothing for server exams until steps 7 and 8
- [ ] Not tested in the browser: automatic submit when the lecturer presses End while a student is writing, and saving while the network is down (both covered by server tests; the client retry code is untested)

## Step 7: live monitor (done for server exams)
Routes (lecturer, own exams): `GET /v1/exams/:id/live` returns `serverTime`, `exam`, `session`, `summary` (joined, waiting, writing, submitted, problems, network, pending) and `rows` (same fields as the old `Row` in `live.ts`: name, matric, reg, department, level, carryover, status, answered, total, warns, seen, network, screen, other, problem, retook, plus the attempt `id`). `GET /v1/live` is one line per started exam with the same counts, for the overview and the dashboard. `POST /v1/exams/:id/attempts/:attemptId/reopen` is the retake (the old `allowRetake`; it is keyed by attempt id, not matric). `GET /v1/exams/:id/attempts/:attemptId/archive` returns the kept first attempt (answers by question id, receipt, score, flags). Polling every 3 seconds is enough; server-sent events are not built. Student rows from `rowsFor` in `live.ts` can be swapped for these, with `seen` as a server time.
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `scripts/monitor.ts`, `monitor-view.ts`, `live.ts`, `pages/monitor/*` | Read `hallpass.session.*`, `hallpass.in.*`, `hallpass.subs.*` | `GET /v1/exams/:id/live` and `GET /v1/live` (polling); Allow retake and the kept first attempt through the reopen and archive routes |

- [x] Overview (`monitor.ts`) and one-exam page (`monitor-view.ts`) poll the server every 3 seconds for exams with a server id; sample exams still read device storage. Add time, End, Cancel and Allow retake on the monitor page use the server.
- [ ] Not built: a way to open the kept first attempt from the monitor (the archive route exists; the old page had no viewer either). The dashboard overview numbers still use sample data (step 8).

## Step 8: marking and results (done for server exams)
Routes (lecturer): `GET /v1/exams/:id/results` returns `exam {max, passMark}`, `rows` (id = attempt id, name, studentId, matric, reg, department, level, carryover, submittedAt, receipt, objective, theory, adjustment, total, percent, pending, unmarked, result, grade), `fixes`, `questions`. Same rules as the old `grade()` in `results.ts`. Marks are keyed by attempt id and question **id**: `PUT /v1/exams/:id/marks {marks:[{attemptId, questionId, mark|null}]}`; adjustment `PUT .../attempts/:attemptId/adjustment {value}`; fix `POST /v1/exams/:id/fixes {questionId, mode:"bonus"|"also", also, note}`; answers to mark `GET /v1/exams/:id/questions/:questionId/answers?blind=1`; receipt `GET /v1/exams/:id/receipt/:code`; edit `PATCH .../attempts/:attemptId` (name, department, level, carryover; the student number cannot be edited); delete `DELETE .../attempts/:attemptId`; scale `GET|PUT /v1/grade-scale`; dashboard `GET /v1/overview`. Differences from the old page: the student number is not editable, and spreadsheet export stays in the browser (built from `/results`).
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `scripts/results.ts` (marks, fix-a-question, blind marking, rubrics, receipt check) | Scores computed in the browser from local submissions | `GET .../answers`, `PUT .../marks`, `POST .../fixes`, `GET .../results`, `GET .../receipt/:code` |
| [x] | `scripts/grade-sheets.ts` (grade sheets, carryover filter, export) | Local | `GET .../results` and `GET .../results.xlsx` |
| [x] | `pages/dashboard.astro` | Sample data | Done: `scripts/dashboard.ts` reads `/v1/overview` (monthly chart, result dial, most skipped question, flagged count), `/v1/live` (running exams) and the cached scheduled exams. Empty states when there is nothing yet. |

- [x] `scripts/results-data.ts` loads server results (`?detail=1`) into the shape the Results and Grade sheets pages already use. Marks, adjustments, fixes, edits, deletes and receipt checks write through to the server; sample exams still use device storage.
- [ ] Grade sheets: the grading scale panel still saves to this browser (`hallpass.scale`), not `PUT /v1/grade-scale`, so Results and sheets use the browser scale for the Grade column.
- [ ] The AI suggest buttons on the Results page still call the provider from the browser (step 9).
- [ ] Not tested in the browser: blind marking order, the bulk download, and editing a student's theory marks from the Edit dialog (marks typed in the marking list were tested).

## Step 9: AI marking (server and website connected)
Routes (lecturer): `GET /v1/ai/account` returns `active`, `fallback`, `limit` (tokens per month), `providers[{id, hasKey, last4, model, defaultModel}]`, `ready`, `available` (false when the server has no master key), `usage {month, rows, calls, tokens}`. `PUT /v1/ai/account {active, fallback, limit, models}`; `PUT /v1/ai/keys/:provider {key}`; `DELETE /v1/ai/keys/:provider`. Marking: `POST /v1/exams/:id/ai/suggest {questionId, attemptIds?}` (queues; the exam must have AI marking on), then poll `GET /v1/exams/:id/ai/suggestions?questionId=` (items with attemptId, mark, reason, provider, flagged, flagReason, status; plus waiting, stopped, problems), then `POST /v1/exams/:id/ai/accept {items}` to turn suggestions into marks. Done on the website: `ai.ts` is now only a client for these routes, `ai-settings.ts` saves keys to the server, and `results.ts` queues suggestions, polls, and shows "Use N" / "Use all suggestions" (flagged answers show a warning and no mark). Applying a suggestion goes through the normal marks route. Sample exams cannot use AI (they have no server). Before this the browser had to stop calling providers: `ai.ts askAi` and `openRouterBalance` go away, and keys are no longer kept in `hallpass.ai`. The OpenRouter balance check is not on the server yet. Suggestions are keyed by attempt id and question **id** (use `qids` from `results-data.ts`).
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [ ] | `scripts/ai-settings.ts`, `scripts/ai.ts` (provider keys) | Lecturer's key kept in the browser, calls made from the browser | `PUT /v1/ai/account` (key stored encrypted on the server), calls made by the server queue, `GET /v1/ai/usage` |
| [ ] | `results.ts` AI suggest | Browser calls the provider | `POST .../ai/suggest` |

## Step 10: photos and files (server and website connected)
Done on the website: new `scripts/pictures.ts` (shrink on the phone, upload, and show through an authenticated fetch); used by `exam-form.ts`, `question-bank.ts`, `take.ts` and `results.ts`. Sample exams without a server still keep photos on the device. What it had to do: (1) upload question pictures with `PUT /v1/images` (raw body, `Content-Type` of the file) and store the returned `ref` in the question `image` instead of a data URL; show them with `GET /v1/files/:id` (lecturer, fetch with credentials, then a blob URL) and `GET /v1/attempt/files/:id` (student, with the `x-attempt-token` header, so also fetch then a blob URL: an <img src> cannot send the header); (2) photo answers: upload with `PUT /v1/attempt/photos/:questionId` after shrinking on the phone, keep the returned `ref` as the answer, never send image data in `PUT /v1/attempt/answers` (it is refused); (3) Results and marking show photo answers through `GET /v1/files/:id`. Old data-URL pictures are no longer accepted by the server.
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | Photo answers in `take.ts`, question pictures in `exam-form.ts` | Data URLs in storage | `POST /v1/attempt/photo-url` signed uploads; question pictures in file storage |

## Admin area (done, server data)
| Done | Where | Uses now | Replace with |
|---|---|---|---|
| [x] | `pages/admin/index.astro` chart, live exams, students sitting, reports tile | `data/admin-data.ts` sample data | Real totals from the server |
| [x] | `pages/admin/exams.astro` (list, take down, restore) | Sample exams, actions kept in `hallpass.admin` | `GET /v1/admin/exams`, take down and restore with reason |
| [x] | `pages/admin/reports.astro` | Sample reports | Reports table, resolve with note |
| [ ] | `pages/admin/lecturers.astro` Exams and Students columns | Shows "–" | Counts from the server |
| [ ] | `pages/admin/system.astro` health list | Only API and database are live | Redis, file storage, email, backups report health when they exist |
| [ ] | Web app health item | "Not connected" | Check the site's own build |

## Other loose ends
- [ ] Lecturer pages that read exam data now wait for the server and show "Cannot reach the server" if it is down. Decide what a lecturer can still do offline on exam day (steps 5 to 8)
- [ ] `GET /v1/exams?full=1` sends every exam with pictures on each page load. Fine for now; switch to loading only the exam a page needs, and add caching, before many lecturers use it
- [x] Real email sending: the `/admin/mail` page (`scripts/admin-mail.ts`) saves SMTP settings and sends a test; verification and reset emails use it
- [ ] Set `PUBLIC_API_URL` when building the site for a real address, and `WEB_ORIGINS` on the server
- [x] Exam and bank copies are cleared on log out and when another lecturer signs in. Still to clear: `hallpass.session.*`, `hallpass.subs.*`, `hallpass.req.*`, `hallpass.in.*`, `hallpass.register` (move to the server in steps 4 to 8)
- [x] Built-in sample exams removed. Also moved to the server: Help & support report form (`POST /v1/reports`), grade scale (`/v1/grade-scale`), profile (`PATCH /v1/auth/profile`), new-exam defaults (`/v1/defaults`), student register (`/v1/students`). Old browser-only exam flow code (`take.ts` local path, local monitor sessions) is dead and can be deleted.
- [ ] Offline and slow-network states for every page that now loads from the server
