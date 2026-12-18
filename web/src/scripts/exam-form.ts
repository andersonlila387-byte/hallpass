// The Create exam form. Exams are saved on the server.
import './dash-live';
import { STORE_KEY, time12 } from '../data/exams';
import { shrinkToBlob, uploadQuestionImage, showPicture } from './pictures';
import { get, set, maxMarks, normId, type Question, type Student } from './store';
import { api, ApiError } from './api';
import { cacheExam, isUuid, toBody } from './exams-api';
import { bindUpload } from './sheet';
import { loadBank, addToBank, answerOf, typeName, type BankQuestion } from './bank';

const form = document.querySelector<HTMLFormElement>('[data-form]')!;
const list = form.querySelector<HTMLOListElement>('[data-questions]')!;
const errors = form.querySelector<HTMLElement>('[data-errors]')!;
const last = form.querySelectorAll('[data-step]').length - 1;
// Only tick boxes with a name are settings; the department boxes are handled on their own.
const toggles = [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name]')];
const names = [...new Set([...form.querySelectorAll<HTMLInputElement>('[name]')].filter((e) => e.type !== 'checkbox').map((e) => e.name))];
const field = (n: string) => form.elements.namedItem(n) as HTMLInputElement;
const value = (n: string) => field(n).value.trim();
const on = (n: string) => toggles.some((t) => t.name === n && t.checked);
const q$ = <T extends HTMLElement = HTMLElement>(s: string) => form.querySelector<T>(s)!;

let step = 0;
let id = new URLSearchParams(location.search).get('id') ?? '';
let status = 'Draft';

// A new exam starts with the lecturer's own defaults from Settings.
if (!id) {
  try { for (const [k, v] of Object.entries((await api<{ defaults: Record<string, string> }>('GET', '/v1/defaults')).defaults)) if (v !== '' && form.elements.namedItem(k)) field(k).value = v; } catch { /* the form keeps its own starting values */ }
}
let dirty = false;
let serial = 0;
let students: Student[] = [];
let listNotes = '';

const load = () => get<any[]>(STORE_KEY, []);

