// Admin screens. Everything here is read from, and saved to, the server.
import { ready } from './admin-live';
import { api, ApiError } from './api';
import type { AdminExam, Lecturer, Report, Status } from '../data/admin-data';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const make = (tag: string, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

let audit: { at: string; action: string; actor: string | null; detail: any }[] = [];
const words: Record<string, string> = { 'exam.takedown': 'Took an exam down', 'exam.restore': 'Put an exam back online', 'report.resolve': 'Resolved a report', 'mail.settings': 'Changed the email settings', 'mail.settings.remove': 'Removed the saved email settings', 'mail.test': 'Sent a test email', 'setup.done': 'Set up the platform', 'signup': 'Lecturer signed up', 'email.verified': 'Email confirmed', 'password.reset': 'Password reset', 'login.locked': 'Account locked after wrong tries', 'lecturer.suspend': 'Suspended a lecturer', 'lecturer.restore': 'Restored a lecturer', 'settings.changed': 'Changed the platform rules' };
const describe = (a: typeof audit[number]) => {
  const who = a.detail?.email ? ` ${a.detail.email}` : '';
  const why = a.detail?.reason ? `: ${a.detail.reason}` : '';
  return `${words[a.action] ?? a.action}${who}${why}${a.actor ? ` (by ${a.actor})` : ''}`;
};
const drawLog = () => {
  const el = $('[data-log]');
  if (!el) return;
  const rows = audit.slice(0, 8).map((a) => [new Date(a.at).getTime(), describe(a)] as const);
  el.replaceChildren(...rows.map(([at, text]) => make('li', 'border-t border-line py-2 text-sm first:border-0', `${new Date(at).toLocaleString()}: ${text}`)));
  if (!rows.length) el.append(make('li', 'py-2 text-sm text-muted', 'No admin actions yet.'));
};
const loadAudit = async () => { try { audit = (await api<{ items: typeof audit }>('GET', '/v1/admin/audit?limit=20')).items; drawLog(); } catch { /* the page shows what it has */ } };
const asLecturer = (u: any, i = 0): Lecturer => ({
  id: u.id, name: u.name, email: u.email, institution: u.institution, status: u.status, exams: u.exams ?? 0, students: u.students ?? 0,
  joined: String(u.createdAt).slice(0, 10), lastSeen: u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleDateString() : 'Never',
});
const statusOf = (l: Lecturer): Status => l.status;
const pill: Record<string, string> = {
  active: 'bg-[#dff5e8] text-[#14804a]', unverified: 'bg-[#fff1c2] text-[#8a6200]', suspended: 'bg-[#fdecee] text-[#d63d4d]',
  live: 'bg-[#dff5e8] text-[#14804a]', scheduled: 'bg-[#e8edff] text-royal', ended: 'bg-cloud text-muted', down: 'bg-[#fdecee] text-[#d63d4d]',
};
const badge = (kind: string, text = kind) => make('span', `inline-block rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${pill[kind] ?? ''}`, text);
const initials = (n: string) => n.replace(/^(Dr|Prof|Mr|Mrs|Ms)\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const hues = ['bg-sky', 'bg-sun', 'bg-[#bfe8d2]', 'bg-[#ffc9d0]', 'bg-[#d9ccff]'];
const avatar = (n: string, i: number) => make('span', `flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${hues[i % hues.length]}`, initials(n));
let weekly: { week: string; n: number }[] = [];
const weekLabel = (w: string) => new Date(`${w}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/* ---------- Header (every admin page) ---------- */
const setBell = (n: number) => document.querySelectorAll('[data-bell]').forEach((bell) => { bell.textContent = String(n); (bell as HTMLElement).hidden = n === 0; });
ready.then((me) => { if (me) api<{ counts: { open: number } }>('GET', '/v1/admin/reports').then((r) => setBell(r.counts.open)).catch(() => {}); });
document.addEventListener('click', (e) => { const m = $<HTMLDetailsElement>('[data-menu]'); if (m?.open && !m.contains(e.target as Node)) m.open = false; });

/* ---------- Overview ---------- */
function drawChart() {
  const host = $('[data-chart]');
  if (!host) return;
  const span = Number(host.dataset.span) || 8;
  const shown = weekly.slice(-span), data = shown.map((w) => w.n), labels = shown.map((w) => weekLabel(w.week));
  if (!data.length) return;
  const last = data[data.length - 1], prev = data[data.length - 2] ?? last;
  const change = prev ? Math.round(((last - prev) / prev) * 100) : 0;
  $('[data-chart-last]')!.textContent = String(last);
  $('[data-chart-sum]')!.textContent = `${data.reduce((t, n) => t + n, 0)} in ${span} weeks`;
  const delta = $('[data-chart-delta]')!;
  delta.textContent = `${change >= 0 ? '+' : ''}${change}% on last week`;
  delta.className = `rounded-full px-2.5 py-0.5 text-xs font-medium ${change >= 0 ? 'bg-[#dff5e8] text-[#14804a]' : 'bg-[#fdecee] text-[#d63d4d]'}`;

  const W = Math.max(280, host.clientWidth), H = 230, l = 34, r = 6, tp = 10, bt = 26;
  const step = Math.max(10, Math.ceil(Math.max(...data) / 4 / 10) * 10), top = step * 4;
  const iw = W - l - r, ih = H - tp - bt, slot = iw / data.length, bw = Math.min(44, slot * 0.58);
  const y = (v: number) => tp + ih - (v / top) * ih;
  let svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="New lecturers per week: ${data.map((n, i) => `${labels[i]} ${n}`).join(', ')}">`;
  for (let g = 0; g <= 4; g++) {
    const v = g * step, yy = y(v);
    svg += `<line x1="${l}" x2="${W - r}" y1="${yy}" y2="${yy}" stroke="#e6e9f2" ${g ? 'stroke-dasharray="3 4"' : ''}/><text x="${l - 8}" y="${yy + 4}" text-anchor="end" font-size="11" fill="#555b6b">${v}</text>`;
  }
  data.forEach((n, i) => {
    const x = l + slot * i + (slot - bw) / 2, h = Math.max(3, ih - (y(n) - tp));
    svg += `<g data-bar="${i}" tabindex="0" aria-label="${labels[i]}: ${n} new lecturers"><rect x="${l + slot * i}" y="${tp}" width="${slot}" height="${ih}" fill="transparent"/><rect class="bar" x="${x}" y="${tp + ih - h}" width="${bw}" height="${h}" rx="7" fill="${i === data.length - 1 ? '#4e5dfe' : '#98b2ff'}"/></g>`;
    svg += `<text x="${x + bw / 2}" y="${H - 7}" text-anchor="middle" font-size="11" fill="#555b6b">${labels[i]}</text>`;
  });
  host.innerHTML = svg + '</svg>';

  const tip = $('[data-chart-tip]')!;
  const showTip = (i: number) => {
    const bar = host.querySelector(`[data-bar="${i}"] .bar`) as SVGRectElement;
    const hb = host.getBoundingClientRect(), bb = bar.getBoundingClientRect();
    tip.textContent = `${labels[i]}: ${data[i]} new lecturers`;
    tip.hidden = false;
    tip.style.left = `${Math.min(Math.max(bb.left - hb.left + bb.width / 2, 70), hb.width - 70)}px`;
    tip.style.top = `${bb.top - hb.top - 34}px`;
    host.querySelectorAll('.bar').forEach((b, k) => b.setAttribute('opacity', k === i ? '1' : '0.45'));
  };
  const hideTip = () => { tip.hidden = true; host.querySelectorAll('.bar').forEach((b) => b.setAttribute('opacity', '1')); };
  host.querySelectorAll<SVGGElement>('[data-bar]').forEach((g) => {
    const i = Number(g.dataset.bar);
    g.addEventListener('pointerenter', () => showTip(i)); g.addEventListener('pointerleave', hideTip);
    g.addEventListener('focus', () => showTip(i)); g.addEventListener('blur', hideTip);
  });
}
const chartHost = $('[data-chart]');
if (chartHost) {
  let w = chartHost.clientWidth;
  new ResizeObserver(() => { if (Math.abs(chartHost.clientWidth - w) > 4) { w = chartHost.clientWidth; drawChart(); } }).observe(chartHost);
  document.querySelectorAll<HTMLButtonElement>('[data-span-btn]').forEach((b) => b.addEventListener('click', () => {
    chartHost.dataset.span = b.dataset.spanBtn;
    document.querySelectorAll<HTMLButtonElement>('[data-span-btn]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    drawChart();
  }));
}
if ($('[data-admin=overview]')) ready.then(async (me) => {
  if (!me) return;
  const att = $('[data-attention]')!;
  const link = (t: string, sub: string, href: string) => {
    const li = make('li', 'border-b border-line last:border-0'), a = Object.assign(make('a', 'block py-2.5 hover:bg-mist/60'), { href });
    a.append(make('span', 'block text-sm font-medium', t), make('span', 'block text-xs text-muted', sub));
    li.append(a); return li;
  };
  try {
    const [o, r] = await Promise.all([api<any>('GET', '/v1/admin/overview'), api<{ items: any[] }>('GET', '/v1/admin/lecturers?pageSize=5')]);
    const tiles: Record<string, string> = { lecturers: String(o.lecturers), active: String(o.active), live: String(o.live), sitting: Number(o.sitting).toLocaleString(), reports: String(o.reportsOpen) };
    for (const [k, v] of Object.entries(tiles)) document.querySelectorAll(`[data-stat=${k}]`).forEach((e) => (e.textContent = v));
    weekly = o.signups; drawChart();
    const items: HTMLElement[] = [];
    if (o.reportsOpen) items.push(link(`${o.reportsOpen} open report${o.reportsOpen === 1 ? '' : 's'}`, 'Waiting for an answer', '/admin/reports'));
    if (o.unverified) items.push(link(`${o.unverified} lecturer${o.unverified === 1 ? ' has' : 's have'} not confirmed their email`, 'Real accounts', '/admin/lecturers'));
    for (const f of o.flagged) items.push(link(`${f.code || f.title} has ${f.flags} flagged students`, f.owner, '/admin/exams'));
    att.replaceChildren(...items);
    if (!items.length) att.append(make('li', 'py-3 text-sm text-muted', 'Nothing needs you right now.'));
    const body = $('[data-recent]')!;
    const list = r.items.map((u, i) => asLecturer(u, i));
    body.replaceChildren(...list.map((l, i) => {
      const tr = make('tr', 'border-t border-line');
      const who = make('td', 'py-2.5 pr-3'); const w = make('div', 'flex items-center gap-3'); const t = make('div', 'min-w-0');
      t.append(make('p', 'truncate text-sm font-medium', l.name), make('p', 'truncate text-xs text-muted', l.email)); w.append(avatar(l.name, i), t); who.append(w);
      const st = make('td', 'py-2.5 pr-3'); st.append(badge(l.status));
      tr.append(who, make('td', 'hidden py-2.5 pr-3 text-sm text-muted sm:table-cell', l.institution || 'Not given'), make('td', 'py-2.5 pr-3 text-sm text-muted', l.joined), st);
      return tr;
    }));
    if (!list.length) { const tr = make('tr'); tr.append(Object.assign(make('td', 'py-4 text-sm text-muted', 'No lecturers have signed up yet.'), { colSpan: 4 })); body.append(tr); }
  } catch (e) { att.replaceChildren(make('li', 'py-3 text-sm text-[#d63d4d]', e instanceof ApiError ? e.message : 'Could not load the overview.')); }
  loadAudit();
});

/* ---------- Lecturers (real, from the server) ---------- */
const lecturerTable = $('[data-admin=lecturers]');
if (lecturerTable) ready.then((me) => {
  if (!me) return;
  type View = 'all' | Status;
  let view: View = 'all', page = 1, q = (new URLSearchParams(location.search).get('q') ?? '').trim();
  let items: Lecturer[] = [], total = 0, counts: Record<string, number> = {}, busy = 0;
  const box = $<HTMLInputElement>('[data-search]'); if (box) box.value = q;
  const size = 8;
  const dlg = $<HTMLDialogElement>('[data-detail]')!;
  const fail = (e: unknown) => { $('[data-count]')!.textContent = ''; $('[data-empty]')!.hidden = false; $('[data-empty]')!.textContent = e instanceof ApiError ? e.message : 'Could not load lecturers.'; };

  const load = async () => {
    const mine = ++busy;
    const qs = new URLSearchParams({ page: String(page), pageSize: String(size) });
    if (view !== 'all') qs.set('status', view);
    if (q) qs.set('q', q);
    try {
      const r = await api<{ items: any[]; total: number; counts: Record<string, number> }>('GET', `/v1/admin/lecturers?${qs}`);
      if (mine !== busy) return; // a newer search is already on its way
      items = r.items.map(asLecturer); total = r.total; counts = r.counts;
      $('[data-empty]')!.textContent = 'No lecturer matches.';
      draw();
    } catch (e) { if (mine === busy) fail(e); }
  };

  const draw = () => {
    const n = (s: Status) => counts[s] ?? 0;
    const all = n('active') + n('unverified') + n('suspended');
    $('[data-views]')!.replaceChildren(...(['all', 'active', 'unverified', 'suspended'] as const).map((v) => {
      const b = Object.assign(make('button', `cursor-pointer rounded-lg px-3 py-1.5 capitalize ${view === v ? 'bg-mist font-semibold' : 'text-muted hover:bg-mist/60'}`, `${v} (${v === 'all' ? all : n(v)})`), { type: 'button' });
      b.addEventListener('click', () => { view = v; page = 1; load(); });
      return b;
    }));
    const pages = Math.max(1, Math.ceil(total / size));
    $('[data-rows]')!.replaceChildren(...items.map((l, i) => {
      const tr = make('tr', 'border-t border-line hover:bg-mist/50');
      const who = make('td', 'py-3 pr-3'); const w = make('div', 'flex items-center gap-3'); const t = make('div', 'min-w-0');
      t.append(make('p', 'truncate text-sm font-medium', l.name), make('p', 'truncate text-xs text-muted', l.email)); w.append(avatar(l.name, i + (page - 1) * size), t); who.append(w);
      const st = make('td', 'py-3 pr-3'); st.append(badge(l.status));
      const act = make('td', 'py-3 text-right');
      const open1 = Object.assign(make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-white', 'Open'), { type: 'button' });
      open1.addEventListener('click', () => openDetail(l));
      act.append(open1);
      tr.append(who, make('td', 'hidden py-3 pr-3 text-sm text-muted lg:table-cell', l.institution || 'Not given'), make('td', 'py-3 pr-3 text-sm text-muted', String(l.exams)), make('td', 'hidden py-3 pr-3 text-sm text-muted sm:table-cell', '–'), make('td', 'hidden py-3 pr-3 text-sm text-muted md:table-cell', l.joined), st, act);
      return tr;
    }));
    $('[data-count]')!.textContent = `${total} lecturer${total === 1 ? '' : 's'}`;
    $('[data-empty]')!.hidden = items.length > 0;
    const prev = Object.assign(make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40', 'Previous'), { type: 'button', disabled: page <= 1 });
    const next = Object.assign(make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40', 'Next'), { type: 'button', disabled: page >= pages });
    prev.addEventListener('click', () => { page--; load(); }); next.addEventListener('click', () => { page++; load(); });
    $('[data-pager]')!.replaceChildren(prev, make('span', 'text-muted', `Page ${Math.min(page, pages)} of ${pages}`), next);
  };

  const openDetail = (l: Lecturer) => {
    const set1 = (k: string, v: string) => ($(`[data-d=${k}]`)!.textContent = v);
    set1('name', l.name); set1('email', l.email); set1('inst', l.institution || 'Not given'); set1('joined', l.joined); set1('seen', l.lastSeen); set1('exams', String(l.exams)); set1('students', l.students.toLocaleString());
    $('[data-d=status]')!.replaceChildren(badge(l.status));
    const btn = $<HTMLButtonElement>('[data-d-toggle]')!, reason = $<HTMLInputElement>('[data-d-reason]')!, msg = $('[data-d-msg]')!;
    reason.value = ''; msg.textContent = '';
    const suspended = l.status === 'suspended';
    btn.disabled = false;
    btn.textContent = suspended ? 'Restore this account' : 'Suspend this account';
    btn.className = `btn cursor-pointer !py-2.5 text-sm ${suspended ? 'btn-dark' : 'border border-[#d63d4d] text-[#d63d4d]'}`;
    reason.hidden = suspended;
    btn.onclick = async () => {
      if (!suspended && reason.value.trim().length < 3) { msg.textContent = 'Say why, so there is a record.'; reason.focus(); return; }
      btn.disabled = true; msg.textContent = '';
      try {
        await api('POST', `/v1/admin/lecturers/${l.id}/${suspended ? 'restore' : 'suspend'}`, suspended ? {} : { reason: reason.value.trim() });
        dlg.close(); await load(); loadAudit();
      } catch (e) { msg.textContent = e instanceof ApiError ? e.message : 'Something went wrong.'; btn.disabled = false; }
    };
    dlg.showModal();
  };

  let timer = 0;
  $('[data-search]')!.addEventListener('input', (e) => { q = (e.target as HTMLInputElement).value.trim(); page = 1; clearTimeout(timer); timer = window.setTimeout(load, 250); });
  $('[data-close]')!.addEventListener('click', () => dlg.close());
  load(); loadAudit();
});

/* ---------- Exams (every exam on the platform) ---------- */
if ($('[data-admin=exams]')) ready.then((me) => {
  if (!me) return;
  let items: AdminExam[] = [], view = 'all', q = '', busy = 0;
  const dlg = $<HTMLDialogElement>('[data-detail]')!;
  const down = (x: AdminExam) => !!x.takenDown;
  const load = async () => {
    const mine = ++busy;
    try {
      const r = await api<{ items: AdminExam[] }>('GET', `/v1/admin/exams${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      if (mine !== busy) return;
      items = r.items; $('[data-empty]')!.textContent = 'No exam matches.'; draw();
    } catch (e) { $('[data-empty]')!.hidden = false; $('[data-empty]')!.textContent = e instanceof ApiError ? e.message : 'Could not load exams.'; }
  };
  const draw = () => {
    const states = ['all', 'live', 'scheduled', 'ended', 'draft', 'down'];
    $('[data-views]')!.replaceChildren(...states.map((v) => {
      const n = v === 'all' ? items.length : v === 'down' ? items.filter(down).length : items.filter((x) => x.state === v && !down(x)).length;
      const b = Object.assign(make('button', `cursor-pointer rounded-lg px-3 py-1.5 ${view === v ? 'bg-mist font-semibold' : 'text-muted hover:bg-mist/60'}`, `${v === 'down' ? 'Taken down' : v === 'all' ? 'All' : v[0].toUpperCase() + v.slice(1)} (${n})`), { type: 'button' });
      b.addEventListener('click', () => { view = v; draw(); });
      return b;
    }));
    const rows = items.filter((x) => view === 'all' || (view === 'down' ? down(x) : x.state === view && !down(x)));
    $('[data-rows]')!.replaceChildren(...rows.map((x) => {
      const tr = make('tr', 'border-t border-line hover:bg-mist/50');
      const t = make('td', 'py-3 pr-3'); t.append(make('p', 'text-sm font-medium', `${x.code} · ${x.title}`), make('p', 'text-xs text-muted', x.owner));
      const st = make('td', 'py-3 pr-3'); st.append(badge(down(x) ? 'down' : x.state, down(x) ? 'taken down' : x.state));
      const act = make('td', 'py-3 text-right');
      const b = Object.assign(make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-white', 'Open'), { type: 'button' });
      b.addEventListener('click', () => openDetail(x)); act.append(b);
      tr.append(t, make('td', 'hidden py-3 pr-3 text-sm text-muted sm:table-cell', x.date), make('td', 'py-3 pr-3 text-sm', x.students.toLocaleString()), make('td', `hidden py-3 pr-3 text-sm md:table-cell ${x.flags >= 5 ? 'font-semibold text-[#d63d4d]' : ''}`, String(x.flags)), st, act);
      return tr;
    }));
    $('[data-empty]')!.hidden = rows.length > 0;
  };
  const openDetail = (x: AdminExam) => {
    const s = (k: string, v: string) => ($(`[data-d=${k}]`)!.textContent = v);
    s('name', `${x.code} · ${x.title}`); s('owner', `${x.owner} (${x.ownerEmail})`); s('date', x.date); s('students', x.students.toLocaleString()); s('flags', String(x.flags)); s('ai', x.ai ? 'On' : 'Off');
    $('[data-d=state]')!.replaceChildren(badge(down(x) ? 'down' : x.state, down(x) ? 'taken down' : x.state));
    const btn = $<HTMLButtonElement>('[data-d-toggle]')!, reason = $<HTMLInputElement>('[data-d-reason]')!, msg = $('[data-d-msg]')!;
    reason.value = ''; reason.hidden = down(x); msg.textContent = down(x) ? `Taken down: ${x.takenDown}` : ''; btn.disabled = false;
    btn.textContent = down(x) ? 'Put it back online' : 'Take this exam down';
    btn.className = `btn cursor-pointer !py-2.5 text-sm ${down(x) ? 'btn-dark' : 'border border-[#d63d4d] text-[#d63d4d]'}`;
    btn.onclick = async () => {
      if (!down(x) && reason.value.trim().length < 3) { msg.textContent = 'Say why. The lecturer is shown this reason.'; reason.focus(); return; }
      btn.disabled = true; msg.textContent = '';
      try {
        await api('POST', `/v1/admin/exams/${x.id}/${down(x) ? 'restore' : 'takedown'}`, down(x) ? {} : { reason: reason.value.trim() });
        dlg.close(); await load(); loadAudit();
      } catch (e) { msg.textContent = e instanceof ApiError ? e.message : 'Something went wrong.'; btn.disabled = false; }
    };
    dlg.showModal();
  };
  let timer = 0;
  $('[data-search]')!.addEventListener('input', (e) => { q = (e.target as HTMLInputElement).value.trim(); clearTimeout(timer); timer = window.setTimeout(load, 250); });
  $('[data-close]')!.addEventListener('click', () => dlg.close());
  load(); loadAudit();
});

/* ---------- Reports (sent in through Help & support) ---------- */
if ($('[data-admin=reports]')) ready.then((me) => {
  if (!me) return;
  let view: 'open' | 'resolved' = 'open', counts = { open: 0, resolved: 0 }, list: Report[] = [];
  const load = async () => {
    try {
      const r = await api<{ items: Report[]; counts: typeof counts }>('GET', `/v1/admin/reports?status=${view}`);
      list = r.items; counts = r.counts; setBell(counts.open); draw();
    } catch (e) { $('[data-empty]')!.hidden = false; $('[data-empty]')!.textContent = e instanceof ApiError ? e.message : 'Could not load reports.'; }
  };
  const draw = () => {
    $('[data-views]')!.replaceChildren(...([['open', `Open (${counts.open})`], ['resolved', `Resolved (${counts.resolved})`]] as const).map(([v, label]) => {
      const b = Object.assign(make('button', `cursor-pointer rounded-lg px-3 py-1.5 ${view === v ? 'bg-mist font-semibold' : 'text-muted hover:bg-mist/60'}`, label), { type: 'button' });
      b.addEventListener('click', () => { view = v; load(); }); return b;
    }));
    $('[data-list]')!.replaceChildren(...list.map((r) => {
      const li = make('li', 'border-t border-line py-4 first:border-0');
      const top = make('div', 'flex flex-wrap items-center gap-2');
      top.append(make('span', 'rounded-full bg-mist px-2.5 py-0.5 text-xs font-medium', r.kind), make('span', 'text-sm font-medium', r.about || 'No subject'), make('span', 'text-xs text-muted', `${r.contact || 'Anonymous'} · ${new Date(r.createdAt).toLocaleString()}`));
      li.append(top, make('p', 'mt-2 whitespace-pre-line text-sm', r.detail));
      if (r.status === 'open') {
        const f = make('form', 'mt-3 flex flex-wrap gap-2');
        const inp = Object.assign(make('input', 'field min-w-0 flex-1 !py-2 text-sm'), { placeholder: 'What did you do about it?', ariaLabel: 'Action taken' });
        const go = Object.assign(make('button', 'btn btn-dark cursor-pointer !py-2 text-sm', 'Resolve'), { type: 'submit' });
        const msg = make('p', 'basis-full text-xs text-[#d63d4d] empty:hidden'); msg.setAttribute('role', 'status');
        f.append(inp, go, msg);
        f.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (!inp.value.trim()) { msg.textContent = 'Write what you did, even one line.'; return; }
          go.disabled = true;
          try { await api('POST', `/v1/admin/reports/${r.id}/resolve`, { note: inp.value.trim() }); await load(); loadAudit(); }
          catch (err) { msg.textContent = err instanceof ApiError ? err.message : 'Something went wrong.'; go.disabled = false; }
        });
        li.append(f);
      } else li.append(make('p', 'mt-2 rounded-lg bg-mist px-3 py-2 text-sm text-muted', `Action${r.resolvedBy ? ` by ${r.resolvedBy}` : ''}: ${r.resolution}`));
      return li;
    }));
    $('[data-empty]')!.hidden = list.length > 0; $('[data-empty]')!.textContent = 'Nothing here.';
  };
  load(); loadAudit();
});

/* ---------- System (real, from the server) ---------- */
if ($('[data-admin=system]')) ready.then(async (me) => {
  if (!me) return;
  // The API and database report for real; the rest are not built yet.
  api<{ ok: boolean; database: boolean }>('GET', '/v1/health').then((h) => {
    const mark = (label: string, up: boolean) => document.querySelectorAll('li').forEach((li) => { const [a, b] = li.querySelectorAll('span'); if (a?.textContent === label && b) { b.textContent = up ? 'Running' : 'Down'; b.className = `rounded-full px-2.5 py-0.5 text-xs ${up ? 'bg-[#dff5e8] text-[#14804a]' : 'bg-[#ffe3e6] text-[#d63d4d]'}`; } });
    mark('API server', true); mark('Database', h.database);
  }).catch(() => {});
  const saved = $('[data-saved]')!;
  const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-limit]')];
  let cur: { platform: Record<string, any>; limits: Record<string, any> };
  try { cur = await api('GET', '/v1/admin/settings'); } catch (e) { saved.textContent = e instanceof ApiError ? e.message : 'Could not load the rules.'; return; }
  const get1 = (k: string) => (k in cur.platform ? cur.platform[k] : cur.limits[k]);
  inputs.forEach((i) => { const v = get1(i.dataset.limit!); if (i.type === 'checkbox') i.checked = !!v; else i.value = String(v); });
  inputs.forEach((i) => i.addEventListener('change', async () => {
    const k = i.dataset.limit!;
    const v = i.type === 'checkbox' ? i.checked : Math.max(1, Math.round(Number(i.value)) || cur.limits[k]);
    if (i.type !== 'checkbox') i.value = String(v);
    const next = { platform: { ...cur.platform }, limits: { ...cur.limits } };
    (k in next.platform ? next.platform : next.limits)[k] = v;
    saved.textContent = 'Saving…';
    try { cur = await api('PUT', '/v1/admin/settings', next); saved.textContent = 'Saved.'; loadAudit(); }
    catch (e) { saved.textContent = e instanceof ApiError ? e.message : 'Could not save.'; const old = get1(k); if (i.type === 'checkbox') i.checked = !!old; else i.value = String(old); }
  }));
  loadAudit();
});

drawLog();
