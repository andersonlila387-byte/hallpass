// Live monitor, one exam: who is fine, who has a problem, and the controls to help them.
import './dash-live';
import { findExam, get, set, sessionKey, clock, normId, type Session } from './store';
import { rowsFor, allowRetake, phaseOf, when, ago, type Row, type Phase } from './live';
import { api } from './api';
import { isUuid } from './exams-api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', textContent = '') => Object.assign(document.createElement(tag), { className, textContent });
const clip = (el: HTMLElement, width = 'max-w-[10rem]') => {
  el.className += ` block truncate ${width}`;
  el.title = el.textContent ?? '';
  return el;
};
const PAGE = 50;

const id = new URLSearchParams(location.search).get('id') ?? '';
const exam = id ? findExam(id) : undefined;
const server = isUuid(id);

/* Exams that run on the server are read from it every few seconds. Sample exams still use this device's storage. */
let remote: { s: Session | null; rows: Row[] } = { s: null, rows: [] };
let loaded = false;
const session = () => (server ? remote.s : get<Session | null>(sessionKey(id), null));
const rows = () => (server ? remote.rows : rowsFor(id));
const ms = (t: string | number | null) => (t === null ? 0 : typeof t === 'number' ? t : Date.parse(t));

async function pull() {
  try {
    const [live, sess] = await Promise.all([api<any>('GET', `/v1/exams/${id}/live`), api<any>('GET', `/v1/exams/${id}/session`)]);
    const off = live.serverTime - Date.now(); // server clock minus this device's clock
    const x = live.session;
    remote = {
      s: x.state === 'waiting' ? null : { opensAt: ms(x.opensAt) - off, endsAt: ms(x.endsAt) - off, pin: sess.session?.pin ?? '', ended: x.state === 'ended', cancelled: x.state === 'cancelled' } as Session,
      rows: live.rows.map((r: any): Row => ({
        key: r.id, name: r.name, number: `${r.matric ? 'Matric' : 'Reg.'} ${r.matric || r.reg || r.studentId}`, dept: r.department, level: r.level, carryover: r.carryover,
        status: r.status, answered: r.answered, total: r.total, warns: r.warns, seen: r.seen - off,
        network: r.network, screen: r.screen, other: r.other, problem: r.problem, retook: r.retook,
      })),
    };
    loaded = true;
  } catch { /* offline: keep showing the last numbers */ }
}

let view = '';
let sort = { by: 'problem', dir: -1 };
let shown = PAGE;
const selected = new Set<string>();
const search = $<HTMLInputElement>('[data-search]');

const order = { Writing: 0, Waiting: 1, Submitted: 2 } as const;
const sorters: Record<string, (r: Row) => string | number> = {
  name: (r) => r.name.toLowerCase(),
  number: (r) => r.number,
  status: (r) => order[r.status],
  progress: (r) => (r.total ? r.answered / r.total : 0),
  problem: (r) => (r.network ? 3 : 0) + (r.screen ? 2 : 0) + (r.other ? 1 : 0),
  seen: (r) => r.seen,
};

const tabs: [string, string, (r: Row) => boolean][] = [
  ['', 'All', () => true],
  ['attention', 'Needs attention', (r) => r.problem],
  ['network', 'Network problem', (r) => r.network],
  ['screen', 'Left the screen', (r) => r.screen],
  ['Writing', 'Writing', (r) => r.status === 'Writing'],
  ['Waiting', 'Waiting', (r) => r.status === 'Waiting'],
  ['Submitted', 'Submitted', (r) => r.status === 'Submitted'],
];

const dotTone: Record<Phase, string> = { Running: 'animate-pulse bg-[#14804a]', Countdown: 'bg-sun', Ended: 'bg-line', Cancelled: 'bg-[#d63d4d]', 'Not started': 'bg-line' };
const tone = { Waiting: 'bg-mist', Writing: 'bg-sky/40', Submitted: 'bg-[#dff5e8] text-[#14804a]' } as const;

