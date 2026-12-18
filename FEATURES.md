# HallPass CBT: Features

Status of the web app in `web/`. Everything below works today in the browser, with data stored on the device (no server yet).

## 1. What we have

### Public site
- Landing page, login and sign-up (split layout with illustration)
- `/exam`: student entry wizard: Welcome, Set up your device, Set up exam controls, Sign in (name, matric or registration number, department, level, carryover, access code)
- `/support`: help centre with search, 17 FAQs, "Exam day in five steps", problem report (copy or save as file)

### Lecturer portal
- **Dashboard** (Testora-style) with phone bottom navigation
- **Exams**: list with status (Draft, Scheduled, Completed), search and filters
- **Create exam** (6 steps): details, questions, rules, schedule/venue, students, review and publish
  - Objective and theory questions (short text, number, essay, photo of written answer), electives, marks, question pictures
  - Shuffle questions and options, access code, hall PIN, late-entry minutes, strikes for leaving the screen, extra time for listed students
  - Venue with location check (radius), or remote exam
  - Defaults from Settings applied to new exams
- **Share panel**: exam code, link, QR code, WhatsApp, email, copy message
- **Start page**: lecturer starts the countdown, sets hall PIN, approves join requests, ends or cancels the session
- **Live monitor**: who is in, who is writing, last seen, flags, offline time
- **Students**: class list upload (Excel or CSV), manual add, retake permission
- **Results**: marks per student, theory marking, adjustments, pass mark
- **Question bank**: save, search and reuse questions across exams
- **Grade sheets**: the lecturer arranges the Excel columns (S/N, matric number, name, scores, grade, remark and more), previews, then downloads `.xlsx` or CSV; saved arrangements; use headings from their own sheet; grading scale editor
- **Settings**: profile, new-exam defaults, backup and restore, erase all data
- Sample exams for trying the system

### Student exam room (`/take`)
- Waiting room, countdown, full-screen **hall code** page (entry closes after the late-entry time)
- Question screen: question list with colour states (answered, not answered, marked for review, not visited), Mark for review, Clear answer, Previous/Next, phone question sheet
- Timer pill (amber at 10 minutes, red at 2), auto-submit at time end
- Answers saved on the device as the student writes; works through a network drop
- Warnings and strikes when the student leaves the screen; recorded for the lecturer
- Students never see correct answers; objective score computed on submit
- Full-screen cards on phones

## 2. What is not done yet (needed before real use)

| Item | Why it matters |
|---|---|
| **Server and database** | Today an exam code only works on the device that created it. Students on their own phones need a server. |
| **Real sign-in for lecturers** | Login is not backed by accounts. Email and password changes need a server. |
| **Server-side timer and submission** | Stops tampering with the device clock; keeps one source of truth. |
| **Hosting and a real domain** | `/exam` on the live domain, HTTPS (needed for location and camera). |
| **Load test** | The spec targets many students starting at once. |

## 3. Feature ideas

**Exam integrity**
- Camera snapshots at random times, or face check at entry
- Block copy, paste and right click inside the exam
- Detect split screen or window resize on phones
- Device lock: one active device per student
- Question pool: each student gets a random subset
- Sign-in photo or ID card photo at entry

**Students**
- Result slip after marking (PDF)
- Review mode after the exam, if the lecturer allows it
- "Resume" after a crash, with remaining time
- Practice test with sample questions
- Low-data mode and installable app (PWA offline)
- Text size and high-contrast options; screen reader checks

**Lecturers**
- Question types: true/false, fill in the blank, matching, image hotspot
- Math and code formatting in questions
- Import questions from Word or Excel
- AI-assisted theory marking, with the lecturer approving each mark
- Question analysis: which questions most students missed
- Result charts and department comparison
- Several invigilators with their own login
- Announcements to students mid-exam ("10 minutes left", "correction on Q3")
- Time extension for one student or everyone
- Email or SMS result notices

**Admin and institution**
- Roles: admin, head of department, lecturer, invigilator
- Department and course lists managed centrally
- Audit log of who changed what
- Export to the school's portal format
- Backups and data retention rules

**Quality**
- Automated tests for scoring, timer and entry rules
- Error reporting and a status page
- Support inbox connected to the problem report form

## 4. More ideas (backlog)

High-value features focused on reliability, exam integrity, faster marking and phone-first student use.

### Dispute-proof exams
- **Submission receipt and verification code:** after submitting (or auto-submit) show a screenshot-friendly receipt with matric number, time, number of questions answered and a short verification code. Ends "I submitted, why is my score zero?" disputes.
- **Emergency QR answer recovery:** if a phone loses internet for good at the end, turn the locally saved answers into a compressed QR code or text block. An invigilator scans it on their own device and submits for the student.
- **Outage pause:** one button for the lecturer or invigilator to pause the timer for everyone in the hall during a power cut or network outage, with a reason logged.
- **Low-battery warning and forced sync:** warn the student under 20% battery and sync answers at once.
- **In-app browser blocker on `/exam`:** detect WhatsApp, Instagram and Facebook built-in browsers (they break full screen, location and camera) and tell the student to open the link in Chrome or Safari.

