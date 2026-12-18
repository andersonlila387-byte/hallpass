// The Students page: one table of the lecturer's students.
import './dash-live';
import { STORE_KEY } from '../data/exams';
import { departments, facultyOf } from '../data/departments';
import { get, normId, type Student } from './store';
import { api, ApiError } from './api';
import { bindUpload } from './sheet';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', textContent = '') => Object.assign(document.createElement(tag), { className, textContent });
/** A line that ends in … when it is too long. The full text stays in the page, so copying it gives the whole value. */
const clip = (el: HTMLElement, width = 'max-w-[10rem]') => {
  el.className += ` block truncate ${width}`;
  el.title = el.textContent ?? '';
  return el;
};

type Row = Student & { id: string };
const loadStudents = async (): Promise<Row[]> => (await api<{ students: Row[] }>('GET', '/v1/students')).students;
let students: Row[] = [];
try { students = await loadStudents(); } catch (e) { document.querySelector('[data-empty]')!.textContent = e instanceof ApiError ? e.message : 'Could not load your students.'; }
let view = ''; // '', matric, reg
let sort = { by: 'name', dir: 1 };
let page = 1;
let perPage = 20;
const selected = new Set<Row>();

const facultySelect = $<HTMLSelectElement>('[data-faculty]');
const deptSelect = $<HTMLSelectElement>('[data-department]');
const levelSelect = $<HTMLSelectElement>('[data-level]');
const examSelect = $<HTMLSelectElement>('[data-exam]');
const search = $<HTMLInputElement>('[data-search]');

const exams = () => get<any[]>(STORE_KEY, []);
const onList = (e: any, s: Student) => (e.list ?? []).some((x: Student) => (s.matric && x.matric === s.matric) || (s.reg && x.reg === s.reg));
const examCodes = (s: Student): string[] => exams().filter((e) => onList(e, s)).map((e) => e.code);

/** Faculty, department and exam choices come from the students you actually have. */
function options() {
  const faculty = facultySelect.value, dept = deptSelect.value, exam = examSelect.value;
  const facs = [...new Set(students.map((s) => facultyOf(s.department)))].sort();
  facultySelect.replaceChildren(new Option('All faculties', ''), ...facs.map((f) => new Option(f, f)));
  facultySelect.value = facs.includes(faculty) ? faculty : '';
  const depts = [...new Set(students.filter((s) => !facultySelect.value || facultyOf(s.department) === facultySelect.value).map((s) => s.department || 'Not set'))].sort();
  deptSelect.replaceChildren(new Option('All departments', ''), ...depts.map((d) => new Option(d, d)));
  deptSelect.value = depts.includes(dept) ? dept : '';
  const codes = [...new Set(exams().filter((e) => (e.list ?? []).length).map((e) => e.code as string))].sort();
  examSelect.replaceChildren(new Option('All students', ''), ...codes.map((c) => new Option(`On ${c}`, c)));
  examSelect.value = codes.includes(exam) ? exam : '';
}

const sorters: Record<string, (s: Student) => string | number> = {
  name: (s) => s.name.toLowerCase(),
  number: (s) => s.matric || s.reg,
  department: (s) => s.department,
  faculty: (s) => facultyOf(s.department),
  level: (s) => Number(s.level) || 0,
  exams: (s) => examCodes(s).length,
};

/** Everything except the view tabs, so tab counts follow the other filters. */
function narrowed() {
  const term = search.value.trim().toLowerCase();
  const termId = normId(search.value);
  const chosen = examSelect.value ? exams().filter((e) => e.code === examSelect.value) : [];
  return students.filter((s) =>
    (!facultySelect.value || facultyOf(s.department) === facultySelect.value) &&
    (!deptSelect.value || (s.department || 'Not set') === deptSelect.value) &&
    (!levelSelect.value || s.level === levelSelect.value) &&
    (!examSelect.value || chosen.some((e) => onList(e, s))) &&
    (!term || s.name.toLowerCase().includes(term) || (termId && (s.matric.includes(termId) || s.reg.includes(termId)))));
}

function visible() {
  const rows = narrowed().filter((s) => !view || (view === 'matric' ? s.matric : !s.matric));
  const f = sorters[sort.by];
  return rows.sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : 0) * sort.dir);
}