function show(n: number) {
  step = n;
  form.querySelectorAll<HTMLElement>('[data-step]').forEach((s) => (s.hidden = Number(s.dataset.step) !== n));
  document.querySelectorAll<HTMLElement>('[data-go]').forEach((b) =>
    Number(b.dataset.go) === n ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current'));
  form.querySelector<HTMLButtonElement>('[data-back]')!.disabled = n === 0;
  form.querySelector<HTMLElement>('[data-next]')!.hidden = n === last;
  form.querySelector<HTMLElement>('[data-save="Scheduled"]')!.hidden = n !== last;
}

const read = (li: Element): Question => {
  const q = (k: string) => li.querySelector<HTMLInputElement>(`[data-q="${k}"]`)?.value.trim() ?? '';
  const picked = li.querySelector<HTMLInputElement>('[data-correct]:checked');
  return {
    id: (li as HTMLElement).dataset.qid,
    type: (li as HTMLElement).dataset.type as Question['type'],
    text: q('text'),
    image: li.querySelector<HTMLImageElement>('[data-preview]')!.dataset.ref ?? '',
    options: [...li.querySelectorAll<HTMLInputElement>('[data-option]')].map((o) => o.value.trim()),
    correct: picked ? Number(picked.value) : -1,
    answer: q('answer'),
    rubric: q('rubric'),
    format: (q('format') || 'short') as Question['format'],
    marks: Math.round(Number(q('marks'))) || 0,
    elective: q('need') === 'elective',
  };
};
const questions = () => [...list.children].map(read);
const reminderCount = () => ['dayBefore', 'hourBefore', 'quarterBefore'].filter(on).length;

/* ---------- Departments ---------- */

const deptBoxes = () => [...form.querySelectorAll<HTMLInputElement>('[data-dept]')];
const chosenDepts = () => deptBoxes().filter((b) => b.checked).map((b) => b.value);

function addDept(name: string, checked: boolean) {
  const clean = name.trim();
  if (!clean) return;
  const same = deptBoxes().find((b) => b.value.toLowerCase() === clean.toLowerCase());
  if (same) {
    same.checked = checked || same.checked;
    return;
  }
  const label = (document.querySelector<HTMLTemplateElement>('[data-dept-template]')!.content.cloneNode(true) as DocumentFragment).firstElementChild!;
  const box = label.querySelector<HTMLInputElement>('input')!;
  box.value = clean;
  box.checked = checked;
  label.querySelector('span')!.textContent = clean;
  q$('[data-depts]').append(label);
}

/* ---------- Student list ---------- */

function addStudents(more: Student[]) {
  const seen = new Set(students.flatMap((s) => [s.matric, s.reg].filter(Boolean)));
  let copies = 0;
  for (const s of more) {
    const keys = [s.matric, s.reg].filter(Boolean);
    if (keys.some((k) => seen.has(k))) { copies++; continue; }
    keys.forEach((k) => seen.add(k));
    students.push(s);
  }
  return copies;
}

function renderList() {
  q$('[data-list-summary]').hidden = students.length === 0;
  q$('[data-list-count]').textContent = String(students.length);
  q$('[data-list-notes]').textContent = listNotes ? `· ${listNotes}` : '';
  q$('[data-list-rows]').replaceChildren(...students.slice(0, 8).map((s) => {
    const tr = document.createElement('tr');
    tr.className = 'border-t border-line';
    for (const v of [s.matric || '—', s.reg || '—', s.name, s.department || '—', s.level || '—']) {
      tr.append(Object.assign(document.createElement('td'), { className: 'py-1.5 pr-3', textContent: v }));
    }
    return tr;
  }));
  q$('[data-list-more]').textContent = students.length > 8 ? `Showing 8 of ${students.length}.` : '';
}

/* ---------- Summary ---------- */

function refresh() {
  const q = questions();
  const electives = q.filter((x) => x.elective).length;
  const venue = value('mode') === 'venue';
  const only = { venue, electives: electives > 0, list: value('eligibility') === 'list' };
  form.querySelectorAll<HTMLElement>('[data-only]').forEach((el) => (el.hidden = !only[el.dataset.only as keyof typeof only]));
  q$('[data-level-note]').textContent = `${value('level')} level`;
  renderList();

  const sum = (k: string, v: string) => (document.querySelector(`[data-sum="${k}"]`)!.textContent = v || '—');
  sum('course', [value('code'), value('title')].filter(Boolean).join(' · '));
  sum('mode', venue ? 'At a venue' : 'From anywhere');
  sum('when', [value('date'), value('time') && time12(value('time'))].filter(Boolean).join(' at '));
  sum('length', value('minutes') ? `${value('minutes')} min` : '');
  sum('students', String(only.list ? students.length : Number(value('students')) || 0));
  sum('count', electives ? `${q.length} (${electives} elective)` : String(q.length));
  sum('marks', String(maxMarks(q, Number(value('electiveCount')))));
  sum('reminders', reminderCount() ? `${reminderCount()} set` : 'None');
  form.querySelector<HTMLElement>('[data-no-questions]')!.hidden = q.length > 0;
  [...list.children].forEach((li, i) => (li.querySelector('[data-number]')!.textContent = String(i + 1)));
}

function changed() {
  dirty = true;
  refresh();
}

function picture(li: Element, src: string) {
  const img = li.querySelector<HTMLImageElement>('[data-preview]')!;
  img.dataset.ref = src; // what is saved: a file reference
  void showPicture(img, src);
  img.hidden = !src;
  li.querySelector<HTMLElement>('[data-clear]')!.hidden = !src;
}

function add(type: string, data?: Partial<Question>) {
  const tpl = document.querySelector<HTMLTemplateElement>(`[data-template="${type}"]`)!;
  const li = (tpl.content.cloneNode(true) as DocumentFragment).firstElementChild as HTMLElement;
  const radios = li.querySelectorAll<HTMLInputElement>('[data-correct]');
  serial++;
  radios.forEach((r) => (r.name = `correct-${serial}`));
  if (data) {
    if (isUuid((data as any).id)) li.dataset.qid = (data as any).id; // lets the server keep the same question when the exam is edited
    const fill = (k: string, v: unknown) => {
      const el = li.querySelector<HTMLInputElement>(`[data-q="${k}"]`);
      if (el && v !== undefined) el.value = String(v);
    };
    fill('text', data.text);
    fill('answer', data.answer ?? (data as any).scheme);
    fill('rubric', data.rubric);
    fill('format', data.format);
    fill('marks', data.marks);
    fill('need', data.elective ? 'elective' : 'compulsory');
    li.querySelectorAll<HTMLInputElement>('[data-option]').forEach((o, i) => (o.value = data.options?.[i] ?? o.value));
    if (radios[data.correct ?? -1]) radios[data.correct!].checked = true;
    picture(li, data.image ?? '');
  }
  li.querySelector('[data-remove]')!.addEventListener('click', () => { li.remove(); changed(); });
  li.querySelector('[data-clear]')!.addEventListener('click', () => { picture(li, ''); changed(); });
  li.querySelector<HTMLInputElement>('[data-image]')!.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const ref = await uploadQuestionImage(await shrinkToBlob(file, 1400));
      picture(li, ref);
      changed();
    } catch (err) {
      alert(err instanceof ApiError ? err.message : 'That file could not be read as a picture. Try a JPG or PNG.');
    }
    input.value = '';
  });
  list.append(li);
  if (!data) li.querySelector('textarea')!.focus();
}

