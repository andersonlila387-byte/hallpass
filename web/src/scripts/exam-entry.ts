import './offline';
// The exam front page, a short wizard: welcome, device, controls, sign in. Then on to the exam room.
import { locate, normId } from './store';
import { when } from './share';
import { ApiError } from './api';
import { lookupExam, signIn, deviceId, tokenKey, codeKey, type PublicExam } from './entry-api';
import { departments } from '../data/departments';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const all = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

const panels = all('[data-step]');
const start = $<HTMLButtonElement>('[data-start]');
const code = $<HTMLInputElement>('[data-code]');
const ack = $<HTMLInputElement>('[data-ack]');
const form = $<HTMLFormElement>('form[data-step="3"]');

/** One thing the student must be able to say yes to. */
interface Check { label: string; hint: string; ok: boolean; button?: { text: string; run: () => void } }
let exam: any = null;
let step = 0;
let blocked = '';
let device: Check[] = [];
let controls: Check[] = [];
let timer = 0;

/* ---------- Moving between steps ---------- */

function go(n: number) {
  step = n;
  panels.forEach((p) => (p.hidden = Number(p.dataset.step) !== n));
  $('[data-stepper]').hidden = n === 0;
  all('[data-stepper] li').forEach((li) => {
    const i = Number(li.dataset.s);
    const done = i < n, now = i === n;
    const dot = li.querySelector<HTMLElement>('[data-dot]')!;
    dot.textContent = done ? '✓' : String(i);
    dot.className = `flex size-8 shrink-0 items-center justify-center rounded-full border-2 font-semibold ${done ? 'border-royal bg-royal text-white' : now ? 'border-royal bg-white text-royal' : 'border-line bg-white text-muted'}`;
    li.querySelector<HTMLElement>('[data-name]')!.className = `ml-2 max-sm:hidden ${now ? 'font-semibold' : 'text-muted'}`;
    const line = li.querySelector<HTMLElement>('[data-line]');
    if (line) line.className = `mx-3 h-0.5 flex-1 rounded ${done ? 'bg-royal' : 'bg-line'}`;
  });
  window.scrollTo(0, 0);
  panels[n].querySelector<HTMLElement>('input:not([type=radio]):not([type=checkbox]), h1')?.focus?.();
}

all('[data-back]').forEach((b) => b.addEventListener('click', () => go(step - 1)));
all('[data-next]').forEach((b) => b.addEventListener('click', () => go(step + 1)));

/* ---------- Welcome ---------- */

function openState(e: any): { text: string; tone: 'ok' | 'wait' | 'stop' } {
  switch (e.state) {
    case 'not_published': return { text: 'This exam has not been published yet. Ask your lecturer.', tone: 'stop' };
    case 'ended': return { text: 'This exam has ended.', tone: 'stop' };
    case 'cancelled': return { text: 'This exam was cancelled by your lecturer. Wait for instructions.', tone: 'stop' };
    case 'open': case 'paused': return { text: 'The exam is open now.', tone: 'ok' };
    case 'countdown': return { text: 'Your lecturer has started the countdown. Get started now.', tone: 'ok' };
    default: return { text: 'Your lecturer has not started yet. You can set up now and wait in the waiting room.', tone: 'wait' };
  }
}

function showState() {
  const s = openState(exam);
  blocked = s.tone === 'stop' ? s.text : '';
  const banner = $('[data-status]');
  banner.textContent = s.text;
  banner.className = `mt-3 rounded-xl p-3 text-sm ${s.tone === 'ok' ? 'bg-[#dff5e8]' : s.tone === 'wait' ? 'bg-sun/40' : 'bg-[#fdecee] text-[#d63d4d]'}`;
  start.disabled = !!blocked;
}

/** What the server tells anyone with the code, shaped like the exam the rest of this page already understands. */
function fromServer(p: PublicExam) {
  return {
    id: p.id, serverCode: p.code, state: p.state, title: p.title, code: p.courseCode, date: p.date, time: p.time, minutes: p.minutes,
    mode: p.mode, venue: p.venue, items: Array.from({ length: p.questions }), hasElectives: p.hasElectives, departments: p.departments,
    instructions: p.instructions, strikes: p.strikes, electiveCount: p.electiveCount, verifyLocation: p.verifyLocation, hallPin: p.hallPin,
    accessCode: p.accessCodeRequired ? 'required' : '',
  };
}

async function poll() {
  if (document.hidden) return;
  try {
    exam.state = (await lookupExam(exam.serverCode)).state;
    showState();
  } catch { /* offline: keep what we last knew */ }
}

function facts(e: any): [string, string][] {
  const venue = e.mode !== 'remote';
  return [
    ['Course', `${e.code ?? ''}`.trim() || '—'],
    ['When', when(e) || 'Date not set yet'],
    ['Time allowed', `${e.minutes || 0} minutes`],
    ['Questions', String(e.items?.length ?? 0)],
    ['Where', venue ? e.venue || 'At the exam hall' : 'From anywhere'],
  ];
}

