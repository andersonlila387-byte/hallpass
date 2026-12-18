// The Results page: one table of every result, with filters, sorting, bulk actions, edit and delete.
import './dash-live';
import { findExam, get, set, subsKey, maxMarks, normId, type Question, type Submission } from './store';
import { departments, facultyOf } from '../data/departments';
import { getAccount, queueSuggestions, waitForSuggestions, providerOf, type Suggestion } from './ai';

// Whether the signed-in lecturer has an AI key on the server. Loaded once; the marking list redraws when it arrives.
let aiReady: boolean | null = null;
getAccount().then((a) => { aiReady = a.ready && a.available; if (markCtx) markingList(); }).catch(() => { aiReady = false; });
const aiWords = (s: Suggestion) => `AI (${providerOf(s.provider).name}) suggests ${s.mark}. ${s.reason}`.trim();
import { receiptCode } from './take-tools';
import { api } from './api';
import { isRef, showPicture } from './pictures';
import { isUuid } from './exams-api';
import { loadServerResults, attemptId } from './results-data';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const marksKey = (id: string) => `hallpass.marks.${id}`;
type Marks = Record<string, Record<string, number>>; // student number → question number → mark; "adj" is the adjustment

interface Fix { q: number; mode: 'bonus' | 'also'; also?: number; note: string; at: number }
const fixesKey = (id: string) => `hallpass.fixes.${id}`;
interface Ctx { server?: boolean; qids?: string[]; exam: any; items: Question[]; marks: Marks; fixes: Fix[]; max: number; passMark: number; subs: Submission[] }

/** Rubric lines look like "Definition: 2". */
const parseRubric = (text = '') => text.split('\n').flatMap((l) => { const m = l.trim().match(/^(.*?)[\s:\-–]*(\d+(?:\.\d+)?)\s*$/); return m && m[1].trim() ? [{ label: m[1].trim(), max: Number(m[2]) }] : []; });
interface Row {
  rid: string; id: string; c: Ctx; s: Submission; key: string;
  objective: number; theory: number; adj: number; total: number; percent: number; pending: boolean; result: string;
}

const ctx = new Map<string, Ctx>();
const keyOf = (s: Submission) => s.matric || s.reg;
const round = (n: number) => Math.round(n * 10) / 10;

for (const [id, c] of await loadServerResults()) ctx.set(id, { ...c, server: true });
for (const k of Object.keys(localStorage)) {
  if (!k.startsWith('hallpass.subs.')) continue;
  const id = k.slice('hallpass.subs.'.length);
  if (isUuid(id)) continue; // real exams come from the server
  const exam = findExam(id);
  const subs = get<Submission[]>(subsKey(id), []);
  if (!exam || !subs.length) continue;
  ctx.set(id, { exam, items: exam.items, marks: get<Marks>(marksKey(id), {}), fixes: get<Fix[]>(fixesKey(id), []), max: maxMarks(exam.items, Number(exam.electiveCount)), passMark: Number(exam.passMark) || 40, subs });
}

/* ---------- Saving to the server (real exams only; sample exams stay on this device) ---------- */

const saveFail = (e: unknown) => alert(e instanceof Error ? e.message : 'The server did not save that. Check your connection and try again.');
const markTimers = new Map<string, number>();
/** Marks are sent a moment after typing stops, so each keystroke is not a request. */
function sendMark(c: Ctx, id: string, s: Submission, q: number, value: number | null) {
  const k = `${id}|${attemptId(s)}|${q}`;
  clearTimeout(markTimers.get(k));
  markTimers.set(k, window.setTimeout(() => {
    api('PUT', `/v1/exams/${id}/marks`, { marks: [{ attemptId: attemptId(s), questionId: c.qids![q], mark: value }] }).catch(saveFail);
  }, 500));
}

function grade(id: string, c: Ctx, s: Submission): Row {
  const key = keyOf(s);
  let objective = 0, theory = 0, pending = false;
  c.items.forEach((q, i) => {
    const answer = s.answers[i];
    const fixes = c.fixes.filter((f) => f.q === i);
    const bonus = fixes.some((f) => f.mode === 'bonus') && (!q.elective || !!answer);
    if (!answer && !bonus) return;
    if (q.type === 'theory') {
      const given = c.marks[key]?.[i];
      if (given === undefined) pending = true;
      else theory += given;
    } else if (bonus || answer === String(q.correct) || fixes.some((f) => f.mode === 'also' && answer === String(f.also))) objective += q.marks;
  });
  const adj = c.marks[key]?.adj ?? 0;
  const total = Math.min(c.max, Math.max(0, objective + theory + adj));
  const percent = c.max ? (total / c.max) * 100 : 0;
  return { rid: `${id}|${key}`, id, c, s, key, objective, theory, adj, total, percent, pending, result: pending ? 'Theory pending' : percent >= c.passMark ? 'Pass' : 'Fail' };
}

let all: Row[] = [];
const rebuild = () => { all = [...ctx].flatMap(([id, c]) => c.subs.map((s) => grade(id, c, s))); };

/* ---------- State ---------- */

let view = ''; // '', Pass, Fail, Theory pending
let sort = { by: 'submitted', dir: -1 };
let page = 1;
let perPage = 20;
const selected = new Set<string>();

