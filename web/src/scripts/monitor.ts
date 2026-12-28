// Live monitor overview: every exam that has been started, with its numbers.
import './dash-live';
import { findExam, get, sessionKey, type Session } from './store';
import { sessionIds, phaseOf, countsFor, when, type Phase } from './live';
import { api } from './api';
import { isUuid } from './exams-api';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

const ids = sessionIds().filter((id) => !isUuid(id)); // sample exams on this device; real exams come from the server

interface Entry { id: string; code: string; title: string; opensAt: number; endsAt: number; phase: Phase; c: ReturnType<typeof countsFor> }
let remote: Entry[] = [];
const phaseFrom: Record<string, Phase> = { open: 'Running', paused: 'Running', countdown: 'Countdown', ended: 'Ended', cancelled: 'Cancelled', waiting: 'Not started' };
async function pull() {
  try {
    const r = await api<{ serverTime: number; items: any[] }>('GET', '/v1/live');
    const off = r.serverTime - Date.now();
    remote = r.items.map((x) => ({
      id: x.id, code: x.courseCode || x.code, title: x.title, opensAt: Date.parse(x.opensAt) - off, endsAt: Date.parse(x.endsAt) - off, phase: phaseFrom[x.state] ?? 'Not started',
      c: { joined: x.joined, writing: x.writing, submitted: x.submitted, problems: x.problems, network: x.network },
    }));
  } catch { /* offline: keep the last numbers */ }
}
await pull();
let view = '';

const tone: Record<Phase, string> = {
  Running: 'bg-[#dff5e8] text-[#14804a]', Countdown: 'bg-sun/60', Ended: 'bg-mist', Cancelled: 'bg-[#fde3e6] text-[#d63d4d]', 'Not started': 'bg-mist',
};

function cell(label: string, ...content: (HTMLElement | string)[]) {
  const td = make('td', 'px-3 py-3 align-middle max-md:flex max-md:items-center max-md:justify-between max-md:gap-4 max-md:px-0 max-md:py-1.5');
  const box = make('div', 'max-md:text-right');
  box.append(...content);
  td.append(make('span', 'shrink-0 text-xs text-muted md:hidden', label), box);
  return td;
}

function render() {
  const now = Date.now();
  const local: Entry[] = ids.map((id) => { const s = get<Session | null>(sessionKey(id), null)!; const exam = findExam(id); return { id, code: exam.code, title: exam.title, opensAt: s.opensAt, endsAt: s.endsAt, phase: phaseOf(s, now), c: countsFor(id) }; });
  const list = [...remote, ...local].map((e) => ({ id: e.id, exam: { code: e.code, title: e.title }, s: { opensAt: e.opensAt, endsAt: e.endsAt }, phase: e.phase, c: e.c }));
  const group = (p: Phase) => (p === 'Running' || p === 'Countdown' ? 'Going on' : 'Finished');
  const rank: Record<Phase, number> = { Running: 0, Countdown: 1, Ended: 2, Cancelled: 3, 'Not started': 4 };
  list.sort((a, b) => rank[a.phase] - rank[b.phase] || b.s.opensAt - a.s.opensAt);
  const shown = list.filter((r) => !view || group(r.phase) === view);

  $('[data-views]').replaceChildren(...[['', 'All'], ['Going on', 'Going on'], ['Finished', 'Finished']].flatMap(([v, name], i) => {
    const n = list.filter((r) => !v || group(r.phase) === v).length;
    const b = make('button', `cursor-pointer rounded-lg px-2 py-1 ${view === v ? 'bg-mist font-semibold' : 'text-royal'}`, `${name} (${n})`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(view === v));
    b.addEventListener('click', () => { view = v; render(); });
    const li = make('li');
    li.append(b);
    return i < 2 ? [li, make('li', 'py-1 text-line', '|')] : [li];
  }));

  $('[data-rows]').replaceChildren(...shown.map(({ id, exam, s, phase, c }) => {
    const tr = make('tr', 'border-b border-line last:border-0 hover:bg-mist/60 max-md:mb-2 max-md:block max-md:rounded-xl max-md:border max-md:p-3');
    const who = make('div');
    who.append(make('p', 'font-semibold', exam.code), make('p', 'max-w-[14rem] truncate text-xs text-muted', exam.title));
    const link = make('a', 'btn btn-dark !px-4 !py-2 text-sm', 'View');
    link.href = `/monitor/view?id=${encodeURIComponent(id)}`;
    link.setAttribute('aria-label', `View ${exam.code}`);
    const action = make('td', 'px-3 py-3 text-right max-md:mt-2 max-md:px-0 max-md:pb-0 max-md:text-left');
    action.append(link);
    const problems = c.problems ? make('span', 'rounded-full border border-[#d63d4d] px-2 py-0.5 text-xs text-[#d63d4d]', `${c.problems}${c.network ? ` · ${c.network} network` : ''}`) : make('span', 'text-muted', 'None');
    tr.append(
      cell('Exam', who), cell('Status', make('span', `rounded-full px-2.5 py-0.5 text-xs ${tone[phase]}`, phase)),
      cell('Started', when(s.opensAt)), cell('Ends', when(s.endsAt)),
      cell('Joined', String(c.joined)), cell('Writing', String(c.writing)), cell('Submitted', String(c.submitted)), cell('Problems', problems), action,
    );
    return tr;
  }));
  $('[data-none]').hidden = shown.length > 0;
}

if (!ids.length && !remote.length) {
  $('[data-empty]').hidden = false;
} else {
  $('[data-main]').hidden = false;
  render();
  setInterval(render, 2000);
  setInterval(async () => { await pull(); }, 10_000);
}
