// Confirms with the server that an admin is signed in, fills the header, and shows the page.
// Other admin scripts wait on `ready`: it resolves to the admin, or null when they are being sent elsewhere.
import { api, ApiError, type AdminUser } from './api';

const initials = (n: string) => n.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'A';
const root = document.documentElement;

async function check(): Promise<AdminUser | null> {
  try {
    const { user } = await api<{ user: AdminUser }>('GET', '/v1/auth/me');
    if (user.role !== 'admin') { location.replace('/admin/login?denied=1'); return null; }
    document.querySelectorAll('[data-admin-name]').forEach((e) => (e.textContent = user.name));
    document.querySelectorAll('[data-admin-email]').forEach((e) => (e.textContent = user.email));
    document.querySelectorAll('[data-admin-initials]').forEach((e) => (e.textContent = initials(user.name)));
    root.dataset.auth = 'ready';
    return user;
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) {
      root.dataset.auth = 'offline';
      const t = document.querySelector('[data-offline-text]'); if (t) t.textContent = e.message;
      return null;
    }
    try {
      const s = await api<{ needsSetup: boolean }>('GET', '/v1/setup/status');
      location.replace(s.needsSetup ? '/admin/setup' : '/admin/login');
    } catch { root.dataset.auth = 'offline'; }
    return null;
  }
}

export const ready: Promise<AdminUser | null> = check();
document.querySelector('[data-retry]')?.addEventListener('click', () => location.reload());
