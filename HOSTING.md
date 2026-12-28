# Put HallPass online (Vercel and Neon, free plans)

One Vercel project holds both the website and the server ([vercel.json](vercel.json)). Neon keeps the database, including photos.

**Status:** online at https://hallpass-cbt.vercel.app since 29 December 2026 (Vercel project `hallpass-cbt`, Neon database `hallpass-db`, London). The database and secret settings were made with `node scripts/go-live.mjs`. To publish a change: `vercel deploy --prod`. Not yet tried by a real class: do the checks at the end first.

## Before you start
- Vercel's free plan is only for "personal or non-commercial use", and Vercel does not say whether a lecturer's class counts. Ask Vercel support, or have the school agree to a paid plan, before a department depends on it.
- If a free limit runs out, Vercel can stop the site until the 30 days are over. Do not plan more than about five 500-student exams a month.
- Neon's free plan can only go back 6 hours. After every exam, download the grade sheets.

## Steps
1. **Vercel:** Add New > Project, and import the GitHub repository. Leave the root folder as it is. Do not press Deploy yet.
2. **Neon:** in the Vercel project open Storage, add Neon, choose the **Free** plan and the region **London (eu-west-2)**, next to the server. Connect it to **Production only**. This sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED` for you.
3. **Settings > Environment Variables**, for Production. Type these in Vercel yourself and never send them in a chat:

   | Name | Value |
   |---|---|
   | `SETUP_CODE` | A long code you make up. You need it once, to create the admin account. |
   | `AI_MASTER_KEY` | Output of the command below. **Keep a copy somewhere safe.** Without it, saved AI keys and the email password cannot be read. |
   | `CRON_SECRET` | Output of the same command, run again. |

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```
4. **Deploy.** The database tables are made during the build. A build that cannot reach the database fails, and the version already online stays.
5. Open `/v1/health` on your address. It must say `"ok":true`. Then open `/admin`, enter the set-up code and create the admin account.
6. **Admin > Email:** add a mail service and press "Send test email". Lecturers cannot confirm their address without it.

`WEB_ORIGINS` is only needed if you use an address Vercel does not know about. For a test copy, use a second Vercel project with its own Neon database, never the real one.

## How it differs from a normal server
- **Background work** (submitting students whose phone died, sending waiting emails, AI marking) is set off by ordinary requests, by a daily call at 02:00 UTC, and, for submitting, whenever the lecturer opens the results.
- **AI marking** goes on while the lecturer has the marking page open. If the page is closed it may stop after a few minutes and goes on the next time it is opened.
- **Photos** are in the database (`file_bytes`), not on a disk. Neon Free holds 1 GB in all, very roughly 5,000 photos.
- **Strict limits** (log in, sign up, access codes) are counted in the database. The roomy flood limits are counted by each running copy.

## Before a real exam
- [ ] 500-student load test on the test copy
- [ ] 10 to 20 students on their own phones and mobile data, iPhones included
- [ ] AI marking with a real key, checked by the lecturer
- [ ] A way to back up the database, and one practice restore
- [ ] A paper version ready for the first exam