/** One table cell. On phones the label shows beside the value. */
function cell(label: string, ...content: HTMLElement[]) {
  const td = make('td', 'px-3 py-3 align-top max-md:flex max-md:items-start max-md:justify-between max-md:gap-4 max-md:px-0 max-md:py-1.5');
  const box = make('div', 'max-md:text-right');
  box.append(...content);
  td.append(make('span', 'shrink-0 pt-0.5 text-xs text-muted md:hidden', label), box);
  return td;
}

function pager(total: number) {
  const pages = Math.max(1, Math.ceil(total / perPage));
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
    const size = make('select', 'field !w-auto !py-1.5');
    size.setAttribute('aria-label', 'Rows per page');
    size.append(...[10, 20, 50, 100].map((n) => new Option(`${n} per page`, String(n), false, n === perPage)));
    size.addEventListener('change', () => { perPage = Number(size.value); page = 1; render(); });
    el.replaceChildren(size, btn('«', 1, 'First page'), btn('‹', page - 1, 'Previous page'), make('span', 'px-1 text-muted', `${page} of ${pages}`), btn('›', page + 1, 'Next page'), btn('»', pages, 'Last page'));
  });
}

function render() {
  const base = narrowed();
  const rows = visible();
  const counts = (v: string) => (v ? base.filter((s) => (v === 'matric' ? s.matric : !s.matric)).length : base.length);

  $('[data-stat="total"]').textContent = String(students.length);
  $('[data-stat="faculties"]').textContent = String(new Set(students.map((s) => facultyOf(s.department))).size);
  $('[data-stat="departments"]').textContent = String(new Set(students.map((s) => s.department).filter(Boolean)).size);
  $('[data-stat="showing"]').textContent = String(rows.length);

  $('[data-views]').replaceChildren(...[['', 'All'], ['matric', 'Matric number'], ['reg', 'Registration number only']].flatMap(([v, name], i) => {
    const b = make('button', `cursor-pointer rounded-lg px-2 py-1 ${view === v ? 'bg-mist font-semibold' : 'text-royal'}`, `${name} (${counts(v)})`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(view === v));
    b.addEventListener('click', () => { view = v; page = 1; render(); });
    const li = make('li');
    li.append(b);
    return i < 2 ? [li, make('li', 'py-1 text-line', '|')] : [li];
  }));

  const active = [facultySelect, deptSelect, levelSelect, examSelect].filter((c) => c.value).length + (search.value.trim() ? 1 : 0) + (view ? 1 : 0);
  $('[data-active]').hidden = !active;
  $('[data-active]').textContent = `${active} active`;
  $('[data-reset]').hidden = !active;

  document.querySelectorAll<HTMLElement>('[data-th]').forEach((th) => {
    const on = th.dataset.th === sort.by;
    th.setAttribute('aria-sort', on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
    th.querySelector('[data-arrow]')!.textContent = on ? (sort.dir === 1 ? '▲' : '▼') : '';
  });

  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const slice = rows.slice((Math.min(page, pages) - 1) * perPage, Math.min(page, pages) * perPage);
  $('[data-rows]').replaceChildren(...slice.map((s) => {
    const tr = make('tr', 'border-b border-line last:border-0 hover:bg-mist/60 max-md:relative max-md:mb-2 max-md:block max-md:rounded-xl max-md:border max-md:p-3');
    const check = Object.assign(make('input', 'size-4 accent-royal'), { type: 'checkbox', checked: selected.has(s) });
    check.setAttribute('aria-label', `Select ${s.name}`);
    check.addEventListener('change', () => { check.checked ? selected.add(s) : selected.delete(s); bar(); });
    const pick = make('td', 'px-3 py-3 align-top max-md:absolute max-md:right-3 max-md:top-3 max-md:p-0');
    pick.append(check);

    const numbers = make('div');
    if (s.matric) numbers.append(clip(make('p', '', `Matric ${s.matric}`)));
    if (s.reg) numbers.append(clip(make('p', s.matric ? 'text-muted' : '', `Reg. ${s.reg}`)));
    const codes = examCodes(s);
    const examBox = make('div', 'flex flex-wrap gap-1 max-md:justify-end');
    codes.slice(0, 2).forEach((c) => examBox.append(make('span', 'rounded-full border border-line px-2 py-0.5 text-xs', c)));
    if (codes.length > 2) examBox.append(make('span', 'rounded-full bg-mist px-2 py-0.5 text-xs', `+${codes.length - 2}`));
    if (!codes.length) examBox.append(make('span', 'text-muted', '—'));

    const edit = make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-white', 'Edit');
    const del = make('button', 'cursor-pointer rounded-lg px-3 py-1.5 text-sm text-[#d63d4d] hover:bg-white', 'Remove');
    edit.type = del.type = 'button';
    edit.setAttribute('aria-label', `Edit ${s.name}`);
    del.setAttribute('aria-label', `Remove ${s.name}`);
    edit.addEventListener('click', () => openEdit(s));
    del.addEventListener('click', () => remove([s]));
    const actions = make('td', 'flex justify-end gap-1 px-3 py-3 align-top max-md:mt-2 max-md:justify-start max-md:px-0 max-md:pb-0');
    actions.append(edit, del);

    const first = cell('Student', clip(make('p', 'font-semibold', s.name), 'max-w-[12rem]'));
    first.className += ' max-md:pr-8';
    tr.append(
      pick, first, cell('Number', numbers),
      cell('Department', clip(make('p', '', s.department || 'Not set'), 'max-w-[10rem]')),
      cell('Faculty', clip(make('p', 'text-muted', facultyOf(s.department)), 'max-w-[10rem]')),
      cell('Level', make('span', '', s.level ? `${s.level}` : '—')),
      cell('Exams', examBox), actions,
    );
    return tr;
  }));

  const empty = $('[data-empty]');
  empty.hidden = rows.length > 0;
  empty.textContent = students.length ? 'No students match these filters.' : 'No students yet. Upload a list or add a student. Lists you publish with an exam appear here too.';
  $('[data-count]').textContent = `${rows.length} ${rows.length === 1 ? 'student' : 'students'}`;
  pager(rows.length);
  $<HTMLInputElement>('[data-all]').checked = slice.length > 0 && slice.every((s) => selected.has(s));
  bar();
}

function bar() {
  $('[data-selected]').textContent = selected.size ? `${selected.size} selected` : '';
}

function refresh(note = '') {
  $('[data-add-note]').textContent = note;
  options();
  render();
}

/* ---------- Download ---------- */

// A spreadsheet opens this straight into Excel. Quotes keep commas inside names safe.
function download(list: Student[], name: string) {
  const cell = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const rows = [['Matric number', 'Registration number', 'Full name', 'Faculty', 'Department', 'Level', 'Exams']].concat(
    list.map((s) => [s.matric, s.reg, s.name, facultyOf(s.department), s.department, s.level, examCodes(s).join(' ')]));
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${name}.csv` });
  link.click();
  URL.revokeObjectURL(link.href);
}

/* ---------- Remove ---------- */

async function remove(list: Row[]) {
  const one = list.length === 1;
  if (!confirm(one ? `Remove ${list[0].name} from your students? They stay on any exam list you already published.` : `Remove ${list.length} students? They stay on any exam list you already published.`)) return;
  try { await api('POST', '/v1/students/delete', { ids: list.map((s) => s.id) }); } catch (e) { return void ($('[data-add-note]').textContent = e instanceof ApiError ? e.message : 'Could not remove.'); }
  students = await loadStudents();
  selected.clear();
  refresh();
}

/* ---------- Edit ---------- */

const dialog = $<HTMLDialogElement>('[data-edit]');
const form = $<HTMLFormElement>('[data-edit-form]');
let editing: Row | null = null;

function openEdit(s: Row) {
  editing = s;
  form.name.value = s.name;
  form.matric.value = s.matric;
  form.reg.value = s.reg;
  const known = !s.department || departments.includes(s.department) ? departments : [s.department, ...departments];
  form.department.replaceChildren(new Option('Not set', ''), ...known.map((d: string) => new Option(d, d)));
  form.department.value = s.department;
  form.level.value = s.level;
  $('[data-edit-error]').textContent = '';
  dialog.showModal();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editing) return;
  const s = editing;
  const error = $('[data-edit-error]');
  const name = form.name.value.trim().replace(/\s+/g, ' ');
  const matric = normId(form.matric.value);
  const reg = normId(form.reg.value);
  if (!name || !(matric || reg)) return void (error.textContent = 'Enter the full name and at least one number.');
  try { await api('PATCH', `/v1/students/${s.id}`, { name, matric, reg, department: form.department.value, level: form.level.value }); }
  catch (x) { return void (error.textContent = x instanceof ApiError ? x.message : 'Could not save the change.'); }
  students = await loadStudents();
  selected.clear();
  dialog.close();
  refresh();
});
document.querySelectorAll('[data-edit-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));

/* ---------- Adding ---------- */

async function merge(found: Student[], skipped = 0) {
  let added = 0, updated = 0;
  try {
    for (let i = 0; i < found.length; i += 2000) {
      const r = await api<{ added: number; updated: number; skipped: number }>('POST', '/v1/students/bulk', { students: found.slice(i, i + 2000) });
      added += r.added; updated += r.updated; skipped += r.skipped;
    }
    students = await loadStudents();
  } catch (e) { return void ($('[data-add-note]').textContent = e instanceof ApiError ? e.message : 'Could not save the students.'); }
  selected.clear();
  const parts = [`${added} added`, updated && `${updated} updated`, found.length - added - updated && `${found.length - added - updated} already here`, skipped && `${skipped} rows skipped (no name or number)`];
  refresh(parts.filter(Boolean).join(', ') + '.');
}

$('[data-toggle-add]').addEventListener('click', (e) => {
  const panel = $('[data-add-panel]');
  panel.hidden = !panel.hidden;
  (e.currentTarget as HTMLElement).setAttribute('aria-expanded', String(!panel.hidden));
});
bindUpload($('[data-upload]'), merge);

$('[data-add-student]').addEventListener('click', () => {
  const name = $<HTMLInputElement>('[data-add-name]');
  const number = $<HTMLInputElement>('[data-add-id]');
  const kind = $<HTMLSelectElement>('[data-add-kind]').value;
  const idNo = normId(number.value);
  if (!name.value.trim() || !idNo) return void ($('[data-add-note]').textContent = 'Enter the full name and the number.');
  merge([{
    matric: kind === 'matric' ? idNo : '', reg: kind === 'reg' ? idNo : '', name: name.value.trim().replace(/\s+/g, ' '),
    department: $<HTMLSelectElement>('[data-add-dept]').value, level: $<HTMLSelectElement>('[data-add-level]').value,
  }]);
  name.value = '';
  number.value = '';
});

/* ---------- Controls ---------- */

for (const c of [deptSelect, levelSelect, examSelect, search]) c.addEventListener('input', () => { page = 1; render(); });
facultySelect.addEventListener('input', () => { options(); page = 1; render(); });
$('[data-reset]').addEventListener('click', () => {
  [facultySelect, deptSelect, levelSelect, examSelect, search].forEach((c) => (c.value = ''));
  view = '';
  page = 1;
  options();
  render();
});
document.querySelectorAll<HTMLElement>('[data-sort]').forEach((b) => b.addEventListener('click', () => {
  const by = b.dataset.sort!;
  sort = { by, dir: sort.by === by ? -sort.dir : 1 };
  render();
}));
$<HTMLInputElement>('[data-all]').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  for (const s of visible().slice((page - 1) * perPage, page * perPage)) on ? selected.add(s) : selected.delete(s);
  render();
});
$('[data-apply]').addEventListener('click', () => {
  const action = $<HTMLSelectElement>('[data-bulk]').value;
  const picked = students.filter((s) => selected.has(s));
  if (!action || !picked.length) return void ($('[data-selected]').textContent = picked.length ? 'Choose an action.' : 'Select some students first.');
  if (action === 'delete') remove(picked);
  else download(picked, 'students-selected');
});
$('[data-download]').addEventListener('click', () => {
  const list = visible();
  if (!list.length) return void ($('[data-add-note]').textContent = 'Nothing to download with these filters.');
  const name = [facultySelect.value, deptSelect.value, levelSelect.value && `${levelSelect.value}L`, examSelect.value].filter(Boolean).join('-').replace(/\s+/g, '-').toLowerCase() || 'all';
  download(list, `students-${name}`);
});

options();
render();