function problems() {
  const out: string[] = [];
  if (!value('code')) out.push('Enter the course code.');
  if (!value('title')) out.push('Enter the exam title.');
  if (!value('date') || !value('time')) out.push('Choose the date and start time.');
  if (Number(value('minutes')) < 1) out.push('Enter the duration.');
  if (!chosenDepts().length) out.push('Tick at least one department.');
  if (value('eligibility') === 'list' && !students.length) out.push('Upload the student list, or choose “Open to everyone eligible”.');
  const q = questions();
  if (!q.length) out.push('Add at least one question.');
  const electives = q.filter((x) => x.elective).length;
  const need = Number(value('electiveCount'));
  if (electives && !(need >= 1 && need <= electives)) out.push(`Electives to answer must be between 1 and ${electives}.`);
  q.forEach((x, i) => {
    const n = `Question ${i + 1}`;
    if (!x.text && !x.image) out.push(`${n}: type the question or upload a picture of it.`);
    if (x.marks < 1) out.push(`${n}: give it at least 1 mark.`);
    if (x.type === 'objective' && x.options.filter(Boolean).length < 2) out.push(`${n}: enter at least two options.`);
    if (x.type !== 'theory' && (x.correct < 0 || !x.options[x.correct])) out.push(`${n}: select the correct answer.`);
    if (x.type === 'theory' && !x.answer) out.push(`${n}: enter the correct answer or marking points.`);
    if (x.type === 'theory' && x.rubric) {
      const sum = x.rubric.split('\n').reduce((t, l) => t + (Number(l.match(/(\d+(?:\.\d+)?)\s*$/)?.[1]) || 0), 0);
      if (sum !== x.marks) out.push(`${n}: the rubric adds up to ${sum} but the question is ${x.marks} marks.`);
    }
  });
  return out;
}

const showErrors = (lines: string[]) => {
  errors.hidden = lines.length === 0;
  errors.querySelector('ul')!.replaceChildren(...lines.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  if (lines.length) errors.scrollIntoView({ block: 'center' });
};

async function save(as: string) {
  // Editing a published exam keeps it published, so it must still pass the checks.
  const next = as === 'Scheduled' || status === 'Scheduled' ? 'Scheduled' : 'Draft';
  const found = next === 'Scheduled' ? problems() : [];
  showErrors(found);
  if (found.length) return;

  const listed = value('eligibility') === 'list' ? students : [];
  const exam: Record<string, any> = { id, status: next, items: questions() };
  names.forEach((n) => (exam[n] = value(n)));
  toggles.forEach((t) => (exam[t.name] = t.checked));
  exam.departments = chosenDepts();
  exam.list = listed;
  exam.students = listed.length || Number(value('students')) || 0;

  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-save]')];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const body = toBody(exam, next === 'Scheduled');
    const r = isUuid(id) ? await api<{ exam: any }>('PUT', `/v1/exams/${id}`, body) : await api<{ exam: any }>('POST', '/v1/exams', body);
    cacheExam(r.exam);
    if (listed.length) api('POST', '/v1/students/bulk', { students: listed.slice(0, 5000) }).catch(() => {}); // the lecturer's own student list
    dirty = false;
    // A published exam goes straight to the Share panel so the lecturer can send the link.
    location.href = next === 'Scheduled' ? `/exams/start?id=${encodeURIComponent(r.exam.id)}&share=1` : '/exams';
  } catch (e) {
    const er = e instanceof ApiError ? e : null;
    showErrors(er?.extra?.problems ?? [er?.message ?? 'Something went wrong. Your exam was not saved.']);
    buttons.forEach((b) => (b.disabled = false));
  }
}

