// Lecturer pages: confirm with the server that someone is signed in, load their exams, then show the page.
// This file waits (top-level await) before finishing, so any script that imports it first can read the
// signed-in lecturer's exams straight away. If nobody is signed in, the page is sent to /login and never runs on.
import { api, ApiError, type AdminUser } from './api';
import { syncExams } from './exams-api';

const root = document.documentElement;
document.querySelector('[data-retry]')?.addEventListener('click', () => location.reload());

async function start(): Promise<AdminUser | null> {
  try {
    const { user } = await api<{ user: AdminUser }>('GET', '/v1/auth/me');
    document.querySelectorAll('[data-me-name]').forEach((e) => (e.textContent = user.name));
    document.querySelectorAll('[data-me-email]').forEach((e) => (e.textContent = user.email));
    const note = document.querySelector<HTMLElement>('[data-unverified]');
    if (note && user.status === 'unverified') note.hidden = false;
    await syncExams(user.id);
    root.dataset.auth = 'ready';
    return user;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) { location.replace('/login'); return null; }
    root.dataset.auth = 'offline';
    const t = document.querySelector('[data-offline-text]'); if (t && e instanceof ApiError) t.textContent = e.message;
    return null;
  }
}

export const user = await start();
if (!user) await new Promise<never>(() => {}); // stop here: nothing below the import may run without a signed-in lecturer
