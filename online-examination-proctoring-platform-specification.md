# Project Specification: High-Concurrency Online Examination & Proctoring Platform

## 1. Executive Summary & Core Objectives

The goal is to build a scalable, cost-effective, cross-platform web application (Progressive Web App) that enables university lecturers to conduct high-stakes online assessments for large cohorts (1,000+ students per class, up to **5,000 concurrent active users** across multiple courses).

### Key Constraints & Goals:

* **Zero App Store Friction:** Must work seamlessly on Laptops, Android, and iOS via mobile/desktop browsers without Apple App Store or Google Play Store fees.
* **High Concurrency:** Must handle massive traffic spikes (e.g., 5,000 students entering a waiting room simultaneously and submitting within the final 60 seconds) without crashing.
* **Cost-Effective Hosting:** Designed to be prototyped on PaaS platforms (Vercel/Render) and scaled predictably on paid tiers or a dedicated VPS.
* **Automated Grading & Export:** Instant grading for objective questions, AI-assisted grading for theory/essay questions, and one-click Excel/CSV export.

---

## 2. Proposed Tech Stack & Architecture

To prevent server bottlenecks during sudden test submissions, the system requires an event-driven, non-blocking architecture.

* **Frontend:** React or Next.js (configured as a responsive PWA) with Tailwind CSS.
  * *Offline Resilience:* LocalStorage/IndexedDB caching to temporarily save student answers locally if their mobile network fluctuates mid-exam, syncing automatically when connection resumes.
* **Backend:** Node.js (Fastify or NestJS) or Go (Golang) for high-concurrency, low-memory footprint request handling.
* **Primary Database:** PostgreSQL (with PgBouncer for connection pooling to survive burst traffic).
* **Caching & Queueing:** Redis (for session management, caching active exam questions so the DB isn't queried 5,000 times per second, and queuing exam submissions/AI grading jobs).
* **File Parsing & Export:**
  * Input: OCR/Document parser (e.g., `pdf-parse`, `mammoth`, or LLM vision/text extraction) to convert uploaded lecturer question papers into structured JSON tests.
  * Output: `ExcelJS` or `SheetJS` to generate downloadable `.xlsx` and `.csv` grade sheets.

---

## 3. Core Functional Modules

### A. Lecturer Portal & Test Creation

* **Multi-Format Test Ingestion:** Lecturers can manually type questions or upload existing question documents (PDF/DOCX/Images) to be parsed into digital questions.
* **Question Types:** Objective (Multiple Choice, True/False) and Theory (Short answer, Essay).
* **Course & Access Management:** Each course (e.g., `CSC 301`) generates a unique, time-bound shareable URL and QR code.
* **Synchronized Waiting Room:** Students join via link/QR code into a lobby displaying a server-synced countdown timer. When the timer hits `00:00`, the exam unlocks simultaneously for all authenticated students.

### B. Anti-Cheating & Proctoring Engine (Web-Feasible Approaches)

*Note for Technical Review: Standard web browsers restrict hardware-level access (like Bluetooth pairing to a "parent device" or strict OS lockdown). Below is the web-feasible implementation strategy:*

1. **Browser Focus & Fullscreen Enforcement:**
   * Utilize the `Fullscreen API` and `Page Visibility API` (`visibilitychange`, `blur` events) to log when a student switches tabs, minimizes the browser, or opens another app.
   * Configurable strike system (e.g., 3 tab-switch warnings result in automatic test submission).
2. **Dynamic Randomization:**
   * Randomize question order and multiple-choice option order per student session to prevent side-by-side copying.
   * Support question pools (e.g., pulling 40 random questions from a bank of 100).
3. **Location & Presence Verification (Realistic Web Alternatives):**
   * **Browser Geolocation API:** Capture GPS coordinates (requires user permission; can be spoofed on rooted devices, so best used as a soft flag rather than a hard block).
   * **IP Subnet / Campus Wi-Fi Verification:** Verify if students are connected to the same local router/campus network IP range.
   * **Rotating Session PIN:** Lecturer displays a dynamic 4-digit PIN on the projector/board that refreshes every few minutes, which students must enter to unlock/continue the exam (proves physical presence in the hall without needing Bluetooth).

### C. Grading Engine (Standard + AI-Assisted)

* **Objective Auto-Grading:** Instant deterministic scoring upon submission.
* **AI-Assisted Theory Grading (New Feature):**
  * **Rubric-Based Evaluation:** Lecturer provides a marking scheme/expected key points per theory question.
  * **Asynchronous Processing:** Upon submission, theory answers are pushed to a Redis job queue (e.g., BullMQ) and evaluated via an LLM API (e.g., Claude Haiku/Sonnet or GPT-4o-mini) to avoid slowing down the exam server.
  * **Human-in-the-Loop:** The AI assigns a suggested score and brief justification; the lecturer reviews, adjusts if necessary, and approves before final export.
* **Excel Export:** Compiles Student Name, Matric/ID Number, Individual Question Scores, Total Score, Tab-Switch Flags, and Submission Timestamp into a clean `.xlsx` sheet.

---

## 4. Hosting & Scalability Strategy (Vercel / Render)

* **Frontend:** Deploy on **Vercel** (leverages global CDN edge caching for static assets, handling 5,000 initial page loads effortlessly).
* **Backend & Databases:** Deploy on **Render** (or a single high-spec Linux VPS like DigitalOcean/Hetzner for predictable flat-rate pricing).
  * *Free Tier Warning:* Render's free web services sleep after 15 minutes and lack the RAM/CPU for 5,000 concurrent connections. Production exams require paid autoscaling instances or a dedicated VPS, Redis caching, and database connection pooling.

---

## 5. Questions & Verification Checklist for Technical Review (Claude)

Please review this architecture and provide feedback on:

1. **Feasibility & Bottlenecks:** Are there any hidden failure points when scaling this stack (Next.js + Node/Go + Postgres + Redis) to 5,000 concurrent users on Render/Vercel?
2. **Anti-Cheating Alternatives:** Given iOS Safari and Android Chrome sandbox restrictions, what are the most reliable, low-friction ways to verify physical classroom presence and prevent cheating without native apps?
3. **AI Grading Pipeline:** What is the most cost-effective and accurate prompt/queue architecture for batch-grading 5,000 theory submissions using LLMs while preventing hallucinations or prompt injection from students?
4. **Recommended Libraries/Tools:** Suggest specific open-source libraries, load-testing tools (e.g., k6, Artillery), or UX improvements that would make this MVP faster to build and more resilient.