function show(e: any) {
  exam = e;
  history.replaceState(null, '', `/exam/${e.serverCode}`);
  $('[data-welcome]').textContent = `Welcome to ${e.title || 'your exam'}`;
  $('[data-welcome-note]').textContent = 'Set up your device and sign in. It takes about a minute.';
  $('[data-code-box]').hidden = true;
  $('[data-exam-box]').hidden = false;
  $('[data-facts]').replaceChildren(...facts(e).map(([k, v]) => {
    const row = make('div', 'flex justify-between gap-4 px-3 py-2.5');
    row.append(make('dt', 'text-muted', k), make('dd', 'text-right font-semibold', v));
    return row;
  }));
  start.textContent = 'Get started';
  showState();
  clearInterval(timer);
  timer = window.setInterval(poll, 10_000);
  build(e);
}

async function lookup(raw: string) {
  const err = $('[data-code-error]');
  err.textContent = '';
  if (!raw.trim()) return void (err.textContent = 'Enter the exam code.');
  start.disabled = true;
  try {
    show(fromServer(await lookupExam(raw)));
  } catch (e) {
    err.textContent = e instanceof ApiError && (e.status === 404 || e.status === 400) ? 'We could not find that exam code. Check it and try again.' : (e as Error).message;
  } finally {
    if (!exam) start.disabled = false;
  }
}

start.addEventListener('click', () => (exam ? !blocked && go(1) : lookup(code.value)));
code.addEventListener('input', () => { code.value = code.value.toUpperCase(); $('[data-code-error]').textContent = ''; });
code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookup(code.value); } });

/* ---------- Steps 1 and 2: device and controls ---------- */

function storageWorks() {
  try { localStorage.setItem('hallpass.test', '1'); localStorage.removeItem('hallpass.test'); return true; } catch { return false; }
}

function list(target: string, checks: Check[]) {
  $(target).replaceChildren(...checks.map((c) => {
    const li = make('li', `flex items-center gap-3 rounded-xl border p-3.5 ${c.ok ? 'border-[#bfe8d0] bg-[#dff5e8]/50' : 'border-line'}`);
    li.append(make('span', `flex size-6 shrink-0 items-center justify-center rounded-full text-xs ${c.ok ? 'bg-[#14804a] text-white' : 'bg-line text-muted'}`, c.ok ? '✓' : '•'));
    const body = make('div', 'min-w-0 flex-1 text-sm');
    body.append(make('p', 'font-semibold', c.label), make('p', 'text-xs text-muted', c.hint));
    li.append(body);
    if (!c.ok && c.button) {
      const b = Object.assign(make('button', 'shrink-0 cursor-pointer whitespace-nowrap rounded-lg bg-royal px-3 py-2 text-sm text-white', c.button.text), { type: 'button' });
      b.addEventListener('click', c.button.run);
      li.append(b);
    }
    return li;
  }));
}

function refresh() {
  list('[data-device]', device);
  list('[data-controls]', controls);
  $<HTMLButtonElement>('[data-step="1"] [data-next]').disabled = !device.every((c) => c.ok);
  $<HTMLButtonElement>('[data-step="2"] [data-next]').disabled = !(controls.every((c) => c.ok) && ack.checked);
}

function confirmed(label: string, hint: string): Check {
  const c: Check = { label, hint, ok: false };
  c.button = { text: 'Yes', run: () => { c.ok = true; c.button = undefined; refresh(); } };
  return c;
}

function rules(e: any): string[] {
  const electives = e.hasElectives;
  const strikes = Number(e.strikes) || 0;
  return [
    e.instructions,
    electives && `Answer every compulsory question and ${Number(e.electiveCount) || 1} elective.`,
    strikes ? `If you leave the exam screen ${strikes} times, your exam is submitted.` : 'Leaving the exam screen is recorded and your lecturer can see it.',
    'Your answers are saved on this device as you write. If your network drops, keep answering.',
    'Do not share your screen or your answers with anyone.',
  ].filter(Boolean) as string[];
}

