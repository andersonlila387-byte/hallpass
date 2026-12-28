# HallPass CBT: Tasks

Tick a box when the work is built and tested in the browser. Ideas and details are in [FEATURES.md](FEATURES.md).

## Phase 1: Student phone features (no server needed)
- [x] In-app browser blocker on `/exam` (built; not tested inside a real WhatsApp browser)
- [x] Submission receipt with verification code (checking the code on Results is in Phase 2)
- [x] Screen watermark with the student's matric number
- [x] Low-battery warning (built; not tested on a real phone, Chrome and Android only)
- [x] Built-in calculator and rough-work pad
- [x] Dark mode in the exam room

## Done outside the phases
- [x] Student waiting page with name, number, level, department, faculty, carryover, course, date, venue, supervisor
- [x] Supervisor field on Create exam
- [x] AI in Settings: Claude, Gemini, ChatGPT, OpenRouter, own key, backup provider, monthly limit, usage meter
- [x] "Suggest a mark with AI" on theory answers (lecturer decides)

- [x] Waiting page: loading block at the top, details below
- [x] One address per exam: /exam/ABC123 (needs the host rewrite in web/vercel.json)
- [x] Plan for separate exams and bad networks: [ARCHITECTURE.md](ARCHITECTURE.md)

## Phase 2: Lecturer tools (no server needed)
- [x] Outage pause (stop the timer for everyone, with a reason, time given back, logged)
- [x] Auto-regrade: bonus to all, accept another option, with a log
- [x] Blind theory marking toggle
- [x] Quick-tap marking rubrics (set per theory question when creating the exam)
- [x] Carryover and resit filter on grade sheets (Results already had one)
- [x] Verify a receipt code on the Results page
- [x] AI is opt-in per exam, theory answers only, with a "suggest for all unmarked" button

## Phase 3: Student and hall
- [ ] Accommodation profiles (extra time, larger text) saved per matric number
- [ ] Seat or row field at hall entry
- [ ] Digital exam docket with QR code, and a scan check for invigilators
- [ ] Emergency QR answer recovery
- [ ] Script appeal window after results

