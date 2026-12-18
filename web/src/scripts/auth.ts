// Lecturer sign-up and sign-in pages.
import { api, ApiError, passwordProblem, type AdminUser } from './api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const form = $<HTMLFormElement>('[data-auth-form]');
if (form) {
  const mode = form.dataset.authForm;
  const err = $('[data-error]')!, done = $('[data-done]')!;
  const val = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();
  const params = new URLSearchParams(location.search);

  const start = async () => {
    if (params.get('out')) { await api('POST', '/v1/auth/logout', {}).catch(() => {}); ['hallpass.exams', 'hallpass.bank', 'hallpass.cacheUser'].forEach((k) => localStorage.removeItem(k)); return; }
    api<{ user: AdminUser }>('GET', '/v1/auth/me').then((r) => location.replace(r.user.role === 'admin' ? '/admin' : '/dashboard')).catch(() => {});
  };
  start();
  if (params.get('out')) { done.hidden = false; done.textContent = 'You have been logged out.'; }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const email = val('email'), password = (form.elements.namedItem('password') as HTMLInputElement).value;
    if (!/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Enter a valid email.'; return; }
    if (mode === 'signup') {
      if (val('name').length < 2) { err.textContent = 'Enter your full name.'; return; }
      const p = passwordProblem(password, email);
      if (p) { err.textContent = p; return; }
    } else if (!password) { err.textContent = 'Enter your password.'; return; }
    const btn = $<HTMLButtonElement>('[data-submit]')!;
    btn.disabled = true;
    try {
      if (mode === 'signup') {
        const r = await api<{ status?: string }>('POST', '/v1/auth/signup', { name: val('name'), institution: val('institution'), email, password });
        if (r.status === 'check_email') {
          form.hidden = true; done.hidden = false;
          done.textContent = `Check your email. We sent a link to ${email}. Open it to confirm your account, then log in.`;
        } else location.replace('/dashboard');
      } else {
        const { user } = await api<{ user: AdminUser }>('POST', '/v1/auth/login', { email, password });
        location.replace(user.role === 'admin' ? '/admin' : '/dashboard');
      }
    } catch (x) {
      err.textContent = x instanceof ApiError ? (x.code === 'locked' ? `Too many wrong tries. Try again in ${Math.ceil(x.retryAfter / 60)} minutes, or reset your password.` : x.message) : 'Something went wrong.';
      btn.disabled = false;
    }
  });

  $<HTMLFormElement>('[data-forgot]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('[data-forgot-msg]')!, email = $<HTMLInputElement>('[data-forgot-email]')!.value.trim();
    if (!email) { msg.textContent = 'Enter your email.'; return; }
    try { await api('POST', '/v1/auth/forgot', { email }); msg.textContent = 'If an account exists for that email, a reset link has been sent.'; }
    catch (x) { msg.textContent = x instanceof ApiError ? x.message : 'Something went wrong.'; }
  });
}
