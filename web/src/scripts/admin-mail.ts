// Admin: the Email page. Saves the SMTP settings on the server (the password is stored encrypted and never comes back) and sends a test.
import { ready } from './admin-live';
import { api, ApiError } from './api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const form = $<HTMLFormElement>('[data-form]');
const test = $<HTMLFormElement>('[data-test]');
const msg = $('[data-msg]');
const testMsg = $('[data-test-msg]');
const field = (n: string) => form.elements.namedItem(n) as HTMLInputElement;

interface State { source: 'database' | 'environment' | 'none'; smtp: { host: string; port: number; security: string; user: string; from: string; hasPassword: boolean } | null; canSavePassword: boolean; waiting: number; failed: number }
let state: State | null = null;

const say = (el: HTMLElement, text: string, ok = false) => { el.textContent = text; el.className = `text-sm ${text ? (ok ? 'text-[#14804a]' : 'text-[#d63d4d]') : ''}`; };
const why = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not reach the server.');

function draw(s: State) {
  state = s;
  const label = { database: 'Using the settings saved here', environment: 'Using the server’s own setting', none: 'Not set up: emails are only printed in the server log' }[s.source];
  const tag = $('[data-source]');
  tag.textContent = label;
  tag.className = `rounded-full px-2.5 py-0.5 text-xs ${s.source === 'none' ? 'bg-[#fff1c2] text-[#8a6200]' : 'bg-[#dff5e8] text-[#14804a]'}`;
  if (s.smtp) {
    field('host').value = s.smtp.host; field('port').value = String(s.smtp.port); field('security').value = s.smtp.security;
    field('user').value = s.smtp.user; field('from').value = s.smtp.from;
    field('pass').placeholder = s.smtp.hasPassword ? 'Saved. Type to replace it.' : 'Password or API key';
  }
  $('[data-remove]').hidden = !s.smtp;
  $('[data-hint]').textContent = !s.canSavePassword
    ? 'This server cannot store a mail password yet: whoever runs it must set AI_MASTER_KEY first (see the server README).'
    : s.source === 'environment' && !s.smtp ? 'The server already has its own mail setting. Saving here replaces it.' : '';
  $('[data-waiting]').textContent = String(s.waiting);
  $('[data-failed]').textContent = String(s.failed);
}

/** What is typed in the form, as the server expects it. A blank password is left out so the saved one is kept. */
function typed() {
  const pass = field('pass').value;
  return { host: field('host').value.trim(), port: Number(field('port').value) || 0, security: field('security').value, user: field('user').value.trim(), from: field('from').value.trim(), ...(pass ? { pass } : {}) };
}

{
  // Picking a security type suggests its usual port when the port is empty or still the other usual one.
  field('security').addEventListener('change', () => {
    const usual: Record<string, string> = { ssl: '465', starttls: '587' };
    const p = field('port').value;
    if (usual[field('security').value] && (!p || p === '465' || p === '587' || p === '25')) field('port').value = usual[field('security').value];
  });
}

async function load() {
  try { draw(await api<State>('GET', '/v1/admin/mail')); } catch (e) { say(msg, why(e)); }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  say(msg, 'Saving…', true);
  try {
    draw(await api<State>('PUT', '/v1/admin/mail', typed()));
    field('pass').value = '';
    say(msg, 'Saved. HallPass will use these settings for the next email.', true);
  } catch (err) {
    const f = err instanceof ApiError ? Object.values(err.fields)[0] : '';
    say(msg, f || why(err));
  }
});

$('[data-remove]').addEventListener('click', async () => {
  if (!confirm('Remove the saved mail settings? HallPass will go back to the server’s own setting, or print emails in the server log.')) return;
  try { draw(await api<State>('DELETE', '/v1/admin/mail')); form.reset(); say(msg, 'Removed.', true); } catch (err) { say(msg, why(err)); }
});

test.addEventListener('submit', async (e) => {
  e.preventDefault();
  const to = (test.elements.namedItem('to') as HTMLInputElement).value.trim();
  if (!to) return say(testMsg, 'Type the address to send the test to.');
  say(testMsg, 'Sending…', true);
  const filled = field('host').value.trim();
  try {
    await api('POST', '/v1/admin/mail/test', { to, ...(filled ? { settings: typed() } : {}) });
    say(testMsg, filled || state?.source !== 'none' ? `Sent to ${to}. Check the inbox (and the spam folder).` : 'Nothing is set up, so the message was only printed in the server log.', filled || state?.source !== 'none');
    load();
  } catch (err) {
    const f = err instanceof ApiError ? Object.values(err.fields)[0] : '';
    say(testMsg, f || why(err));
  }
});

ready.then((u) => { if (u) load(); });