const saved = load().find((x) => x.id === id);
if (saved) {
  status = saved.status;
  names.forEach((n) => { if (saved[n] !== undefined) field(n).value = String(saved[n]); });
  toggles.forEach((t) => { if (t.name in saved) t.checked = !!saved[t.name]; });
  saved.items?.forEach((q: any) => add(q.type, q));
  (saved.departments ?? []).forEach((d: string) => addDept(d, true));
  students = saved.list ?? [];
  document.querySelector('[data-heading]')!.textContent = 'Edit exam';
  if (status === 'Scheduled') document.querySelector('[data-save="Draft"]')!.textContent = 'Save changes';
} else {
  id = '';
}

form.addEventListener('submit', (e) => e.preventDefault());
form.addEventListener('input', changed);
document.querySelectorAll<HTMLElement>('[data-go]').forEach((b) => b.addEventListener('click', () => show(Number(b.dataset.go))));
document.querySelectorAll<HTMLElement>('[data-add]').forEach((b) => b.addEventListener('click', () => { add(b.dataset.add!); changed(); }));

/* ---------- Question bank ---------- */

const courseCode = () => value('code').toUpperCase().replace(/\s+/g, ' ');

// Save one of this exam's questions to the bank, under this exam's course.
list.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-save-bank]');
  if (!btn) return;
  const q = read(btn.closest('[data-question]')!);
  const say = (t: string) => { btn.textContent = t; setTimeout(() => (btn.textContent = 'Save to bank'), 2500); };
  if (!q.text && !q.image) return say('Add the question first');
  if (!courseCode()) return alert('Enter the course code in Details first, so the question is saved under that course.');
  addToBank([q], courseCode()).then((r) => say(r.added ? 'Saved ✓' : 'Already in bank'), (e) => say(e instanceof ApiError ? e.message : 'Could not save'));
});

const d$ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!; // the dialog sits outside the form
const bankDialog = d$<HTMLDialogElement>('[data-bank]');
const bankCourse = d$<HTMLSelectElement>('[data-bank-course]');
const bankType = d$<HTMLSelectElement>('[data-bank-type]');
const bankSearch = d$<HTMLInputElement>('[data-bank-search]');
const bankPicked = new Set<string>();
let bankItems: BankQuestion[] = [];

function bankShown() {
  const term = bankSearch.value.trim().toLowerCase();
  return bankItems.filter((b) => (!bankCourse.value || b.course === bankCourse.value) && (!bankType.value || b.type === bankType.value) &&
    (!term || b.text.toLowerCase().includes(term) || b.topic.toLowerCase().includes(term)));
}

function drawBank() {
  const shown = bankShown();
  const ul = d$('[data-bank-list]');
  ul.replaceChildren(...shown.map((b) => {
    const li = document.createElement('li');
    li.className = 'border-b border-line last:border-0';
    const label = document.createElement('label');
    label.className = 'flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-mist/60';
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: bankPicked.has(b.id), className: 'mt-1 size-4 shrink-0 accent-royal' });
    box.addEventListener('change', () => { box.checked ? bankPicked.add(b.id) : bankPicked.delete(b.id); drawBank(); });
    const body = document.createElement('span');
    body.className = 'min-w-0 text-sm';
    const title = Object.assign(document.createElement('span'), { className: 'line-clamp-2 block font-semibold', textContent: b.text || 'Picture question', title: b.text });
    const meta = Object.assign(document.createElement('span'), { className: 'block text-xs text-muted', textContent: [typeName[b.type], b.course, b.topic, `${b.marks} ${b.marks === 1 ? 'mark' : 'marks'}`, answerOf(b)].filter(Boolean).join(' · ') });
    body.append(title, meta);
    label.append(box, body);
    li.append(label);
    return li;
  }));
  const empty = d$('[data-bank-empty]');
  empty.hidden = shown.length > 0;
  empty.textContent = bankItems.length ? 'No questions match.' : 'Your question bank is empty. Add questions on the Question bank page, or use Save to bank on a question here.';
  d$<HTMLInputElement>('[data-bank-all]').checked = shown.length > 0 && shown.every((b) => bankPicked.has(b.id));
  d$('[data-bank-count]').textContent = bankPicked.size ? `${bankPicked.size} selected` : '';
  d$<HTMLButtonElement>('[data-bank-add]').disabled = !bankPicked.size;
}