### Exam integrity
- **Screen watermark:** show the student's matric number faintly and diagonally behind the questions to discourage photographing the screen.
- **Randomised numbers:** placeholders in questions (for example `Find the force for mass = {m} kg`) so neighbours get different numbers and the answer is computed automatically.
- **Network and device flags:** in the live monitor, flag devices that share unusual network patterns or change IP or device mid-exam.
- **Seat or row at entry:** optional seat field at hall check-in so invigilators can compare suspicious activity or identical answers by position.

### Lecturer and marking
- **Auto-regrade:** if a question or key is wrong, "Award bonus to all" or "Accept both B and C" recalculates every score and logs the change.
- **Blind theory marking:** hide names and matric numbers while marking essays and photo answers.
- **Quick-tap rubrics:** define criteria (Definition 2, Example 3, Neatness 1) and tick boxes to score theory answers.
- **Carryover and resit grade sheets:** filter and export carryover students separately (the carryover flag is already captured at sign-in).
- **Two-step moderation:** a head of department or second lecturer signs off scores before release or export.

### Student comfort
- **Calculator and scratchpad:** basic or scientific calculator and a rough-work pad inside `/take`.
- **Dark mode:** less eye strain, saves battery.
- **Accommodation profiles:** save extra time (for example +25%), larger fonts or special rules against a matric number once, and apply them to every exam.
- **Digital exam docket:** a downloadable pass with a QR code that invigilators scan at the door to confirm registration for that exam.
- **Script appeal:** after results are out, a limited window (for example 48 hours) for the student to request a review of a theory question with a short note, sent to the lecturer.

### Suggested order
1. Server, accounts and server-side timer (nothing else works for real students without these)
2. Submission receipt, in-app browser blocker, low-battery sync, outage pause
3. Calculator, dark mode, watermark
4. Rubrics, blind marking, auto-regrade, moderation
5. QR answer recovery, docket, appeals, randomised numbers

## 5. Essential features for a school product

What schools will expect before they adopt HallPass. These come on top of sections 3 and 4.

### Exam security (what stops cheating)
- **Server-side everything that counts:** timer, answer storage and scoring on the server, never on the student's device. Without this, a student can change the clock or edit saved answers.
- **One active device per student:** a second sign-in with the same matric number is blocked or flagged, and the lecturer can approve a device switch.
- **Question and option shuffling per student** (done) plus **question pools**: each student gets a random subset, so neighbours rarely share a paper.
- **Answer-similarity report:** after the exam, flag pairs of students with unusually similar wrong answers or identical theory text.
- **Timing flags:** answers that arrive too fast, long gaps followed by many answers, or the same pace as a neighbour.
- **Focus, copy and paste tracking** (leave-screen is done): count copy, paste, print and right-click attempts and show them on the live monitor.
- **Camera snapshots or live check** with consent: a photo at entry and random photos during the exam, kept only for the lecturer.
- **Entry control:** hall code (done), access code (done), venue location (done), class-list match (done), plus seat number.
- **Audit log:** every change to marks, time, scores and settings, with who and when.
- **Honest limits:** a phone browser cannot stop a second phone, a smart watch or a friend. HallPass reduces and records cheating; invigilators in the hall are still needed.

### AI (bring your own key)
- **Done:** Settings lets the lecturer pick Claude, Gemini, ChatGPT (OpenAI) or OpenRouter, paste their own key, choose a model, set a backup provider, set a monthly token limit, and see tokens used this month. OpenRouter can also show its remaining balance. In Results, "Suggest a mark with AI" fills a theory mark that the lecturer must accept.
- **Why it cannot run out for HallPass:** each lecturer pays their own provider, so there is no shared HallPass token pool. If one account runs dry, the backup provider takes over, and the lecturer can always mark by hand.
- **Next AI uses:** write questions from lecture notes or a topic; improve unclear questions; explain a score in plain words for a student's appeal; summarise class results ("most missed topics"); mark photo answers (handwriting) with vision models.
- **Rules for AI:** names are never sent; the lecturer always makes the final mark; usage is shown clearly; a key lives only in the browser until the server exists, then it must be stored encrypted on the server.

### Product basics a school will ask about
- **Accounts and roles:** admin, head of department, lecturer, invigilator, student, with a school-wide course and department list.
- **Privacy and data:** a privacy policy, data retention rules, delete-on-request, and NDPR (Nigeria) compliance. Student data is personal data.
- **Backups, uptime and support:** daily backups, a status page, a support inbox and a hotline on exam day.
- **Reliability:** load test with the real class size, offline-safe answers (done), a way to recover a lost phone (QR recovery).
- **Reports:** results by course, department, faculty and session; pass rates; question analysis; export in the school portal's format.
- **Notices:** email or SMS to students (exam time, venue, result ready) and to invigilators.
- **Plans and billing:** not planned. HallPass is free for now; only usage is counted per school.
- **Accessibility and language:** screen reader support, large text, high contrast, and a simple-English interface.
