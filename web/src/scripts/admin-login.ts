import { api, ApiError, type AdminUser } from './api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const form = $<HTMLFormElement>('[data-login]');
const err = $('[data-error]');
const field = (n: string) => form.elements.namedItem(n) as HTMLInputElement;
const params = new URLSearchParams(location.search);

async function start() {
  if (params.get('out')) await api('POST', '/v1/auth/logout', {}).catch(() => {});
  try {
    if (!(await api<{ needsSetup: boolean }>('GET', '/v1/setup/status')).needsSetup) { if (!params.get('out')) await api<{ user: AdminUser }>('GET', '/v1/auth/me').then((r) => r.user.role === 'admin' && location.replace('/admin')).catch(() => {}); return; }
    location.replace('/admin/setup');
  } catch (e) { err.textContent = e instanceof ApiError ? e.message : ''; }
}
start();
if (params.get('denied')) err.textContent = 'That account is not an admin.';

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = field('email').value, password = field('password').value;
  if (!email.trim() || !password) { err.textContent = 'Enter your email and password.'; return; }
  const btn = $<HTMLButtonElement>('[data-submit]');
  btn.disabled = true; err.textContent = '';
  try {
    const { user } = await api<{ user: AdminUser }>('POST', '/v1/auth/login', { email, password });
    if (user.role !== 'admin') { await api('POST', '/v1/auth/logout', {}); err.textContent = 'That account is not an admin. Lecturers sign in on the lecturer page.'; return; }
    location.replace('/admin');
  } catch (e) {
    err.textContent = e instanceof ApiError ? (e.code === 'locked' ? `Too many wrong tries. Try again in ${Math.ceil(e.retryAfter / 60)} minutes, or reset your password.` : e.message) : 'Something went wrong.';
  } finally { btn.disabled = false; }
});

const show = $<HTMLInputElement>('[data-show]');
show.addEventListener('change', () => (field('password').type = show.checked ? 'text' : 'password'));

$<HTMLFormElement>('[data-forgot]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('[data-forgot-msg]');
  const email = ($<HTMLInputElement>('[data-forgot-email]')).value.trim();
  if (!email) { msg.textContent = 'Enter your email.'; return; }
  try { await api('POST', '/v1/auth/forgot', { email }); msg.textContent = 'If an account exists for that email, a reset link has been sent.'; }
  catch (x) { msg.textContent = x instanceof ApiError ? x.message : 'Something went wrong.'; }
});
