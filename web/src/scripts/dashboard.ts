// The lecturer dashboard. Everything shown is read from the server.
import './dash-live';
import { api } from './api';
import { STORE_KEY, time12 } from '../data/exams';
import { get } from './store';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const put = (k: string, v: string) => { const el = document.querySelector(`[data-stat="${k}"]`); if (el) el.textContent = v; };
const el = (tag: string, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

const now = new Date();
$('[data-greeting]').textContent = now.getHours() < 12 ? 'Good morning' : now.getHours() < 17 ? 'Good afternoon' : 'Good evening';
$('[data-today]').textContent = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
$('[data-year]').textContent = `Monthly · ${now.getFullYear()}`;

/* ---------- Upcoming exams: the lecturer's own scheduled exams, soonest first ---------- */
function upcoming() {
  const rows = get<any[]>(STORE_KEY, [])
    .filter((e) => e.status === 'Scheduled' && e.date)
    .map((e) => ({ e, at: new Date(`${e.date}T${e.time || '00:00'}`).getTime() }))
    .filter((x) => x.at > Date.now() - 6 * 3600_000)
    .sort((a, b) => a.at - b.at).slice(0, 6);
  $('[data-upcoming-empty]').hidden = rows.length > 0;
  $('[data-upcoming]').replaceChildren(...rows.map(({ e, at }) => {
    const days = Math.ceil((at - Date.now()) / 86_400_000);
    const left = at < Date.now() ? 'Now' : days <= 1 ? (at - Date.now() < 86_400_000 ? 'Today' : '1 day') : `${days} days`;
    const tr = el('tr', 'border-b border-line last:border-0');
    const link = Object.assign(el('a', 'text-royal hover:underline', 'Open'), { href: `/exams/start?id=${encodeURIComponent(e.id)}` });
    const act = el('td', 'text-muted'); act.append(link);
    const tone = days <= 1 ? 'text-[#d63d4d]' : days <= 3 ? 'text-[#9a6a00]' : 'text-[#14804a]';
    tr.append(el('td', 'py-3 pr-2 font-semibold', e.code || '—'), el('td', 'pr-2', e.title || 'Untitled'), el('td', 'pr-2', e.level || '—'), el('td', 'pr-2', `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time12(e.time || '')}`),
      el('td', 'pr-2', `${e.minutes || 0} min`), el('td', 'pr-2 tabular-nums', String(e.students || 0)), el('td', `pr-2 ${tone}`, left), act);
    return tr;
  }));
}
upcoming();

/* ---------- Chart ---------- */
function chart(months: { sat: number; passed: number }[]) {
  const sat = months.map((m) => m.sat), passed = months.map((m) => m.passed);
  const total = sat.reduce((a, b) => a + b, 0);
  $('[data-chart-empty]').hidden = total > 0;
  $('[data-chart]').hidden = total === 0;
  $('[data-chart-rate]').textContent = total ? `${Math.round((passed.reduce((a, b) => a + b, 0) / total) * 100)}%` : '—';
  if (!total) return;
  const step = Math.max(1, Math.ceil(Math.max(...sat) / 4)), top = step * 4;
  const x = (i: number) => 52 + i * 49, y = (v: number) => 326 - (v / top) * 296;
  const pts = passed.map((v, i) => [x(i), y(v)]);
  const line = pts.reduce((d, p, i) => {
    if (!i) return `M${p[0]} ${p[1]}`;
    const a = pts[i - 2] ?? pts[i - 1], b = pts[i - 1], c = p, e = pts[i + 1] ?? p;
    return `${d}C${b[0] + (c[0] - a[0]) / 6} ${b[1] + (c[1] - a[1]) / 6} ${c[0] - (e[0] - b[0]) / 6} ${c[1] - (e[1] - b[1]) / 6} ${c[0]} ${c[1]}`;
  }, '');
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const focus = now.getMonth();
  let svg = `<svg viewBox="0 0 620 354" class="w-full min-w-[28rem]" role="img" aria-label="Monthly attendance and passes for ${now.getFullYear()}" font-size="11" fill="#555b6b"><defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4e5dfe" stop-opacity=".22"/><stop offset="1" stop-color="#4e5dfe" stop-opacity="0"/></linearGradient></defs>`;
  for (let g = 0; g <= 4; g++) svg += `<g><text x="0" y="${y(g * step) + 4}">${g * step}</text><line x1="30" x2="620" y1="${y(g * step)}" y2="${y(g * step)}" stroke="#e6e9f2" stroke-dasharray="3 4"/></g>`;
  sat.forEach((v, i) => { svg += `<rect x="${x(i) - 5}" y="${y(v)}" width="10" height="${326 - y(v)}" rx="5" fill="${i === focus ? '#4e5dfe' : '#dbe2ff'}"/>`; });
  svg += `<path d="${line}L${x(11)} 326L${x(0)} 326Z" fill="url(#area)"/><path d="${line}" fill="none" stroke="#4e5dfe" stroke-width="2"/>`;
  pts.forEach(([px, py]) => { svg += `<circle cx="${px}" cy="${py}" r="3.5" fill="#fff" stroke="#4e5dfe" stroke-width="2"/>`; });
  names.forEach((m, i) => { svg += `<text x="${x(i)}" y="348" text-anchor="middle" font-weight="${i === focus ? 600 : 400}">${m}</text>`; });
  $('[data-chart]').innerHTML = svg + '</svg>';
}

/* ---------- Result overview dial ---------- */
function dial(l: { title: string; courseCode: string; total: number; marked: number; average: number | null; top: number; middle: number; fail: number } | null) {
  $('[data-dial-empty]').hidden = !!l && l.marked > 0;
  $('[data-dial]').hidden = !l || l.marked === 0;
  if (!l || !l.marked) return;
  $('[data-dial-title]').textContent = `${l.courseCode || l.title} · Average score ${l.average ?? '—'}%`;
  const bands = [{ label: 'Top result (70%+)', count: l.top, color: '#4e5dfe' }, { label: 'Passed', count: l.middle, color: '#ffdb5c' }, { label: 'Fail', count: l.fail, color: '#ef5d6b' }];
  const ticks = Array.from({ length: 40 }, (_, i) => {
    const at = ((i + 0.5) / 40) * l.marked; let sum = 0;
    return { angle: -135 + (i * 270) / 39, color: (bands.find((b) => at <= (sum += b.count)) ?? bands[2]).color };
  });
  const svg = `<svg viewBox="0 0 120 120" class="size-36" role="img" aria-label="${l.marked} students marked">${ticks.map((t) => `<line x1="60" y1="8" x2="60" y2="22" stroke="${t.color}" stroke-width="3" stroke-linecap="round" transform="rotate(${t.angle} 60 60)"/>`).join('')}<text x="60" y="56" text-anchor="middle" font-size="9" fill="#555b6b">Marked</text><text x="60" y="76" text-anchor="middle" font-size="20" fill="#0b0f1c">${l.marked}</text></svg>`;
  const list = el('ul', 'space-y-3 text-xs');
  for (const b of bands) {
    const li = el('li', 'border-l-4 pl-2'); li.style.borderColor = b.color;
    li.append(el('p', 'font-semibold', b.label), el('p', 'text-muted', `${Math.round((b.count / l.marked) * 100)}% · ${b.count} students`));
    list.append(li);
  }
  const box = $('[data-dial]'); box.innerHTML = svg; box.append(list);
}

/* ---------- Live exams ---------- */
function live(items: any[]) {
  const running = items.filter((x) => x.state === 'open' || x.state === 'paused').slice(0, 4);
  $('[data-live-empty]').hidden = running.length > 0;
  $('[data-live]').replaceChildren(...running.map((x, i) => {
    const left = Math.max(0, Math.ceil((new Date(x.endsAt).getTime() - Date.now()) / 60_000));
    const total = Math.max(1, Math.round((new Date(x.endsAt).getTime() - new Date(x.opensAt).getTime()) / 60_000));
    const done = Math.min(100, Math.round(((total - left) / total) * 100));
    const li = el('li', `rounded-2xl p-3 ${i === 0 ? 'bg-royal text-white' : 'border border-line'}`);
    li.innerHTML = `<svg viewBox="0 0 64 64" class="mx-auto mt-2 size-20" role="img"><circle cx="32" cy="32" r="28" fill="none" stroke="${i === 0 ? '#ffffff40' : '#e6e9f2'}" stroke-width="5"/><circle cx="32" cy="32" r="28" fill="none" stroke="${i === 0 ? '#ffdb5c' : '#4e5dfe'}" stroke-width="5" stroke-linecap="round" pathLength="100" stroke-dasharray="${done} 100" transform="rotate(-90 32 32)"/><text class="num" x="32" y="32" text-anchor="middle" font-size="14" fill="currentColor"></text><text x="32" y="44" text-anchor="middle" font-size="8" fill="currentColor">min left</text></svg>`;
    li.querySelector('.num')!.textContent = String(left);
    const head = el('div'); head.append(el('p', 'text-sm font-semibold', x.courseCode || x.code), el('p', 'truncate text-xs', x.title), el('p', 'mt-2 text-xs', x.state === 'paused' ? 'Paused' : 'Live now'));
    li.prepend(head);
    li.append(el('p', 'mt-2 text-xs', `${x.joined ?? 0} in the room`));
    const a = Object.assign(el('a', 'mt-2 block text-xs underline', 'Open monitor'), { href: `/monitor/view?id=${encodeURIComponent(x.id)}` });
    li.append(a);
    return li;
  }));
}

try {
  const [o, l] = await Promise.all([api<any>('GET', '/v1/overview'), api<any>('GET', '/v1/live')]);
  put('submitted', String(o.submitted));
  put('pending', String(o.pending));
  put('pass', o.passRate === null ? '—' : o.passRate + '%');
  put('ongoing', String(l.items.filter((x: any) => x.state === 'open' || x.state === 'paused' || x.state === 'countdown').length));
  chart(o.months);
  dial(o.latest);
  live(l.items);
  $('[data-flagged]').textContent = String(o.flagged);
  if (o.skipped) { $('[data-skipped]').textContent = `Q${o.skipped.number}`; $('[data-skipped-note]').textContent = `Skipped by ${o.skipped.rate}% of students in ${o.skipped.examTitle}`; }
} catch { /* offline: the figures stay at their starting values */ }
