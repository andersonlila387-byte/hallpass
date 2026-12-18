// Grade sheets: the lecturer arranges the columns, then downloads the results as an Excel file.
import './dash-live';
import { findExam, get, set, subsKey, maxMarks, type Question, type Submission } from './store';
import { facultyOf } from '../data/departments';
import { readRows } from './sheet';
import { isUuid } from './exams-api';
import { api, ApiError } from './api';
import { loadServerResults, serverRow } from './results-data';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', textContent = '') => Object.assign(document.createElement(tag), { className, textContent });
const round = (n: number) => Math.round(n * 10) / 10;
const marksKey = (id: string) => `hallpass.marks.${id}`;
type Marks = Record<string, Record<string, number>>;

/* ---------- Grading scale ---------- */

const GRADES = ['A', 'B', 'C', 'D', 'E'] as const;
const standard: Record<string, number> = { A: 70, B: 60, C: 50, D: 45, E: 40 };
let scale: Record<string, number> = { ...standard };
try { scale = { ...standard, ...(await api<{ scale: Record<string, number> }>('GET', '/v1/grade-scale')).scale }; } catch { /* the standard scale is used if the server cannot be reached */ }
let saveTimer = 0;
const saveScale = () => { clearTimeout(saveTimer); saveTimer = window.setTimeout(() => { api('PUT', '/v1/grade-scale', scale).then(() => { $('[data-scale-error]').textContent = ''; }).catch((e) => { $('[data-scale-error]').textContent = e instanceof ApiError ? e.message : 'Could not save the grading scale.'; }); }, 500); };
const gradeOf = (percent: number) => GRADES.find((g) => percent >= scale[g]) ?? 'F';

/* ---------- The results ---------- */

interface Ctx { id: string; exam: any; items: Question[]; marks: Marks; max: number; subs: Submission[] }
interface Row {
  n: number; c: Ctx; s: Submission; key: string;
  objective: number; theory: number; adj: number; total: number; percent: number; pending: boolean; grade: string; remark: string;
}

const ctx = new Map<string, Ctx>();
for (const [id, c] of await loadServerResults()) ctx.set(id, { id, exam: c.exam, items: c.items, marks: c.marks, max: c.max, subs: c.subs });
for (const k of Object.keys(localStorage)) {
  if (!k.startsWith('hallpass.subs.')) continue;
  const id = k.slice('hallpass.subs.'.length);
  if (isUuid(id)) continue;
  const exam = findExam(id);
  const subs = get<Submission[]>(subsKey(id), []);
  if (exam && subs.length) ctx.set(id, { id, exam, items: exam.items, marks: get<Marks>(marksKey(id), {}), max: maxMarks(exam.items, Number(exam.electiveCount)), subs });
}

function grade(c: Ctx, s: Submission): Row {
  const key = s.matric || s.reg;
  const srv = serverRow(s);
  if (srv) { // real exams: the server did the sums, including fixes to questions
    const percent = c.max ? (srv.total / c.max) * 100 : 0;
    const g = gradeOf(percent);
    return { n: 0, c, s, key, objective: srv.objective, theory: srv.theory, adj: srv.adjustment, total: srv.total, percent, pending: srv.pending, grade: srv.pending ? '' : g, remark: srv.pending ? 'Theory pending' : g === 'F' ? 'Fail' : 'Pass' };
  }
  let objective = 0, theory = 0, pending = false;
  c.items.forEach((q, i) => {
    const answer = s.answers[i];
    if (!answer) return;
    if (q.type === 'theory') {
      const given = c.marks[key]?.[i];
      if (given === undefined) pending = true;
      else theory += given;
    } else if (answer === String(q.correct)) objective += q.marks;
  });
  const adj = c.marks[key]?.adj ?? 0;
  const total = Math.min(c.max, Math.max(0, objective + theory + adj));
  const percent = c.max ? (total / c.max) * 100 : 0;
  const g = gradeOf(percent);
  return { n: 0, c, s, key, objective, theory, adj, total, percent, pending, grade: pending ? '' : g, remark: pending ? 'Theory pending' : g === 'F' ? 'Fail' : 'Pass' };
}

/* ---------- The columns a lecturer can choose from ---------- */