function build(e: any) {
  const venue = e.mode !== 'remote';
  const net: Check = { label: 'Internet connection', hint: '', ok: false };
  const browser: Check = { label: 'Browser', hint: '', ok: storageWorks() };
  const refreshNet = () => { net.ok = navigator.onLine; net.hint = net.ok ? 'You are online.' : 'You are offline. Connect to the internet to continue.'; };
  refreshNet();
  browser.hint = browser.ok ? 'This browser can save your answers.' : 'This browser cannot save your answers. Turn off private browsing, or use Chrome, Safari, Edge or Firefox.';
  device = [net, browser, confirmed('Battery', 'My phone or laptop is charged, or plugged in.')];
  addEventListener('online', () => { refreshNet(); refresh(); });
  addEventListener('offline', () => { refreshNet(); refresh(); });

  controls = [];
  if (venue && e.verifyLocation !== false) {
    const loc: Check = { label: 'Location', hint: 'Your lecturer checks that you are at the exam venue.', ok: false };
    const ask = () => {
      loc.hint = 'Checking your location…';
      refresh();
      locate().then(() => { loc.ok = true; loc.hint = 'Location is on.'; loc.button = undefined; refresh(); })
        .catch((err) => {
          loc.hint = err?.code === 1 || err?.message === 'unsupported'
            ? 'Location is blocked. Turn it on for this site in your browser settings, then try again.'
            : 'Could not find your location. Move near a window or turn on GPS, then try again.';
          refresh();
        });
    };
    loc.button = { text: 'Allow', run: ask };
    controls.push(loc);
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') ask(); }).catch(() => {});
  }
  controls.push(confirmed('Identity', venue ? 'I have my ID card and my matric or registration number.' : 'I have my matric or registration number.'));

  $('[data-rules]').replaceChildren(...rules(e).map((t) => make('li', 'whitespace-pre-wrap', t)));
  ack.checked = false;
  refresh();

  // Step 3 form
  const allowed: string[] = e.departments?.length ? e.departments : departments;
  (form.elements.namedItem('department') as HTMLSelectElement).replaceChildren(new Option('Choose your department', ''), ...allowed.map((d) => new Option(d, d)));
  $('[data-access]').hidden = !e.accessCode;
}

ack.addEventListener('change', refresh);

/* ---------- Step 3: sign in ---------- */

form.addEventListener('change', () => {
  $('[data-id-label]').textContent = (form.elements.namedItem('kind') as RadioNodeList).value === 'reg' ? 'Registration number' : 'Matric number';
});
form.querySelector('[data-back]')!.addEventListener('click', () => go(2));

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const data = new FormData(form);
  const person = {
    name: String(data.get('student')).trim().replace(/\s+/g, ' '),
    id: normId(String(data.get('idNo'))),
    kind: data.get('kind') === 'reg' ? 'reg' : 'matric',
    department: String(data.get('department')),
    level: String(data.get('level')),
    carryover: data.get('carryover') === 'on',
  };
  const error = !person.name ? 'Enter your full name.'
    : !person.id ? `Enter your ${person.kind === 'reg' ? 'registration' : 'matric'} number.`
    : !person.department ? 'Choose your department.'
    : !person.level ? 'Choose your level.'
    : exam.accessCode && !String(data.get('code')).trim() ? 'Enter the access code.'
    : blocked;
  $('[data-join-error]').textContent = error;
  if (error) return;
  const button = form.querySelector<HTMLButtonElement>('button[type=submit], button:not([type])');
  if (button) button.disabled = true;
  try {
    const r = await signIn(exam.serverCode, { ...person, accessCode: String(data.get('code') ?? '').trim(), deviceId: deviceId() });
    sessionStorage.setItem(tokenKey(r.id), r.token);
    sessionStorage.setItem(codeKey(r.id), exam.serverCode);
    sessionStorage.setItem(`hallpass.me.${r.id}`, JSON.stringify(person));
    sessionStorage.setItem(`hallpass.ack.${r.id}`, String(Date.now()));
    location.href = `/take?id=${encodeURIComponent(r.id)}`;
  } catch (e) {
    $('[data-join-error]').textContent = e instanceof ApiError && e.retryAfter ? `${e.message} Try again in ${e.retryAfter} seconds.` : (e as Error).message;
    if (button) button.disabled = false;
  }
});

/* ---------- Apps with their own browser ---------- */

// WhatsApp, Instagram, Facebook and similar open links in a small browser that breaks location and full screen.
if (/FBAN|FBAV|FB_IAB|Instagram|WhatsApp|musical_ly|TikTok|Snapchat|Line\/|MicroMessenger|; wv\)/i.test(navigator.userAgent)) {
  $('[data-inapp]').hidden = false;
  $('[data-inapp-copy]').addEventListener('click', async (ev) => {
    const b = ev.currentTarget as HTMLElement;
    try { await navigator.clipboard.writeText(location.href); b.textContent = 'Link copied. Paste it in Chrome or Safari.'; } catch { b.textContent = 'Copy the link from the address bar.'; }
  });
}

/* ---------- Start ---------- */

// A link carries the code, so the student lands on the welcome page for that exam.
// Every exam has its own address: /exam/ABC123. The older /exam?code=ABC123 still works.
const given = location.pathname.match(/^\/exam\/([A-Za-z0-9]+)\/?$/)?.[1] ?? new URLSearchParams(location.search).get('code') ?? '';
if (given) {
  code.value = given.toUpperCase();
  lookup(given);
}
go(0);