const course = $<HTMLSelectElement>('[data-course]');
const faculty = $<HTMLSelectElement>('[data-faculty]');
const department = $<HTMLSelectElement>('[data-department]');
const level = $<HTMLSelectElement>('[data-level]');
const group = $<HTMLSelectElement>('[data-group]');
const search = $<HTMLInputElement>('[data-search]');

const sorters: Record<string, (r: Row) => string | number> = {
  name: (r) => r.s.name.toLowerCase(),
  number: (r) => keyOf(r.s),
  course: (r) => r.c.exam.code,
  department: (r) => r.s.department,
  level: (r) => Number(r.s.level) || 0,
  score: (r) => r.percent,
  result: (r) => r.result,
  submitted: (r) => r.s.at,
};

/** Everything except the Pass / Fail view, so the view counts follow the other filters. */
function narrowed() {
  const term = search.value.trim().toLowerCase();
  const termId = normId(search.value);
  return all.filter((r) =>
    (!course.value || r.id === course.value) &&
    (!faculty.value || facultyOf(r.s.department) === faculty.value) &&
    (!department.value || (r.s.department || 'Not set') === department.value) &&
    (!level.value || r.s.level === level.value) &&
    (!group.value || (group.value === 'carryover') === r.s.carryover) &&
    (!term || r.s.name.toLowerCase().includes(term) || (termId && (r.s.matric.includes(termId) || r.s.reg.includes(termId)))));
}

function visible() {
  const rows = narrowed().filter((r) => !view || r.result === view);
  const f = sorters[sort.by];
  return rows.sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : 0) * sort.dir);
}

/** The exam whose newest submission came in most recently. */
function latest() {
  let best = '', at = -1;
  for (const [id, c] of ctx) for (const s of c.subs) if (s.at > at) { at = s.at; best = id; }
  return best;
}

function switchCourse() {
  [faculty, department, level, group, search].forEach((c) => (c.value = ''));
  view = '';
  page = 1;
  selected.clear();
  fillOptions();
  render();
}

function fillOptions() {
  const c = course.value, f = faculty.value, d = department.value;
  course.replaceChildren(...[...ctx].map(([id, x]) => new Option(`${x.exam.code} · ${x.exam.title}`, id)));
  course.value = ctx.has(c) ? c : latest();
  const mine = all.filter((r) => r.id === course.value);
  const facs = [...new Set(mine.map((r) => facultyOf(r.s.department)))].sort();
  faculty.replaceChildren(new Option('All faculties', ''), ...facs.map((x) => new Option(x, x)));
  faculty.value = facs.includes(f) ? f : '';
  const depts = [...new Set(mine.filter((r) => !faculty.value || facultyOf(r.s.department) === faculty.value).map((r) => r.s.department || 'Not set'))].sort();
  department.replaceChildren(new Option('All departments', ''), ...depts.map((x) => new Option(x, x)));
  department.value = depts.includes(d) ? d : '';
}

/* ---------- Drawing ---------- */