function cell(label: string, ...content: HTMLElement[]) {
  const td = make('td', 'px-3 py-3 align-top max-md:flex max-md:items-start max-md:justify-between max-md:gap-4 max-md:px-0 max-md:py-1.5');
  const box = make('div', 'max-md:text-right');
  box.append(...content);
  td.append(make('span', 'shrink-0 pt-0.5 text-xs text-muted md:hidden', label), box);
  return td;
}

function render() {
  const s = session();
  const now = Date.now();
  const phase = phaseOf(s, now);
  const all = rows();
  const term = search.value.trim().toLowerCase();
  const termId = normId(search.value);
  const base = all.filter((r) => !term || r.name.toLowerCase().includes(term) || (termId && r.number.toUpperCase().includes(termId)));
  const test = tabs.find((t) => t[0] === view)![2];
  const list = base.filter(test);
  const f = sorters[sort.by];
  list.sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : 0) * sort.dir || a.name.localeCompare(b.name));

  $('[data-phase]').textContent = phase === 'Running' ? 'Running now' : phase === 'Countdown' ? 'Countdown to start' : phase === 'Cancelled' ? 'Cancelled' : phase;
  $('[data-dot]').className = `size-2.5 rounded-full ${dotTone[phase]}`;
  if (s) {
    $('[data-started]').textContent = when(s.opensAt);
    $('[data-ends]').textContent = when(s.endsAt);
    $('[data-left]').textContent = phase === 'Running' ? clock(s.endsAt - now) : phase === 'Countdown' ? `Starts in ${clock(s.opensAt - now)}` : '—';
    $('[data-pin]').textContent = s.pin;
  }
  const live = phase === 'Running' || phase === 'Countdown';
  $<HTMLButtonElement>('[data-end]').hidden = !live;
  $<HTMLButtonElement>('[data-cancel]').hidden = phase === 'Cancelled';
  $('[data-time-note]').textContent = phase === 'Ended' ? 'The exam has ended. Adding time opens it again.' : phase === 'Cancelled' ? 'This exam was cancelled.' : 'Adds minutes for everyone.';
  document.querySelectorAll<HTMLButtonElement>('[data-time]').forEach((b) => (b.disabled = phase === 'Cancelled'));

  $('[data-stat="joined"]').textContent = String(all.length);
  $('[data-stat="writing"]').textContent = String(all.filter((r) => r.status === 'Writing').length);
  $('[data-stat="submitted"]').textContent = String(all.filter((r) => r.status === 'Submitted').length);
  $('[data-stat="problems"]').textContent = String(all.filter((r) => r.problem).length);

  $('[data-views]').replaceChildren(...tabs.flatMap(([v, name, fn], i) => {
    const n = base.filter(fn).length;
    const hot = (v === 'network' || v === 'attention') && n > 0;
    const b = make('button', `cursor-pointer rounded-lg px-2 py-1 ${view === v ? 'bg-mist font-semibold' : hot ? 'text-[#d63d4d]' : 'text-royal'}`, `${name} (${n})`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(view === v));
    b.addEventListener('click', () => { view = v; shown = PAGE; render(); });
    const li = make('li');
    li.append(b);
    return i < tabs.length - 1 ? [li, make('li', 'py-1 text-line', '|')] : [li];
  }));

  document.querySelectorAll<HTMLElement>('[data-th]').forEach((th) => {
    const on = th.dataset.th === sort.by;
    th.setAttribute('aria-sort', on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
    th.querySelector('[data-arrow]')!.textContent = on ? (sort.dir === 1 ? '▲' : '▼') : '';
  });

  $('[data-rows]').replaceChildren(...list.slice(0, shown).map((r) => {
    const tr = make('tr', 'border-b border-line last:border-0 hover:bg-mist/60 max-md:relative max-md:mb-2 max-md:block max-md:rounded-xl max-md:border max-md:p-3');
    const check = Object.assign(make('input', 'size-4 accent-royal'), { type: 'checkbox', checked: selected.has(r.key) });
    check.setAttribute('aria-label', `Select ${r.name}`);
    check.addEventListener('change', () => { check.checked ? selected.add(r.key) : selected.delete(r.key); bar(); });
    const pick = make('td', 'px-3 py-3 align-top max-md:absolute max-md:right-3 max-md:top-3 max-md:p-0');
    pick.append(check);

    const who = make('div');
    who.append(clip(make('p', 'font-semibold', r.name), 'max-w-[12rem]'));
    const sub = make('div', 'mt-1 flex flex-wrap gap-1 max-md:justify-end');
    if (r.carryover) sub.append(make('span', 'rounded-full bg-sky/30 px-2 py-0.5 text-xs', 'Carryover'));
    if (r.retook) sub.append(make('span', 'rounded-full bg-sun/60 px-2 py-0.5 text-xs', 'Retake allowed'));
    if (sub.children.length) who.append(sub);

    const progress = make('div', 'min-w-28');
    const bar2 = make('div', 'h-1.5 overflow-hidden rounded-full bg-line');
    bar2.append(Object.assign(make('div', 'h-full rounded-full bg-royal'), { style: `width:${r.total ? Math.round((r.answered / r.total) * 100) : 0}%` }));
    progress.append(make('p', 'text-xs tabular-nums', `${r.answered} of ${r.total} answered`), bar2);

    const problems = make('div', 'flex flex-wrap gap-1 max-md:justify-end');
    const silent = r.network && !r.warns.some((w) => w.startsWith('network dropped'));
    if (silent) problems.append(make('span', 'rounded-full bg-sun px-2 py-0.5 text-xs', 'Network problem'));
    for (const w of r.warns) {
      const net = w.startsWith('network dropped');
      problems.append(Object.assign(make('span', net ? 'rounded-full bg-sun px-2 py-0.5 text-xs' : 'rounded-full border border-[#d63d4d] px-2 py-0.5 text-xs text-[#d63d4d]', net ? `Network problem · ${w.replace('network dropped ', 'dropped ')}` : w), { title: w }));
    }
    if (!problems.children.length) problems.append(make('span', 'text-muted', '—'));

    const seen = make('span', 'text-muted', r.status === 'Submitted' ? `Submitted ${ago(r.seen)}` : r.status === 'Waiting' ? `Joined ${ago(r.seen)}` : ago(r.seen));
    const retake = make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-white', 'Allow retake');
    retake.type = 'button';
    retake.disabled = r.status === 'Waiting';
    retake.className += ' whitespace-nowrap disabled:cursor-default disabled:opacity-40';
    retake.setAttribute('aria-label', `Allow ${r.name} to retake`);
    retake.addEventListener('click', () => retakeFor([r]));
    const action = make('td', 'px-3 py-3 align-top max-md:mt-2 max-md:px-0 max-md:pb-0 md:text-right');
    action.append(retake);

    tr.append(pick, cell('Student', who), cell('Number', clip(make('p', '', r.number))), cell('Status', make('span', `inline-block rounded-full px-2.5 py-0.5 text-xs ${tone[r.status]}`, r.status)), cell('Progress', progress), cell('Problem', problems), cell('Last seen', seen), action);
    tr.querySelector('td:nth-child(2)')!.className += ' max-md:pr-8';
    return tr;
  }));

  const none = $('[data-none]');
  none.hidden = list.length > 0;
  none.textContent = all.length ? 'No students in this list.' : 'Nobody has joined yet. Students appear here the moment they enter their details.';
  $('[data-count]').textContent = `${list.length} ${list.length === 1 ? 'student' : 'students'}`;
  const more = $('[data-more]');
  more.hidden = list.length <= shown;
  more.textContent = `Show more (${list.length - shown} left)`;
  $<HTMLInputElement>('[data-all]').checked = list.length > 0 && list.slice(0, shown).every((r) => selected.has(r.key));
  bar();
}

