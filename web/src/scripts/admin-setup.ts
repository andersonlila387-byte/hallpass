import { api, ApiError, passwordProblem } from './api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const val = (name: string) => document.querySelector(`[name=${name}]`) as HTMLInputElement;
const say = (id: string, text: string) => { const e = document.querySelector(`[data-err=${id}]`); if (e) e.textContent = text; };

// Only a server that has not been set up yet shows this page.
api<{ needsSetup: boolean }>('GET', '/v1/setup/status')
  .then((r) => { if (!r.needsSetup) location.replace('/admin/login'); })
  .catch((e) => say('server', e instanceof ApiError ? e.message : 'Cannot reach the server.'));

let step = 0;
const steps = [...document.querySelectorAll<HTMLElement>('[data-step]')];
const dots = [...document.querySelectorAll<HTMLElement>('[data-dot]')];
const go = (n: number) => {
  step = n;
  steps.forEach((s, i) => (s.hidden = i !== n));
  dots.forEach((d, i) => { d.dataset.state = i < n ? 'done' : i === n ? 'now' : 'next'; d.setAttribute('aria-current', i === n ? 'step' : 'false'); });
  $('[data-title]').textContent = ['Create the admin account', 'Set the platform rules'][n];
  steps[n].querySelector<HTMLElement>('input')?.focus();
};

$('[data-next]').addEventListener('click', () => {
  const name = val('name').value.trim(), email = val('email').value.trim(), pw = val('password').value, again = val('again').value;
  say('code', val('code').value.trim() ? '' : 'Enter the set-up code from the server.');
  say('name', name ? '' : 'Enter your name.');
  say('email', /^\S+@\S+\.\S+$/.test(email) ? '' : 'Enter a valid email.');
  say('password', passwordProblem(pw, email));
  say('again', pw === again ? '' : 'The two passwords are not the same.');
  if ([...steps[0].querySelectorAll('[data-err]')].some((e) => e.textContent)) return;
  go(1);
});
$('[data-back]').addEventListener('click', () => go(0));

val('password').addEventListener('input', () => {
  const p = val('password').value;
  const score = [p.length >= 10, /[a-z]/.test(p) && /[A-Z]/.test(p), /\d/.test(p), /[^a-z0-9]/i.test(p), p.length >= 14].filter(Boolean).length;
  const bar = $('[data-meter]');
  bar.style.width = `${score * 20}%`;
  bar.className = `h-full rounded-full ${score <= 2 ? 'bg-[#d63d4d]' : score <= 3 ? 'bg-sun' : 'bg-[#14804a]'}`;
  $('[data-meter-text]').textContent = p ? ['', 'Weak', 'Weak', 'Fair', 'Good', 'Strong'][score] : '';
});
document.querySelectorAll<HTMLInputElement>('[data-show]').forEach((c) => c.addEventListener('change', () => { val('password').type = val('again').type = c.checked ? 'text' : 'password'; }));

$<HTMLFormElement>('[data-setup]').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (step === 0) { $('[data-next]').click(); return; }
  const btn = $<HTMLButtonElement>('[data-finish]');
  btn.disabled = true; btn.textContent = 'Setting up…'; say('server', '');
  try {
    await api('POST', '/v1/setup', {
      code: val('code').value.trim(), name: val('name').value.trim(), email: val('email').value.trim(), password: val('password').value,
      platformName: val('platform').value.trim() || 'HallPass', supportEmail: val('support').value.trim(), openSignup: val('openSignup').checked, verifyEmail: val('verifyEmail').checked,
    });
    location.replace('/admin');
  } catch (x) {
    const er = x instanceof ApiError ? x : null;
    if (er?.code === 'already_set_up') { location.replace('/admin/login'); return; }
    if (er?.code === 'bad_setup_code') { go(0); say('code', er.message); }
    else if (er && Object.keys(er.fields).length) { go(0); for (const [k, m] of Object.entries(er.fields)) say(k, m); }
    else say('server', er?.message ?? 'Something went wrong.');
    btn.disabled = false; btn.textContent = 'Finish set-up';
  }
});
go(0);