## Phase 4: Needs the server
- [x] Server plan written: [SERVER-PLAN.md](SERVER-PLAN.md) (section 11 has recommended decisions: school-first, multi-school ready, no pricing)
- [x] Server steps 1 and 2: API project, Postgres, accounts, sessions, admin routes, 21 tests (see server/README.md)
- [x] Admin set-up, login, sign-out, forgot/reset, lecturers (search, suspend, restore), rules and limits and activity log now use the real server
- [x] Lecturer sign-up, log in, log out, forgot password and the dashboard sign-in check use the real server
- [x] Admin Overview, Exams, Reports and Lecturers counts read the server (migration 011)
- [x] Real email sending (done, not yet tried with a real provider): SMTP settings saved by the admin on Admin > Email (password encrypted), test email button, retry outbox, environment fallback. Checked in the browser against a local test mail server. Not built: result-notice and exam-link emails
- [x] Server step 3, server side: exams, questions, separate answer keys, class lists, publish checks, unique codes, question bank, ownership (see server/README.md, 36 tests)
- [x] Server step 4, server side: exam lookup by code, student sign-in with class list and access code, attempt tokens, join requests and approval, hall code and location checks, late-entry cutoff, start and end of a session (63 tests in total, see server/README.md)
- [x] Server step 4, website side: student entry wizard, waiting for approval, hall code and venue checks, lecturer approvals, Start, End and Clear all use the server. A student on another device can now join (answers still saved on their device until step 6)
- [x] Server step 5, server side: pause and resume with a log, cancel, add time for everyone, extra time for named students, personal end times, reset (73 tests in total)
- [x] Server step 5, website side: Start page Pause, Resume, End, Cancel and Add time use the server; students' clocks follow the server, pauses and personal extra time
- [x] Server step 9, server side: encrypted AI keys, server-side provider calls, job queue, suggestions the lecturer accepts, injection flags, usage meter and monthly limit, backup provider (121 tests in total, provider replaced by a fake in tests)
- [x] Server step 10, server side: question pictures and photo answers kept as files (not in the database), real image type check, size caps, owner-only reading, cleanup on delete and reset (129 tests in total). Disk storage only; no S3 yet
- [x] Server step 10, website side: question pictures (exam form, question bank) and photo answers (exam room) upload to the server; pictures show through authenticated fetches, including on the Results page
- [x] Server step 9, website side: Settings AI page and the Results AI buttons (per answer, bulk, and in the Edit dialog) use the server; no AI key is kept in the browser any more
- [x] Server step 8, server side: results computed on the server, theory marking (blind option), adjustments, question fixes, receipt check, grading scale, dashboard overview (109 tests in total)
- [x] Server step 8, website side: Results and grade sheets read and write the server; dashboard top four figures are real (the rest of the dashboard is still sample data)
- [x] Server step 7, server side: live monitor routes (per exam and overview), network-problem detection, retake keeps the first attempt in an archive (98 tests in total)
- [x] Server step 7, website side: both live monitor pages read the server (every 10 seconds); Add time, End, Cancel and Allow retake go through it
- [x] Server step 6, server side: answers saved as students write, submit with receipt and objective scoring, automatic submit of unfinished attempts, lecturer submissions list, retake (90 tests in total)
- [x] Server step 6, website side: the exam room saves as students write, restores on a refresh or new phone, submits with a server receipt; Start page lists server submissions. Results, monitor and grade sheets still read old local data (steps 7 and 8)
- [x] Server step 3, website side: Create exam, Exams list, question bank, class lists and share codes use the server. Exams made before the server existed are uploaded once as drafts (rows in FRONTEND-CONNECT.md)
- [ ] Outbox, retries and safe repeat writes for answers and submit
- [ ] Unique exam codes checked on publish
- [ ] Sync status per student on the live monitor
- [ ] Lecturer accounts and real sign-in
- [ ] Server-side timer and submission
- [ ] Exam code works on any device
- [ ] Two-step result moderation and invigilator roles
- [ ] Network and device flags in the live monitor
- [ ] Hosting, domain and HTTPS
- [ ] Load test for many students starting together

## Phase 5: Security and AI (see FEATURES.md section 5)
- [ ] One active device per student
- [ ] Question pools (random subset per student)
- [ ] Answer-similarity report
- [ ] Timing flags and copy, paste, print tracking on the live monitor
- [ ] Camera snapshots with consent
- [ ] Audit log
- [ ] AI: write questions from notes, summarise class results, mark photo answers
- [ ] Roles, privacy policy and NDPR, backups, status page (no billing: free for now)

## Admin area (built, on server data)
- [x] Admin sign-in and first-run set-up (two columns, hashed password, lock after 5 wrong tries)
- [x] Sticky top bar with search, reports bell and account menu
- [x] Overview with sign-up chart, Lecturers, Exams (take down with a reason), Reports, System limits
- [x] Phone bottom bar and menu for the admin
- [x] Sample data and the on-device account replaced by the server
- [x] Everything is real: no sample exams, sample dashboard, sample admin data or fake profile remain; the dashboard, grade scale, new-exam defaults and the student register are saved on the server (migrations 011, 012)

## Later ideas
- [ ] Randomised numbers in questions
- [ ] Camera snapshots and face check
- [ ] More question types, import from Word
- [ ] AI-assisted theory marking
- [ ] Question analysis and result charts
- [ ] Email or SMS notices


What still needs connecting on the website, step by step: see FRONTEND-CONNECT.md

## Network breaks (student side)
- [x] Answers are kept on the device and re-sent in the background; the exam page, questions and clock are cached on the device so a refresh during an outage still opens the paper
- [x] A submit that cannot be sent is queued and sent by itself when the connection returns (`hallpass.submitq.<exam>`)
- [x] Service worker (`web/public/sw.js`) keeps the student pages and scripts for a reload with no network at all

## Online version (Vercel and Neon)
- [x] The server runs without a disk or an always-on process; settings in vercel.json, steps in HOSTING.md
- [ ] Test copy online, 500-student load test, real phones
- [ ] Database backups and a practice restore