function bar() {
  $('[data-selected]').textContent = selected.size ? `${selected.size} selected` : 'Tick the students who should write again, then press Allow retake.';
  $('[data-retake-selected]').hidden = !selected.size;
}

async function serverRetake(list: Row[], names: string) {
  const note = $('[data-retake-note]');
  note.hidden = false;
  const failed: string[] = [];
  for (const r of list) {
    try { await api('POST', `/v1/exams/${id}/attempts/${r.key}/reopen`); selected.delete(r.key); } catch (e) { failed.push(`${r.name}: ${(e as Error).message}`); }
  }
  const phase = phaseOf(session());
  note.textContent = failed.length ? failed.join(' ') : phase === 'Running' ? `${names} can now start again on their own screen. The first attempt is kept for you.` : `${names} can start again, but the exam is not open. Add time first.`;
  await pull();
  render();
}

function retakeFor(rows: Row[]) {
  const names = rows.length === 1 ? rows[0].name : `${rows.length} students`;
  if (!confirm(`Allow ${names} to retake?\n\nTheir current attempt is cleared and they start again. Their old answers are kept for you.`)) return;
  if (server) return void serverRetake(rows, names);
  allowRetake(id, rows.map((r) => r.key));
  rows.forEach((r) => selected.delete(r.key));
  const phase = phaseOf(session());
  const note = $('[data-retake-note]');
  note.hidden = false;
  note.textContent = phase === 'Running'
    ? `${names} can now start again on their own screen.`
    : `${names} can start again, but the exam is not open. Open Exam controls and add time first.`;
  render();
}