const clock = '<svg viewBox="0 0 24 24" class="size-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const tone: Record<string, string> = { Pass: 'bg-[#dff5e8] text-[#14804a]', Fail: 'bg-[#fde3e6] text-[#d63d4d]', 'Theory pending': 'bg-sun/60' };
/** A line that ends in … when it is too long. The full text stays in the page, so copying it gives the whole value. */
const clip = (el: HTMLElement, width = 'max-w-[10rem]') => {
  el.className += ` block truncate ${width}`;
  el.title = el.textContent ?? '';
  return el;
};
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

/** One table cell. On phones the label shows beside the value. */
function cell(label: string, ...content: HTMLElement[]) {
  const td = make('td', 'px-3 py-3 align-top max-md:flex max-md:items-start max-md:justify-between max-md:gap-4 max-md:px-0 max-md:py-1.5');
  const box = make('div', 'max-md:text-right');
  box.append(...content);
  td.append(make('span', 'shrink-0 pt-0.5 text-xs text-muted md:hidden', label), box);
  return td;
}

function pager(rows: number) {
  const pages = Math.max(1, Math.ceil(rows / perPage));
  page = Math.min(page, pages);
  document.querySelectorAll<HTMLElement>('[data-pager]').forEach((el) => {
    const btn = (text: string, to: number, label: string) => {
      const b = make('button', 'size-8 cursor-pointer rounded-lg border border-line disabled:cursor-default disabled:opacity-40', text);
      b.type = 'button';
      b.disabled = to === page || to < 1 || to > pages;
      b.setAttribute('aria-label', label);
      b.addEventListener('click', () => { page = to; render(); });
      return b;
    };
    const size = Object.assign(document.createElement('select'), { className: 'field !w-auto !py-1.5' });
    size.setAttribute('aria-label', 'Rows per page');
    size.append(...[10, 20, 50, 100].map((n) => new Option(`${n} per page`, String(n), false, n === perPage)));
    size.addEventListener('change', () => { perPage = Number(size.value); page = 1; render(); });
    el.replaceChildren(size, btn('«', 1, 'First page'), btn('‹', page - 1, 'Previous page'), make('span', 'px-1 text-muted', `${page} of ${pages}`), btn('›', page + 1, 'Next page'), btn('»', pages, 'Last page'));
  });
}

function render() {
  const base = narrowed();
  const rows = visible();
  const counts = (v: string) => (v ? base.filter((r) => r.result === v).length : base.length);

  $('[data-courses]').replaceChildren(...[...ctx].map(([id, x]) => {
    const on = id === course.value;
    const b = make('button', `shrink-0 cursor-pointer rounded-full border px-4 py-1.5 text-sm ${on ? 'border-ink bg-ink text-white' : 'border-line bg-white hover:bg-mist'}`, `${x.exam.code} (${x.subs.length})`);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(on));
    b.title = x.exam.title;
    b.addEventListener('click', () => { if (id === course.value) return; course.value = id; switchCourse(); });
    return b;
  }));
  $('[data-views]').replaceChildren(...['', 'Pass', 'Fail', 'Theory pending'].flatMap((v, i) => {
    const b = make('button', `cursor-pointer rounded-lg px-2 py-1 ${view === v ? 'bg-mist font-semibold' : 'text-royal'}`, `${v === 'Theory pending' ? 'Unmarked' : v || 'All'} (${counts(v)})`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(view === v));
    b.addEventListener('click', () => { view = v; page = 1; render(); });
    return [make('li', '', '').appendChild(b).parentElement!, ...(i < 3 ? [make('li', 'py-1 text-line', '|')] : [])];
  }));

  const done = rows.filter((r) => !r.pending);
  $('[data-stat="submitted"]').textContent = String(rows.length);
  $('[data-stat="average"]').textContent = done.length ? `${round(done.reduce((n, r) => n + r.percent, 0) / done.length)}%` : '—';
  $('[data-stat="pass"]').textContent = done.length ? `${Math.round((done.filter((r) => r.result === 'Pass').length / done.length) * 100)}%` : '—';
  $('[data-stat="highest"]').textContent = done.length ? `${round(Math.max(...done.map((r) => r.percent)))}%` : '—';

  document.querySelectorAll<HTMLElement>('[data-th]').forEach((th) => {
    const on = th.dataset.th === sort.by;
    th.setAttribute('aria-sort', on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
    th.querySelector('[data-arrow]')!.textContent = on ? (sort.dir === 1 ? '▲' : '▼') : '';
  });

  const slice = rows.slice((Math.min(page, Math.max(1, Math.ceil(rows.length / perPage))) - 1) * perPage, page * perPage);
  $('[data-rows]').replaceChildren(...slice.map((r) => {
    const tr = make('tr', 'border-b border-line last:border-0 hover:bg-mist/60 max-md:mb-2 max-md:block max-md:rounded-xl max-md:border max-md:p-3');
    const check = Object.assign(make('input', 'size-4 accent-royal'), { type: 'checkbox', checked: selected.has(r.rid) });
    check.setAttribute('aria-label', `Select ${r.s.name}`);
    check.addEventListener('change', () => { check.checked ? selected.add(r.rid) : selected.delete(r.rid); bar(); });
    const pick = make('td', 'px-3 py-3 align-top max-md:absolute max-md:right-3 max-md:top-3 max-md:p-0');
    pick.append(check);

    const who = make('div');
    who.append(clip(make('p', 'font-semibold', r.s.name), 'max-w-[12rem]'));
    const tags = make('div', 'mt-1 flex flex-wrap gap-1 max-md:justify-end');
    if (r.s.carryover) tags.append(make('span', 'rounded-full bg-sky/30 px-2 py-0.5 text-xs', 'Carryover'));
    for (const f of r.s.flags) tags.append(make('span', 'rounded-full border border-[#d63d4d] px-2 py-0.5 text-xs text-[#d63d4d]', f));
    if (tags.children.length) who.append(tags);
    const numbers = make('div');
    if (r.s.matric) numbers.append(clip(make('p', '', `Matric ${r.s.matric}`)));
    if (r.s.reg) numbers.append(clip(make('p', r.s.matric ? 'text-muted' : '', `Reg. ${r.s.reg}`)));
    const courseBox = make('div');
    courseBox.append(clip(make('p', 'font-semibold', r.c.exam.code)), clip(make('p', 'text-xs text-muted', r.c.exam.title), 'max-w-[11rem]'));
    const dept = make('div');
    dept.append(clip(make('p', '', r.s.department || 'Not set'), 'max-w-[9rem]'), clip(make('p', 'text-xs text-muted', facultyOf(r.s.department)), 'max-w-[9rem]'));
    const score = make('div');
    score.append(make('p', 'font-semibold tabular-nums', `${round(r.total)} / ${r.c.max}`), make('p', 'text-xs text-muted', `${round(r.percent)}%`));
    const result = make('span', `inline-flex items-center justify-center rounded-full px-2.5 py-0.5 text-xs ${tone[r.result]}`, r.pending ? '' : r.result);
    if (r.pending) {
      result.innerHTML = clock;
      result.title = 'Theory answers still need marking';
      result.setAttribute('role', 'img');
      result.setAttribute('aria-label', 'Theory answers still need marking');
    }

    const edit = make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-white', 'Edit');
    const del = make('button', 'cursor-pointer rounded-lg px-3 py-1.5 text-sm text-[#d63d4d] hover:bg-white', 'Delete');
    edit.type = del.type = 'button';
    edit.setAttribute('aria-label', `Edit result for ${r.s.name}`);
    del.setAttribute('aria-label', `Delete result for ${r.s.name}`);
    edit.addEventListener('click', () => openEdit(r));
    del.addEventListener('click', () => remove([r]));
    const actions = make('td', 'flex justify-end gap-1 px-3 py-3 align-top max-md:mt-2 max-md:justify-start max-md:px-0 max-md:pb-0');
    actions.append(edit, del);

    const first = cell('Student', who);
    first.className += ' max-md:pr-8';
    tr.className += ' max-md:relative';
    tr.append(pick, first, cell('Number', numbers), cell('Course', courseBox), cell('Department', dept), cell('Level', make('span', '', r.s.level || '—')), cell('Score', score), cell('Result', result), actions);
    return tr;
  }));

  const active = [faculty, department, level, group].filter((c) => c.value).length + (search.value.trim() ? 1 : 0) + (view ? 1 : 0);
  $('[data-active]').hidden = !active;
  $('[data-active]').textContent = `${active} active`;
  $('[data-reset]').hidden = !active;
  $('[data-none]').hidden = rows.length > 0;
  $('[data-count]').textContent = `${rows.length} ${rows.length === 1 ? 'result' : 'results'}`;
  pager(rows.length);
  $<HTMLInputElement>('[data-all]').checked = slice.length > 0 && slice.every((r) => selected.has(r.rid));
  bar();
  markingVisible();
  fixPanel();
}

function bar() {
  $('[data-selected]').textContent = selected.size ? `${selected.size} selected` : '';
}

/* ---------- Download ---------- */

function download(rows: Row[], name: string) {
  const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const head = ['Matric number', 'Registration number', 'Full name', 'Faculty', 'Department', 'Level', 'Carryover', 'Course', 'Objective', 'Theory', 'Adjustment', 'Total', 'Out of', 'Percent', 'Result', 'Warnings', 'Submitted'];
  const body = rows.map((r) => [
    r.s.matric, r.s.reg, r.s.name, facultyOf(r.s.department), r.s.department, r.s.level, r.s.carryover ? 'Yes' : 'No', r.c.exam.code,
    r.objective, r.theory, r.adj, round(r.total), r.c.max, round(r.percent), r.pending ? 'Theory not marked yet' : r.result, r.s.flags.join('; '), new Date(r.s.at).toLocaleString(),
  ]);
  const blob = new Blob(['﻿' + [head, ...body].map((x) => x.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${name.replace(/\s+/g, '-').toLowerCase()}.csv` });
  link.click();
  URL.revokeObjectURL(link.href);
}

const fileName = () => ['results', ...[course.value && ctx.get(course.value)!.exam.code, faculty.value, department.value, level.value && `${level.value}L`].filter(Boolean)].join('-');

/* ---------- Delete ---------- */

async function remove(rows: Row[]) {
  const one = rows.length === 1;
  if (!confirm(one ? `Delete the result for ${rows[0].s.name} (${rows[0].c.exam.code})? Their answers are removed and this cannot be undone.` : `Delete ${rows.length} results? Their answers are removed and this cannot be undone.`)) return;
  for (const r of rows.filter((x) => x.c.server)) {
    try { await api('DELETE', `/v1/exams/${r.id}/attempts/${attemptId(r.s)}`); } catch (e) { return saveFail(e); }
  }
  for (const r of rows) {
    r.c.subs = r.c.subs.filter((s) => keyOf(s) !== r.key);
    delete r.c.marks[r.key];
    selected.delete(r.rid);
  }
  for (const id of new Set(rows.map((r) => r.id))) {
    const c = ctx.get(id)!;
    if (!c.server) { set(subsKey(id), c.subs); set(marksKey(id), c.marks); }
    if (!c.subs.length) ctx.delete(id);
  }
  refreshAll();
}

/* ---------- Edit ---------- */

const dialog = $<HTMLDialogElement>('[data-edit]');
const editForm = $<HTMLFormElement>('[data-edit-form]');
let editing: Row | null = null;

function openEdit(r: Row) {
  editing = r;
  $('[data-edit-course]').textContent = `${r.c.exam.code} · ${r.c.exam.title}`;
  editForm.name.value = r.s.name;
  editForm.matric.value = r.s.matric;
  editForm.reg.value = r.s.reg;
  editForm.matric.readOnly = editForm.reg.readOnly = !!r.c.server; // the number is how the server knows the student
  const known = departments.includes(r.s.department) ? departments : [r.s.department, ...departments].filter(Boolean);
  editForm.department.replaceChildren(...known.map((d: string) => new Option(d, d)));
  editForm.department.value = r.s.department;
  editForm.level.value = r.s.level;
  editForm.carryover.checked = r.s.carryover;
  editForm.adjust.value = r.adj ? String(r.adj) : '';
  $('[data-edit-error]').textContent = '';
  const box = $('[data-edit-marks]');
  box.replaceChildren(...r.c.items.flatMap((q, i) => {
    if (q.type !== 'theory' || !r.s.answers[i]) return [];
    const input = Object.assign(make('input', 'field mt-1'), { type: 'number', min: '0', max: String(q.marks), step: '0.5', name: `mark-${i}`, value: String(r.c.marks[r.key]?.[i] ?? '') });
    const label = make('label', 'text-sm', `Question ${i + 1} theory (out of ${q.marks})`);
    label.append(input);
    const box = make('div', 'space-y-1');
    box.append(label);
    if (q.format !== 'photo' && r.c.exam.aiMarking) {
      const why = make('p', 'text-xs text-muted');
      why.setAttribute('role', 'status');
      if (!r.c.server) {
        why.textContent = 'AI suggestions work for exams saved on the server.';
      } else if (!aiReady) {
        why.append('AI can suggest a mark. ', Object.assign(make('a', 'text-royal underline', 'Set it up in Settings'), { href: '/settings' }), '.');
      } else {
        const ask = Object.assign(make('button', 'cursor-pointer rounded-lg border border-line px-2.5 py-1 text-xs hover:bg-mist', 'Suggest a mark with AI'), { type: 'button' });
        ask.addEventListener('click', async () => {
          ask.disabled = true;
          why.textContent = 'Reading the answer…';
          try {
            const sid = attemptId(r.s), qid = r.c.qids![i];
            await queueSuggestions(r.id, qid, [sid]);
            const done = await waitForSuggestions(r.id, qid);
            const mine = done.items.find((x) => x.attemptId === sid);
            if (!mine) why.textContent = done.problems[0] ?? 'The AI could not read this answer.';
            else if (mine.flagged) why.textContent = `This answer tries to steer the marker (${mine.flagReason}). Read it and give your own mark.`;
            else { input.value = String(mine.mark); why.textContent = `${aiWords(mine)} You decide: change it if you disagree, then save.`; }
          } catch (e) {
            why.textContent = e instanceof Error ? e.message : 'The AI could not read this answer.';
          }
          ask.disabled = false;
        });
        box.append(ask);
      }
      box.append(why);
    }
    return [box];
  }));
  if (!box.children.length) box.append(make('p', 'text-sm text-muted', 'This student has no theory answers to mark.'));
  dialog.showModal();
}

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editing) return;
  const r = editing;
  const error = $('[data-edit-error]');
  const name = editForm.name.value.trim().replace(/\s+/g, ' ');
  const matric = normId(editForm.matric.value);
  const reg = normId(editForm.reg.value);
  const next = matric || reg;
  if (!name || !next) return void (error.textContent = 'Enter the full name and at least one number.');
  if (!r.c.server && r.c.subs.some((s) => s !== r.s && (s.matric === next || s.reg === next || (matric && s.matric === matric) || (reg && s.reg === reg)))) {
    return void (error.textContent = 'Another result for this course already uses that number.');
  }

  const mine: Record<string, number> = { ...(r.c.marks[r.key] ?? {}) };
  r.c.items.forEach((q, i) => {
    const input = editForm.elements.namedItem(`mark-${i}`) as HTMLInputElement | null;
    if (!input) return;
    if (input.value === '') delete mine[i];
    else mine[i] = Math.min(q.marks, Math.max(0, Number(input.value) || 0));
  });
  const adjust = Number(editForm.adjust.value) || 0;
  if (adjust) mine.adj = adjust;
  else delete mine.adj;

  if (r.c.server) {
    const sid = attemptId(r.s);
    try {
      await api('PATCH', `/v1/exams/${r.id}/attempts/${sid}`, { name, department: editForm.department.value, level: editForm.level.value, carryover: editForm.carryover.checked });
      await api('PUT', `/v1/exams/${r.id}/attempts/${sid}/adjustment`, { value: adjust });
      const changed = r.c.items.flatMap((q, i) => (q.type === 'theory' && mine[i] !== r.c.marks[r.key]?.[i] ? [{ attemptId: sid, questionId: r.c.qids![i], mark: mine[i] ?? null }] : []));
      if (changed.length) await api('PUT', `/v1/exams/${r.id}/marks`, { marks: changed });
    } catch (err) { return void (error.textContent = err instanceof Error ? err.message : 'The server did not save the change.'); }
    Object.assign(r.s, { name, department: editForm.department.value, level: editForm.level.value, carryover: editForm.carryover.checked });
    r.c.marks[r.key] = mine;
  } else {
    Object.assign(r.s, { name, matric, reg, department: editForm.department.value, level: editForm.level.value, carryover: editForm.carryover.checked });
    delete r.c.marks[r.key];
    r.c.marks[next] = mine;
    if (!set(subsKey(r.id), r.c.subs) || !set(marksKey(r.id), r.c.marks)) return void (error.textContent = 'This browser would not save the change.');
  }
  selected.delete(r.rid);
  dialog.close();
  refreshAll();
});
document.querySelectorAll('[data-edit-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));

/* ---------- Theory marking panel ---------- */

let markCtx: { id: string; c: Ctx } | null = null;

function markingVisible() {
  const panel = $('[data-marking]');
  const c = course.value ? ctx.get(course.value) : undefined;
  const theory = c ? c.items.map((q, i) => ({ q, i })).filter(({ q }) => q.type === 'theory') : [];
  panel.hidden = !c || !theory.length;
  if (panel.hidden || markCtx?.id === course.value) return;
  markCtx = { id: course.value, c: c! };
  $<HTMLSelectElement>('[data-question]').replaceChildren(...theory.map(({ q, i }, n) => new Option(`Question ${i + 1}: ${(q.text || 'Picture question').slice(0, 60)}`, String(i), n === 0)));
  markingList();
}

function markingList() {
  if (!markCtx) return;
  const { id, c } = markCtx;
  const q = Number($<HTMLSelectElement>('[data-question]').value);
  const item = c.items[q];
  const rubric = parseRubric(item.rubric);
  const blind = $<HTMLInputElement>('[data-blind]').checked;
  const useAi = !!c.exam.aiMarking && item.format !== 'photo';
  const aiHere = useAi && !!c.server && !!aiReady;
  const qid = c.qids?.[q] ?? '';
  const sugs = new Map<string, Suggestion>();
  const shows = new Map<string, () => void>();
  $('[data-points]').textContent = item.answer || 'No marking points were set.';
  const bulk = $<HTMLButtonElement>('[data-ai-all]');
  bulk.hidden = !useAi;
  const note = $('[data-ai-note]');
  note.textContent = !useAi ? '' : !c.server ? 'AI suggestions work for exams saved on the server.' : aiReady === false ? 'AI is on for this exam, but there is no key yet. Add one in Settings.' : '';
  if (aiHere) readSug();
  const pending: { s: Submission; apply: (v: number, why: string) => void }[] = [];

  $('[data-answers]').replaceChildren(...c.subs.filter((s) => s.answers[q]).map((s, n) => {
    const li = make('li', 'border-b border-line py-3 last:border-0');
    const input = Object.assign(make('input', 'field !w-24'), { type: 'number', min: '0', max: String(item.marks), step: '0.5', value: String(c.marks[keyOf(s)]?.[q] ?? '') });
    input.setAttribute('aria-label', `Mark for ${blind ? `student ${n + 1}` : s.name}, out of ${item.marks}`);
    input.addEventListener('input', () => {
      const mine = { ...(c.marks[keyOf(s)] ?? {}) };
      if (input.value === '') delete mine[q];
      else mine[q] = Math.min(item.marks, Math.max(0, Number(input.value) || 0));
      if (input.value !== '') input.value = String(mine[q]); // show the mark that was kept
      c.marks[keyOf(s)] = mine;
      if (c.server) sendMark(c, id, s, q, input.value === '' ? null : mine[q]);
      else set(marksKey(id), c.marks);
      rebuild();
      render();
    });
    const head = make('div', 'flex flex-wrap items-center justify-between gap-2');
    const label = make('label', 'flex items-center gap-2 text-sm', `Mark out of ${item.marks}`);
    label.append(input);
    head.append(make('span', 'font-semibold', blind ? `Student ${n + 1}` : `${s.name} · ${s.matric || s.reg}`), label);
    li.append(head);
    const a = s.answers[q];
    if (a.startsWith('data:image') || isRef(a)) {
      const pic = Object.assign(make('img', 'mt-2 max-h-72 rounded-xl border border-line'), { alt: blind ? `Answer by student ${n + 1}` : `Answer by ${s.name}` });
      void showPicture(pic, a);
      li.append(pic);
    } else li.append(make('p', 'mt-2 whitespace-pre-wrap text-sm', a));

    if (rubric.length) {
      const box = make('div', 'mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm');
      const ticks = rubric.map((r) => {
        const l = make('label', 'flex cursor-pointer items-center gap-1.5');
        const cb = Object.assign(make('input', 'size-4 accent-royal'), { type: 'checkbox' });
        cb.addEventListener('change', () => {
          const sum = rubric.reduce((tot, x, k) => tot + (ticks[k].checked ? x.max : 0), 0);
          input.value = String(Math.min(item.marks, sum));
          input.dispatchEvent(new Event('input'));
        });
        l.append(cb, `${r.label} (${r.max})`);
        box.append(l);
        return cb;
      });
      li.append(box);
    }

    const why = make('p', 'mt-1 text-xs text-muted empty:hidden');
    why.setAttribute('role', 'status');
    const apply = (v: number, reason: string) => { input.value = String(v); input.dispatchEvent(new Event('input')); why.textContent = reason; };
    if (aiHere) {
      const sid = attemptId(s);
      const ask = Object.assign(make('button', 'mt-2 cursor-pointer rounded-lg border border-line px-2.5 py-1 text-xs hover:bg-mist', 'Suggest a mark with AI'), { type: 'button' });
      const use = Object.assign(make('button', 'ml-2 mt-2 cursor-pointer rounded-lg bg-royal px-2.5 py-1 text-xs text-white', ''), { type: 'button', hidden: true });
      const show = () => {
        const x = sugs.get(sid);
        use.hidden = true;
        if (!x) return;
        if (x.flagged) { why.textContent = `Flagged: this answer ${x.flagReason}. Read it and give your own mark.`; return; }
        if (x.status === 'accepted' && input.value !== '') { why.textContent = aiWords(x); return; }
        why.textContent = aiWords(x);
        use.textContent = `Use ${x.mark}`;
        use.hidden = false;
      };
      shows.set(sid, show);
      use.addEventListener('click', () => { const x = sugs.get(sid)!; apply(x.mark, `${aiWords(x)} Change it if you disagree.`); use.hidden = true; });
      ask.addEventListener('click', async () => {
        ask.disabled = true;
        why.textContent = 'Reading the answer…';
        try {
          await queueSuggestions(id, qid, [sid]);
          const done = await waitForSuggestions(id, qid);
          done.items.forEach((x) => sugs.set(x.attemptId, x));
          if (sugs.has(sid)) show(); else why.textContent = done.problems[0] ?? 'The AI could not read this answer.';
        } catch (e) { why.textContent = e instanceof Error ? e.message : 'The AI could not read this answer.'; }
        ask.disabled = false;
      });
      li.append(ask, use);
      if (input.value === '') pending.push({ s, apply });
    }
    li.append(why);
    return li;
  }));

  /** Suggestions the server already made (for example before a refresh) come back on the page. */
  async function readSug() {
    try {
      const r = await waitForSuggestions(id, qid, undefined, 0);
      r.items.forEach((x) => sugs.set(x.attemptId, x));
      shows.forEach((f) => f());
    } catch { /* the list still works without them */ }
  }

  bulk.onclick = async () => {
    if (!c.server) { note.textContent = 'AI suggestions work for exams saved on the server.'; return; }
    if (!aiReady) { note.textContent = 'Add an AI key in Settings first.'; return; }
    if (!pending.length) { note.textContent = 'Every answer for this question already has a mark.'; return; }
    if (!confirm(`Send ${pending.length} unmarked answer${pending.length === 1 ? '' : 's'} to your AI provider? Names are not sent. Nothing becomes a mark until you press "Use".`)) return;
    bulk.disabled = true;
    try {
      await queueSuggestions(id, qid, pending.map((p) => attemptId(p.s)));
      const done = await waitForSuggestions(id, qid, (r) => { note.textContent = r.waiting ? `${r.waiting} answer${r.waiting === 1 ? '' : 's'} still being read…` : ''; });
      done.items.forEach((x) => sugs.set(x.attemptId, x));
      shows.forEach((f) => f());
      const flagged = done.items.filter((x) => x.flagged).length;
      note.textContent = `${done.items.length} suggestion${done.items.length === 1 ? '' : 's'} ready. Press "Use" on each, or accept them all below.${flagged ? ` ${flagged} answer${flagged === 1 ? ' was' : 's were'} flagged for you to mark yourself.` : ''}${done.stopped ? ` ${done.stopped} stopped: ${done.problems[0] ?? 'try again.'}` : ''}`;
      if (done.items.some((x) => !x.flagged)) {
        const all = Object.assign(make('button', 'ml-2 cursor-pointer rounded-lg bg-royal px-2.5 py-1 text-xs text-white', 'Use all suggestions'), { type: 'button' });
        all.addEventListener('click', () => { pending.forEach((p) => { const x = sugs.get(attemptId(p.s)); if (x && !x.flagged) p.apply(x.mark, `${aiWords(x)} Change it if you disagree.`); }); all.remove(); });
        note.append(all);
      }
    } catch (e) { note.textContent = e instanceof Error ? e.message : 'Stopped because of an error.'; }
    bulk.disabled = false;
  };
}

/* ---------- Fix a question ---------- */

function fixPanel() {
  const panel = $('[data-fix]');
  const c = course.value ? ctx.get(course.value) : undefined;
  const objective = c ? c.items.map((q, i) => ({ q, i })).filter(({ q }) => q.type !== 'theory') : [];
  panel.hidden = !c || !objective.length;
  if (panel.hidden) return;
  const sel = $<HTMLSelectElement>('[data-fix-q]');
  const keep = sel.value;
  sel.replaceChildren(...objective.map(({ q, i }) => new Option(`Question ${i + 1}: ${(q.text || 'Picture question').slice(0, 60)}`, String(i))));
  if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
  fixOptions();
  $('[data-fix-log]').replaceChildren(...c!.fixes.map((f) => make('li', 'py-2', `${new Date(f.at).toLocaleString()}: Question ${f.q + 1}, ${f.mode === 'bonus' ? 'full marks to everyone' : `also accept ${String.fromCharCode(65 + (f.also ?? 0))}`}${f.note ? `. ${f.note}` : ''}`)));
}

function fixOptions() {
  const c = ctx.get(course.value);
  if (!c) return;
  const item = c.items[Number($<HTMLSelectElement>('[data-fix-q]').value)];
  const also = $<HTMLSelectElement>('[data-fix-also]');
  also.replaceChildren(...(item?.options ?? []).flatMap((o, n) => (o && n !== item.correct ? [new Option(`${String.fromCharCode(65 + n)}: ${o}`, String(n))] : [])));
  $('[data-fix-also-row]').hidden = $<HTMLSelectElement>('[data-fix-mode]').value !== 'also';
}

$('[data-fix-q]').addEventListener('change', fixOptions);
$('[data-fix-mode]').addEventListener('change', fixOptions);
$('[data-fix-form]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = ctx.get(course.value);
  if (!c) return;
  const mode = $<HTMLSelectElement>('[data-fix-mode]').value as Fix['mode'];
  const also = Number($<HTMLSelectElement>('[data-fix-also]').value);
  const msg = $('[data-fix-msg]');
  if (mode === 'also' && Number.isNaN(also)) return void (msg.textContent = 'This question has no other option to accept.');
  const qn = Number($<HTMLSelectElement>('[data-fix-q]').value);
  if (!confirm(mode === 'bonus' ? `Give every student full marks for question ${qn + 1}?` : `Also accept option ${String.fromCharCode(65 + also)} for question ${qn + 1}?`)) return;
  const note = $<HTMLInputElement>('[data-fix-note]').value.trim();
  if (c.server) {
    try { await api('POST', `/v1/exams/${course.value}/fixes`, { questionId: c.qids![qn], mode, also: mode === 'also' ? also : undefined, note }); } catch (err) { return void (msg.textContent = err instanceof Error ? err.message : 'The server did not save the fix.'); }
  }
  c.fixes.push({ q: qn, mode, also: mode === 'also' ? also : undefined, note, at: Date.now() });
  if (!c.server) set(fixesKey(course.value), c.fixes);
  $<HTMLInputElement>('[data-fix-note]').value = '';
  rebuild();
  render();
  fixPanel();
  msg.textContent = `Done. ${c.subs.length} score${c.subs.length === 1 ? '' : 's'} recalculated.`;
});

/* ---------- Check a receipt ---------- */

$('[data-receipt-form]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $<HTMLInputElement>('[data-receipt-code]').value.trim().toUpperCase();
  const out = $('[data-receipt-result]');
  for (const [id, c] of ctx) {
    if (c.server) {
      if (!/^[0-9A-F]{4}-[0-9A-F]{4}$/.test(code)) continue;
      try {
        const r = await api<any>('GET', `/v1/exams/${id}/receipt/${code}`);
        if (r.found) {
          out.className = 'mt-2 rounded-xl bg-[#dff5e8] p-3 text-sm';
          out.textContent = `Valid. ${r.name} (${r.matric || r.reg}) submitted ${c.exam.code} at ${new Date(r.submittedAt).toLocaleString()}.`;
          return;
        }
      } catch { /* try the others */ }
      continue;
    }
    const s = c.subs.find((x) => receiptCode(id, keyOf(x), x.at, x.answers) === code);
    if (s) {
      out.className = 'mt-2 rounded-xl bg-[#dff5e8] p-3 text-sm';
      out.textContent = `Valid. ${s.name} (${s.matric || s.reg}) submitted ${c.exam.code} at ${new Date(s.at).toLocaleString()}, with ${Object.keys(s.answers).length} of ${c.items.length} questions answered.`;
      return;
    }
  }
  out.className = 'mt-2 rounded-xl bg-[#fdecee] p-3 text-sm text-[#d63d4d]';
  out.textContent = code ? 'No submission matches this code. Check it, or ask the student for another screenshot.' : 'Type the code first.';
});

/* ---------- Start ---------- */

function refreshAll() {
  markCtx = null;
  rebuild();
  $('[data-empty]').hidden = all.length > 0;
  $('[data-main]').hidden = all.length === 0;
  $('[data-download]').hidden = all.length === 0;
  fillOptions();
  render();
}

if (ctx.size) {
  const wanted = new URLSearchParams(location.search).get('id') ?? '';
  rebuild();
  fillOptions();
  course.value = ctx.has(wanted) ? wanted : latest();
  fillOptions();
  $('[data-empty]').hidden = true;
  $('[data-main]').hidden = false;

  course.addEventListener('input', switchCourse);
  for (const c of [department, level, group, search]) c.addEventListener('input', () => { page = 1; render(); });
  faculty.addEventListener('input', () => { fillOptions(); page = 1; render(); });
  document.querySelectorAll<HTMLElement>('[data-sort]').forEach((b) => b.addEventListener('click', () => {
    const by = b.dataset.sort!;
    sort = { by, dir: sort.by === by ? -sort.dir : 1 };
    render();
  }));
  $<HTMLInputElement>('[data-all]').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    for (const r of visible().slice((page - 1) * perPage, page * perPage)) on ? selected.add(r.rid) : selected.delete(r.rid);
    render();
  });
  $('[data-apply]').addEventListener('click', () => {
    const action = $<HTMLSelectElement>('[data-bulk]').value;
    const rows = all.filter((r) => selected.has(r.rid));
    if (!action || !rows.length) return void ($('[data-selected]').textContent = rows.length ? 'Choose an action.' : 'Select some results first.');
    if (action === 'delete') remove(rows);
    else download(rows, 'results-selected');
  });
  $('[data-download]').addEventListener('click', () => download(visible(), fileName()));
  $('[data-question]').addEventListener('change', markingList);
  $('[data-blind]').addEventListener('change', markingList);
  $('[data-reset]').addEventListener('click', () => {
    switchCourse();
  });
  render();
} else {
  $('[data-empty]').hidden = false;
  $('[data-download]').hidden = true;
}