d$('[data-open-bank]').addEventListener('click', () => {
  bankItems = loadBank();
  bankPicked.clear();
  const courses = [...new Set(bankItems.map((b) => b.course))].sort();
  bankCourse.replaceChildren(new Option('All courses', ''), ...courses.map((c) => new Option(c, c)));
  bankCourse.value = courses.includes(courseCode()) ? courseCode() : ''; // starts on this exam's course when the bank has it
  bankType.value = '';
  bankSearch.value = '';
  drawBank();
  bankDialog.showModal();
});
for (const c of [bankCourse, bankType, bankSearch]) c.addEventListener('input', drawBank);
d$<HTMLInputElement>('[data-bank-all]').addEventListener('change', (e) => {
  for (const b of bankShown()) (e.target as HTMLInputElement).checked ? bankPicked.add(b.id) : bankPicked.delete(b.id);
  drawBank();
});
document.querySelectorAll('[data-bank-close]').forEach((b) => b.addEventListener('click', () => bankDialog.close()));
d$('[data-bank-add]').addEventListener('click', () => {
  for (const b of bankItems.filter((x) => bankPicked.has(x.id))) add(b.type, { ...b, id: undefined });
  bankDialog.close();
  changed();
});
document.querySelectorAll<HTMLElement>('[data-save]').forEach((b) => b.addEventListener('click', () => save(b.dataset.save!)));
q$('[data-back]').addEventListener('click', () => show(step - 1));
q$('[data-next]').addEventListener('click', () => show(step + 1));

q$('[data-code]').addEventListener('click', () => {
  // No 0/O or 1/I, so it is easy to read off a board.
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  field('accessCode').value = [...crypto.getRandomValues(new Uint8Array(6))].map((n) => letters[n % letters.length]).join('');
  changed();
});

q$('[data-all-depts]').addEventListener('click', () => { deptBoxes().forEach((b) => (b.checked = true)); changed(); });
q$('[data-no-depts]').addEventListener('click', () => { deptBoxes().forEach((b) => (b.checked = false)); changed(); });
q$('[data-dept-add]').addEventListener('click', () => {
  const input = q$<HTMLInputElement>('[data-dept-new]');
  addDept(input.value, true);
  input.value = '';
  changed();
});

bindUpload(q$('[data-upload]'), (found, skipped) => {
  const copies = addStudents(found);
  listNotes = [skipped && `${skipped} rows skipped (no name or number)`, copies && `${copies} repeated rows ignored`].filter(Boolean).join(', ');
  changed();
});

q$('[data-list-clear]').addEventListener('click', () => {
  if (!confirm('Remove the whole student list?')) return;
  students = [];
  listNotes = '';
  changed();
});

q$('[data-add-student]').addEventListener('click', () => {
  const name = q$<HTMLInputElement>('[data-add-name]');
  const number = q$<HTMLInputElement>('[data-add-id]');
  const kind = q$<HTMLSelectElement>('[data-add-kind]').value;
  const note = q$('[data-list-error]');
  const idNo = normId(number.value);
  if (!name.value.trim() || !idNo) {
    note.textContent = 'Enter the full name and the number.';
    return;
  }
  note.textContent = '';
  const copies = addStudents([{
    matric: kind === 'matric' ? idNo : '', reg: kind === 'reg' ? idNo : '', name: name.value.trim(),
    department: q$<HTMLInputElement>('[data-add-dept]').value.trim(), level: q$<HTMLSelectElement>('[data-add-level]').value,
  }]);
  if (copies) note.textContent = 'That number is already on the list.';
  name.value = '';
  number.value = '';
  changed();
});

addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
show(0);
refresh();