type Cell = string | number;
interface Field { key: string; label: string; header: string; value: (r: Row) => Cell; width: number; guess: RegExp }
const fields: Field[] = [
  { key: 'sn', label: 'Serial number (S/N)', header: 'S/N', value: (r) => r.n, width: 6, guess: /^(s\/?n|s\.n\.?|sn|serial.*|no\.?|#)$/i },
  { key: 'matric', label: 'Matric number', header: 'Matric number', value: (r) => r.s.matric, width: 20, guess: /^matric/i },
  { key: 'reg', label: 'Registration number', header: 'Registration number', value: (r) => r.s.reg, width: 20, guess: /^reg/i },
  { key: 'number', label: 'Matric or registration number', header: 'Number', value: (r) => r.s.matric || r.s.reg, width: 20, guess: /^(number|id|student id|reg.*matric|matric.*reg.*)$/i },
  { key: 'name', label: 'Full name', header: 'Full name', value: (r) => r.s.name, width: 32, guess: /name/i },
  { key: 'faculty', label: 'Faculty', header: 'Faculty', value: (r) => facultyOf(r.s.department), width: 18, guess: /faculty/i },
  { key: 'department', label: 'Department', header: 'Department', value: (r) => r.s.department, width: 22, guess: /dep/i },
  { key: 'level', label: 'Level', header: 'Level', value: (r) => r.s.level, width: 8, guess: /level/i },
  { key: 'carryover', label: 'Carryover (Yes / No)', header: 'Carryover', value: (r) => (r.s.carryover ? 'Yes' : 'No'), width: 10, guess: /carry/i },
  { key: 'course', label: 'Course code', header: 'Course', value: (r) => r.c.exam.code, width: 12, guess: /^course( code)?$/i },
  { key: 'title', label: 'Course title', header: 'Course title', value: (r) => r.c.exam.title, width: 30, guess: /title/i },
  { key: 'date', label: 'Exam date', header: 'Exam date', value: (r) => r.c.exam.date ?? '', width: 12, guess: /date/i },
  { key: 'objective', label: 'Objective score', header: 'Objective', value: (r) => round(r.objective), width: 10, guess: /obj/i },
  { key: 'theory', label: 'Theory score', header: 'Theory', value: (r) => round(r.theory), width: 10, guess: /theory/i },
  { key: 'total', label: 'Total score', header: 'Total', value: (r) => (r.pending ? '' : round(r.total)), width: 8, guess: /^(total|score|marks?)$/i },
  { key: 'outof', label: 'Total marks possible', header: 'Out of', value: (r) => r.c.max, width: 8, guess: /out of|maximum|max/i },
  { key: 'percent', label: 'Percentage', header: '%', value: (r) => (r.pending ? '' : round(r.percent)), width: 8, guess: /^%$|percent/i },
  { key: 'grade', label: 'Grade (A to F)', header: 'Grade', value: (r) => r.grade, width: 8, guess: /grade/i },
  { key: 'remark', label: 'Remark (Pass / Fail)', header: 'Remark', value: (r) => r.remark, width: 16, guess: /remark|status|result/i },
  { key: 'blank', label: 'Empty column (you fill it)', header: '', value: () => '', width: 16, guess: /^$/ },
];
const byKey = new Map(fields.map((f) => [f.key, f]));

interface Col { field: string; header: string }
interface Layout { name: string; columns: Col[] }
const presets: Record<string, string[]> = {
  standard: ['sn', 'matric', 'name', 'department', 'level', 'total', 'percent', 'grade', 'remark'],
  short: ['sn', 'matric', 'name', 'total'],
};
const make1 = (keys: string[]): Col[] => keys.map((k) => ({ field: k, header: byKey.get(k)!.header }));

const layoutsKey = 'hallpass.layouts';
interface Store { active: string; list: Layout[]; current: Col[] }
const store = get<Store>(layoutsKey, { active: '', list: [], current: make1(presets.standard) });
let columns: Col[] = store.current.filter((c) => byKey.has(c.field));
const persist = () => set(layoutsKey, { ...store, current: columns });

/* ---------- Choosing the students ---------- */

const course = $<HTMLSelectElement>('[data-course]');
const department = $<HTMLSelectElement>('[data-department]');
const level = $<HTMLSelectElement>('[data-level]');
const group = $<HTMLSelectElement>('[data-group]');
const order = $<HTMLSelectElement>('[data-order]');

function latest() {
  let best = '', at = -1;
  for (const [id, c] of ctx) for (const s of c.subs) if (s.at > at) { at = s.at; best = id; }
  return best;
}

function fillDepartments() {
  const d = department.value;
  const depts = [...new Set(ctx.get(course.value)!.subs.map((s) => s.department || 'Not set'))].sort();
  department.replaceChildren(new Option('All departments', ''), ...depts.map((x) => new Option(x, x)));
  department.value = depts.includes(d) ? d : '';
}

function rows(): Row[] {
  const c = ctx.get(course.value)!;
  const list = c.subs
    .filter((s) => (!department.value || (s.department || 'Not set') === department.value) && (!level.value || s.level === level.value) && (!group.value || (group.value === 'carryover') === s.carryover))
    .map((s) => grade(c, s));
  const by = order.value;
  list.sort((a, b) => by === 'name' ? a.s.name.localeCompare(b.s.name) : by === 'score' ? b.percent - a.percent : a.key.localeCompare(b.key, undefined, { numeric: true }));
  list.forEach((r, i) => (r.n = i + 1));
  return list;
}

/* ---------- The column arranger ---------- */

function drawColumns() {
  $('[data-columns-empty]').hidden = columns.length > 0;
  $('[data-columns]').replaceChildren(...columns.map((col, i) => {
    const li = make('li', 'flex flex-wrap items-center gap-2 rounded-xl border border-line p-2 sm:flex-nowrap');
    const num = make('span', 'flex size-7 shrink-0 items-center justify-center rounded-full bg-mist text-xs', String(i + 1));
    const pick = make('select', 'field !w-full !py-2 text-sm sm:!w-64');
    pick.setAttribute('aria-label', `Column ${i + 1} information`);
    pick.append(...fields.map((f) => new Option(f.label, f.key, false, f.key === col.field)));
    const head = Object.assign(make('input', 'field min-w-0 flex-1 !py-2 text-sm'), { value: col.header, placeholder: 'Heading in the file' });
    head.setAttribute('aria-label', `Column ${i + 1} heading`);

    pick.addEventListener('change', () => {
      // The heading follows the choice, unless the lecturer typed their own.
      if (!col.header || col.header === byKey.get(col.field)!.header) col.header = byKey.get(pick.value)!.header;
      col.field = pick.value;
      persist();
      drawColumns();
      drawPreview();
    });
    head.addEventListener('input', () => { col.header = head.value; persist(); drawPreview(); });

    const tool = (text: string, label: string, run: () => void, disabled = false) => {
      const b = make('button', 'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line hover:bg-mist disabled:cursor-default disabled:opacity-30', text);
      b.type = 'button';
      b.disabled = disabled;
      b.setAttribute('aria-label', `${label} (column ${i + 1})`);
      b.addEventListener('click', run);
      return b;
    };
    const move = (to: number) => { [columns[i], columns[to]] = [columns[to], columns[i]]; persist(); drawColumns(); drawPreview(); };
    const buttons = make('div', 'ml-auto flex gap-1');
    buttons.append(
      tool('↑', 'Move up', () => move(i - 1), i === 0),
      tool('↓', 'Move down', () => move(i + 1), i === columns.length - 1),
      Object.assign(tool('✕', 'Remove', () => { columns.splice(i, 1); persist(); drawColumns(); drawPreview(); }), { className: 'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line text-[#d63d4d] hover:bg-mist' }),
    );
    li.append(num, pick, head, buttons);
    return li;
  }));
}

function drawPreview() {
  const list = rows();
  $('[data-count]').textContent = `${list.length} ${list.length === 1 ? 'student' : 'students'} will be in the file.`;
  const pending = list.filter((r) => r.pending).length;
  const note = $('[data-pending-note]');
  note.hidden = !pending;
  note.textContent = `${pending} ${pending === 1 ? 'student has' : 'students have'} theory answers not marked yet. Their total, percentage and grade stay empty and the remark says “Theory pending”. Mark them on the Results page, then download again.`;

  const table = $('[data-preview]');
  if (!columns.length) return table.replaceChildren();
  const head = make('tr', 'border-b border-line bg-mist text-xs');
  head.append(...columns.map((c) => make('th', 'whitespace-nowrap px-3 py-2 font-semibold', c.header || ' ')));
  const body = list.slice(0, 5).map((r) => {
    const tr = make('tr', 'border-b border-line last:border-0');
    tr.append(...columns.map((c) => make('td', 'whitespace-nowrap px-3 py-2', String(byKey.get(c.field)!.value(r)))));
    return tr;
  });
  const thead = make('thead');
  thead.append(head);
  const tbody = make('tbody');
  tbody.append(...body);
  table.replaceChildren(thead, tbody);
}

/* ---------- Saved arrangements ---------- */

function drawSaved() {
  const saved = $<HTMLSelectElement>('[data-saved]');
  saved.replaceChildren(new Option(store.list.length ? 'Choose one…' : 'None saved yet', ''), ...store.list.map((l) => new Option(l.name, l.name)));
  saved.value = store.list.some((l) => l.name === store.active) ? store.active : '';
  $<HTMLButtonElement>('[data-delete]').disabled = !saved.value;
}

const savedNote = (t: string) => { $('[data-save-note]').textContent = t; };

/* ---------- Using the lecturer's own sheet ---------- */

async function fromOwnSheet(file: File) {
  const note = $('[data-own-note]');
  try {
    const sheet = await readRows(file, 1); // a sheet with only headings is fine here
    const heads = (sheet[0] ?? []).map((h) => String(h ?? '').trim());
    if (!heads.some(Boolean)) return void (note.textContent = 'That file has no headings in its first row.');
    const unknown: string[] = [];
    columns = heads.map((h) => {
      const f = fields.find((x) => x.key !== 'blank' && h && x.guess.test(h));
      if (!f && h) unknown.push(h);
      return { field: f?.key ?? 'blank', header: h }; // their own wording is kept as the heading
    });
    persist();
    drawColumns();
    drawPreview();
    note.textContent = `Took ${heads.length} columns from “${file.name}”, in the same order.${unknown.length ? ` ${unknown.length === 1 ? 'This heading was' : 'These headings were'} not recognised and left empty for you to fill: ${unknown.join(', ')}.` : ''}`;
  } catch {
    note.textContent = 'That file could not be read. Use an Excel (.xlsx) or CSV file.';
  }
}

/* ---------- Downloading ---------- */

const fileName = () => ['grade-sheet', ctx.get(course.value)!.exam.code, department.value, level.value && `${level.value}L`, group.value].filter(Boolean).join('-').replace(/\s+/g, '-').toLowerCase();

function save(blob: Blob, name: string) {
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function checked(): Row[] | null {
  const list = rows();
  const note = $('[data-download-note]');
  if (!columns.length) { note.textContent = 'Add at least one column first.'; return null; }
  if (!list.length) { note.textContent = 'No students match the choices in step 1.'; return null; }
  note.textContent = '';
  return list;
}

$('[data-download-xlsx]').addEventListener('click', async () => {
  const list = checked();
  if (!list) return;
  const { default: writeExcelFile } = await import('write-excel-file/browser');
  const sheet = [
    columns.map((c) => ({ value: c.header || '', fontWeight: 'bold' as const })),
    ...list.map((r) => columns.map((c) => {
      const v = byKey.get(c.field)!.value(r);
      return v === '' ? null : typeof v === 'number' ? { value: v, type: Number } : { value: v };
    })),
  ];
  const blob = await writeExcelFile(sheet as any, { columns: columns.map((c) => ({ width: Math.max(8, byKey.get(c.field)!.width, (c.header || '').length + 2) })) }).toBlob();
  save(blob, `${fileName()}.xlsx`);
  $('[data-download-note]').textContent = `Downloaded ${list.length} students as ${fileName()}.xlsx`;
});

$('[data-download-csv]').addEventListener('click', () => {
  const list = checked();
  if (!list) return;
  const cell = (v: Cell) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [columns.map((c) => c.header || ''), ...list.map((r) => columns.map((c) => byKey.get(c.field)!.value(r)))];
  save(new Blob(['﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${fileName()}.csv`);
  $('[data-download-note]').textContent = `Downloaded ${list.length} students as ${fileName()}.csv`;
});

/* ---------- Grading scale panel ---------- */

const noteScale = () => { $('[data-scale-note]').textContent = `(A ${scale.A}+, B ${scale.B}+, C ${scale.C}+, D ${scale.D}+, E ${scale.E}+)`; };
function drawScale() {
  $('[data-scale]').replaceChildren(...GRADES.map((g) => {
    const label = make('label', 'text-xs text-muted', `${g} from`);
    const input = Object.assign(make('input', 'field mt-1 !py-2 text-sm text-ink'), { type: 'number', min: '1', max: '100', value: String(scale[g]) });
    input.setAttribute('aria-label', `Lowest percentage for ${g}`);
    input.addEventListener('input', () => {
      const next = { ...scale, [g]: Number(input.value) };
      const ok = GRADES.every((x, i) => next[x] >= 1 && next[x] <= 100 && (i === 0 || next[x] < next[GRADES[i - 1]]));
      $('[data-scale-error]').textContent = ok ? '' : 'Each grade must start lower than the one above it, between 1 and 100.';
      if (!ok) return;
      scale = next;
      saveScale();
      noteScale();
      drawPreview();
    });
    label.append(input);
    return label;
  }));
  noteScale();
}

/* ---------- Start ---------- */

if (!ctx.size) {
  $('[data-empty]').hidden = false;
} else {
  $('[data-main]').hidden = false;
  course.replaceChildren(...[...ctx.values()].map((c) => new Option(`${c.exam.code} · ${c.exam.title} (${c.subs.length})`, c.id)));
  const wanted = new URLSearchParams(location.search).get('id') ?? '';
  course.value = ctx.has(wanted) ? wanted : latest();

  course.addEventListener('input', () => { department.value = ''; level.value = ''; group.value = ''; fillDepartments(); drawPreview(); });
  for (const c of [department, level, group, order]) c.addEventListener('input', drawPreview);
  $('[data-scale-reset]').addEventListener('click', () => { scale = { ...standard }; saveScale(); $('[data-scale-error]').textContent = ''; drawScale(); drawPreview(); });

  $('[data-add]').addEventListener('click', () => {
    const used = new Set(columns.map((c) => c.field));
    const next = fields.find((f) => f.key !== 'blank' && !used.has(f.key)) ?? byKey.get('blank')!;
    columns.push({ field: next.key, header: next.header });
    persist(); drawColumns(); drawPreview();
  });
  $('[data-add-blank]').addEventListener('click', () => { columns.push({ field: 'blank', header: '' }); persist(); drawColumns(); drawPreview(); });
  document.querySelectorAll<HTMLElement>('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    columns = make1(presets[b.dataset.preset!]);
    persist(); drawColumns(); drawPreview();
  }));
  $('[data-own]').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) fromOwnSheet(file);
    input.value = '';
  });

  $('[data-saved]').addEventListener('change', (e) => {
    const name = (e.target as HTMLSelectElement).value;
    const found = store.list.find((l) => l.name === name);
    store.active = name;
    if (found) {
      columns = found.columns.map((c) => ({ ...c }));
      $<HTMLInputElement>('[data-save-name]').value = found.name;
      savedNote(`Loaded “${found.name}”.`);
    }
    persist(); drawSaved(); drawColumns(); drawPreview();
  });
  $('[data-save]').addEventListener('click', () => {
    const input = $<HTMLInputElement>('[data-save-name]');
    const name = input.value.trim();
    if (!name) return void savedNote('Type a name for this arrangement first.');
    if (!columns.length) return void savedNote('Add at least one column first.');
    store.list = [...store.list.filter((l) => l.name !== name), { name, columns: columns.map((c) => ({ ...c })) }];
    store.active = name;
    persist(); drawSaved();
    savedNote(`Saved “${name}”. You can load it any time.`);
  });
  $('[data-delete]').addEventListener('click', () => {
    const name = $<HTMLSelectElement>('[data-saved]').value;
    if (!name || !confirm(`Delete the saved arrangement “${name}”?`)) return;
    store.list = store.list.filter((l) => l.name !== name);
    store.active = '';
    persist(); drawSaved();
    savedNote(`Deleted “${name}”.`);
  });

  drawScale();
  fillDepartments();
  drawSaved();
  drawColumns();
  drawPreview();
}
