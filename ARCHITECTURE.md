# HallPass CBT: Structure and Network Plan

How exams are kept apart, and how we cope with bad networks. The app today keeps data in the browser. This is the plan for the server version, and the rules the browser version already follows.

## 1. One address for every exam

| What | Address | Notes |
|---|---|---|
| Student entry | `/exam/ABC123` | `ABC123` is that exam's own code. `/exam?code=ABC123` still works. |
| Exam room | `/take?id=<exam id>` | Opens after sign-in. Later: `/exam/ABC123/room`. |
| Lecturer start page | `/exams/start?id=<exam id>` | Lecturer only, behind sign-in. |
| Lecturer results, monitor | `/results`, `/monitor` | Show only the signed-in lecturer's exams. |

Rules:
- The **code is public** (printed on a link, a QR, the board). It only opens the entry page for that one exam. It never gives access to answers or results.
- The **exam id is private** and long (random, not guessable). Codes are short and are checked for uniqueness when an exam is published. Today a code is made from the id, so two exams could in theory share one. The server must reject a duplicate and pick another.
- Hosting needs one rewrite rule: `/exam/:code` serves the `/exam` page. It is in `web/vercel.json`. A `404` page also forwards `/exam/ABC123` for hosts with no rule.

## 2. Keeping exams apart (many courses, many lecturers, at once)

Everything is stored under the exam's own id. Two exams never share a record.

**In the browser today**
- `hallpass.exams` holds the list. Each exam's data uses its id in the key:
  `hallpass.session.<id>`, `hallpass.subs.<id>`, `hallpass.work.<id>.<student>`, `hallpass.in.<id>`, `hallpass.req.<id>`, `hallpass.marks.<id>`.
- A student's work key also includes their own number, so two students never overwrite each other, and one student writing two exams at once keeps both.

**On the server (next)**
```
school        id, name
user          id, school_id, role (admin | lecturer | invigilator), email, password hash
exam          id, school_id, owner_id, code (unique), title, course, settings, status
session       id, exam_id, opens_at, ends_at, pin, paused_at, ended
student       id, exam_id, matric_or_reg, name, department, level, carryover   (from the class list)
attempt       id, exam_id, student_id, device_id, started_at, last_seen, flags
answer        attempt_id, question_id, value, saved_at, version
submission    attempt_id, submitted_at, receipt_code, score
mark          attempt_id, question_id, marker_id, mark, note
audit         id, exam_id, who, what, at
```
- Every query filters by `exam_id` and the signed-in user's `school_id`. A lecturer can only read an exam they own or were given.
- Student requests carry an **attempt token** issued at sign-in. The token names one attempt in one exam, so it cannot write to another exam.
- Live updates use one channel per exam (`exam:<id>`). Students join only that exam's channel. The lecturer's monitor listens to the same channel.
- Answers go to `exam_id + attempt_id`, never to a shared inbox.

**Load.** Many exams start at the same time (a whole faculty). Writes are small (one answer at a time), so we batch, queue and keep each exam's rows together. A load test with the real class sizes comes before launch.

## 3. When the network is bad

Goal: **a student never loses an answer, and never loses their place.** The phone is the first copy, the server is the second.

### What happens today (browser only)
- Every answer is saved on the phone the moment it is typed.
- A banner appears when the connection drops and when it returns. Counts of drops are recorded.
- The timer runs on the phone and keeps counting offline.
- Submit writes to the phone's storage. The receipt shows a code made from the answers.

### What the server version must do
1. **Save locally first, then send.** Each answer goes to an *outbox* on the phone, then is sent in the background. A small label shows "Saved" (on phone) or "Saved and sent" (on server).
2. **Send in small batches with a retry.** On failure wait 1s, 2s, 4s, 8s, up to 30s, with a little randomness so thousands of phones do not retry together. Retry again as soon as the browser says it is back online.
3. **Safe to repeat.** Every answer carries an id and a version number. The server accepts it once and ignores copies. The last version wins.
4. **Submit is also queued.** If submit cannot reach the server, the phone keeps the final answers and keeps trying. The screen says: "Your answers are saved on your phone. We are sending them. Do not close this page." The receipt shows **Pending** until the server confirms, then **Confirmed** with the code.
5. **The server holds the clock.** The server sets the end time. The phone shows a timer that is corrected from the server's time whenever it connects. If a student is offline when time ends, they may keep writing for a short **grace window** (for example 3 minutes); anything saved on the phone after the end time is marked *late* and the lecturer decides.
6. **Resume after a crash.** Signing in again with the same number on the same device continues the same attempt with the saved answers and the server's remaining time.
7. **Dead phone or no signal at the end.** The lecturer or invigilator can:
   - Use **Outage pause** to stop the timer for everyone in the hall (reason logged).
   - Scan the student's **recovery QR** (their saved answers, compressed) to submit for them.
   - Open the student's attempt and mark it *Submitted by invigilator*.
8. **Low battery.** Below 20% the app saves and sends at once and warns the student.
9. **Slow, expensive data.** Answers are text only and tiny. Photos are shrunk before sending. A "data saver" mode delays the heavy parts (pictures) until the end.
10. **Lecturer view.** The live monitor shows for each student: online, offline for N minutes, last sync time, and "N answers not sent yet". The lecturer sees problems before the exam ends.

### Network problem table

| Problem | What the student sees | What happens |
|---|---|---|
| Signal drops | Yellow banner: "You are offline. Keep writing." | Answers saved on phone, queued to send |
| Signal returns | "Back online. Sending your answers." | Outbox empties, label turns to "Sent" |
| Slow network | "Sending…" on the saved label | Small batches, retry with back-off |
| Server down | Same as offline, plus lecturer sees an alert | Phones keep queues; server recovers and receives them |
| Phone closes the browser | Nothing lost | Sign in again, the attempt resumes |
| Phone dies | — | Invigilator uses recovery QR or marks the attempt |
| Time ends while offline | "Time is up. Submitting when you connect." | Grace window, late flag if after it |
| Two devices, one student | The second is asked to confirm | First device is signed out, or the lecturer approves |

### Not allowed
- Never trust a score or time sent by the phone. The server recomputes scores from stored answers and decides the end time.
- Never delete the phone's copy until the server confirms the submission.

## 4. Build order

1. Server, database and accounts (sections 1 and 2).
2. Outbox, retries, idempotent writes and server clock (section 3, items 1 to 6).
3. Live monitor sync status, outage pause, recovery QR (items 7 and 10).
4. Load test with real class sizes and bad-network tests (throttled and offline).
