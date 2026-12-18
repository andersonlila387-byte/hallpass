// Settings: your details and new-exam defaults, saved on the server.
import './dash-live';
import { api, ApiError } from './api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const mine = () => Object.keys(localStorage).filter((k) => k.startsWith('hallpass.'));
const flash = (el: HTMLElement, text: string) => { el.textContent = text; setTimeout(() => { if (el.textContent === text) el.textContent = ''; }, 3000); };

/* ---------- Your details (saved on the server) ---------- */

const profile = $<HTMLFormElement>('[data-profile]');
const pf = (n: string) => profile.elements.namedItem(n) as HTMLInputElement;
const titles = ['Prof', 'Dr', 'Mrs', 'Mr', 'Ms'];
const splitName = (full: string) => { const [first, ...rest] = full.split(/\s+/); return titles.includes(first) && rest.length ? { title: first, name: rest.join(' ') } : { title: '', name: full }; };
try {
  const { user } = await api<{ user: { name: string; email: string; institution: string } }>('GET', '/v1/auth/me');
  const n = splitName(user.name);
  pf('title').value = n.title; pf('name').value = n.name; pf('email').value = user.email; pf('institution').value = user.institution;
  pf('email').readOnly = true; pf('email').title = 'Your sign-in email cannot be changed here.';
} catch { $('[data-profile-error]').textContent = 'Could not load your details. Check your connection.'; }

profile.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('[data-profile-error]');
  const name = pf('name').value.trim();
  err.textContent = '';
  if (!name) return void (err.textContent = 'Enter your name.');
  try {
    const { user } = await api<{ user: { name: string } }>('PATCH', '/v1/auth/profile', { name: [pf('title').value, name].filter(Boolean).join(' '), institution: pf('institution').value.trim() });
    document.querySelectorAll('[data-me-name]').forEach((el) => (el.textContent = user.name));
    flash($('[data-profile-note]'), 'Saved ✓');
  } catch (x) { err.textContent = x instanceof ApiError ? x.message : 'Could not save.'; }
});

/* ---------- New exam defaults (saved on the server) ---------- */

const standard: Record<string, string> = { session: '2026/2027', department: '', passMark: '40', minutes: '60', late: '10', radius: '150', extraPercent: '25' };
const defaults = $<HTMLFormElement>('[data-defaults]');
const df = (n: string) => defaults.elements.namedItem(n) as HTMLInputElement;
const fillDefaults = (v: Record<string, string>) => { for (const k of Object.keys(standard)) df(k).value = v[k] ?? standard[k]; };
fillDefaults(standard);
try { fillDefaults({ ...standard, ...(await api<{ defaults: Record<string, string> }>('GET', '/v1/defaults')).defaults }); } catch { /* the standard values stay */ }

const limits: Record<string, [number, number, string]> = {
  passMark: [0, 100, 'Pass mark must be between 0 and 100.'],
  minutes: [1, 480, 'Duration must be between 1 and 480 minutes.'],
  late: [0, 60, 'Late entry must be between 0 and 60 minutes.'],
  radius: [20, 2000, 'Allowed distance must be between 20 and 2000 metres.'],
  extraPercent: [0, 100, 'Extra time must be between 0 and 100 percent.'],
};

defaults.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('[data-defaults-error]');
  err.textContent = '';
  for (const [k, [lo, hi, msg]] of Object.entries(limits)) {
    const n = Number(df(k).value);
    if (df(k).value.trim() === '' || !Number.isFinite(n) || n < lo || n > hi) return void (err.textContent = msg);
  }
  const out: Record<string, string> = {};
  for (const k of Object.keys(standard)) out[k] = df(k).value.trim();
  try { await api('PUT', '/v1/defaults', out); flash($('[data-defaults-note]'), 'Saved ✓ New exams will start with these.'); }
  catch (x) { err.textContent = x instanceof ApiError ? x.message : 'Could not save.'; }
});
$('[data-defaults-reset]').addEventListener('click', async () => {
  fillDefaults(standard);
  try { await api('DELETE', '/v1/defaults'); } catch { /* shown values are still the standard ones */ }
  $('[data-defaults-error]').textContent = '';
  flash($('[data-defaults-note]'), 'Back to the standard values.');
});

/* ---------- This device ---------- */

$('[data-clear-copy]').addEventListener('click', () => {
  for (const key of mine()) localStorage.removeItem(key);
  sessionStorage.clear();
  $('[data-data-note]').textContent = 'Cleared. Your exams and results are safe on the server and will load again.';
});