async function control(what: string, body: object = {}) {
  try { await api('POST', `/v1/exams/${id}/session/${what}`, body); } catch (e) { alert((e as Error).message); }
  await pull();
  render();
}

function change(patch: (s: Session) => Session) {
  const s = session();
  if (!s) return;
  set(sessionKey(id), patch(s));
  render();
}

if (server) await pull();
if (!exam || !session()) {
  $('[data-missing]').hidden = false;
} else {
  $('[data-main]').hidden = false;
  $('[data-title]').textContent = `${exam.code} · ${exam.title}`;
  document.title = `${exam.code} live — HallPass`;

  search.addEventListener('input', () => { shown = PAGE; render(); });
  $('[data-more]').addEventListener('click', () => { shown += PAGE; render(); });
  document.querySelectorAll<HTMLElement>('[data-sort]').forEach((b) => b.addEventListener('click', () => {
    const by = b.dataset.sort!;
    sort = { by, dir: sort.by === by ? -sort.dir : 1 };
    render();
  }));
  $<HTMLInputElement>('[data-all]').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    const visible = rows().filter(tabs.find((t) => t[0] === view)![2]).slice(0, shown);
    for (const r of visible) on ? selected.add(r.key) : selected.delete(r.key);
    render();
  });
  $('[data-retake-selected]').addEventListener('click', () => retakeFor(rows().filter((r) => selected.has(r.key) && r.status !== 'Waiting')));

  document.querySelectorAll<HTMLButtonElement>('[data-time]').forEach((b) => b.addEventListener('click', () => {
    if (server) return void control('extend', { minutes: Number(b.dataset.time) });
    const add = Number(b.dataset.time) * 60000;
    change((s) => {
      const now = Date.now();
      return phaseOf(s, now) === 'Ended' ? { ...s, ended: false, endsAt: now + add } : { ...s, endsAt: s.endsAt + add };
    });
  }));
  $('[data-end]').addEventListener('click', () => {
    if (!confirm('End this exam now?\n\nStudents still writing are submitted automatically.')) return;
    if (server) return void control('end');
    change((s) => ({ ...s, ended: true }));
  });
  $('[data-cancel]').addEventListener('click', () => {
    if (!confirm('Cancel this exam?\n\nEveryone is stopped straight away and told it was cancelled. Answers already written are kept.')) return;
    if (server) return void control('cancel');
    change((s) => ({ ...s, ended: true, cancelled: true }));
  });

  // The controls stay open until the lecturer closes them: the page never opens or closes them by itself.
  const controls = $<HTMLDetailsElement>('[data-controls]');
  $('[data-controls-close]').addEventListener('click', () => { controls.open = false; (controls.querySelector('summary') as HTMLElement).focus(); });
  controls.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') controls.open = false; });

  render();
  setInterval(render, 1000);
  if (server) setInterval(pull, 3000);
}
