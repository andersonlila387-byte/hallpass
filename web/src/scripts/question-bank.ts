// The Question bank page: a table of saved questions, with add, edit and delete.
import './dash-live';
import { STORE_KEY } from '../data/exams';
import { ApiError } from './api';
import { get, type Question } from './store';
import { shrinkToBlob, uploadQuestionImage, showPicture } from './pictures';
import { loadBank, saveBankQuestion, removeFromBank, answerOf, typeName, type BankQuestion } from './bank';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

let bank = loadBank();
let view = '';
let sort = { by: 'at', dir: -1 };
let page = 1;
let perPage = 20;
const selected = new Set<string>();

const course = $<HTMLSelectElement>('[data-course]');
const topic = $<HTMLSelectElement>('[data-topic]');
const difficulty = $<HTMLSelectElement>('[data-difficulty]');
const search = $<HTMLInputElement>('[data-search]');

const preview = (q: BankQuestion) => q.text || (q.image ? 'Picture question' : '(empty)');
const rank = { Easy: 0, Medium: 1, Hard: 2 };
const sorters: Record<string, (q: BankQuestion) => string | number> = {
  text: (q) => preview(q).toLowerCase(), type: (q) => q.type, course: (q) => q.course, topic: (q) => q.topic.toLowerCase(),
  difficulty: (q) => rank[q.difficulty], marks: (q) => q.marks, answer: (q) => answerOf(q), at: (q) => q.at,
};

function options() {
  const c = course.value, t = topic.value;
  const courses = [...new Set(bank.map((q) => q.course))].sort();
  course.replaceChildren(new Option('All courses', ''), ...courses.map((x) => new Option(x, x)));
  course.value = courses.includes(c) ? c : '';
  const topics = [...new Set(bank.filter((q) => !course.value || q.course === course.value).map((q) => q.topic || 'No topic'))].sort();
  topic.replaceChildren(new Option('All topics', ''), ...topics.map((x) => new Option(x, x)));
  topic.value = topics.includes(t) ? t : '';
}

function narrowed() {
  const term = search.value.trim().toLowerCase();
  return bank.filter((q) =>
    (!course.value || q.course === course.value) &&
    (!topic.value || (q.topic || 'No topic') === topic.value) &&
    (!difficulty.value || q.difficulty === difficulty.value) &&
    (!term || q.text.toLowerCase().includes(term) || q.options.some((o) => o.toLowerCase().includes(term)) || q.topic.toLowerCase().includes(term)));
}
function visible() {
  const rows = narrowed().filter((q) => !view || q.type === view);
  const f = sorters[sort.by];
  return rows.sort((a, b) => (f(a) > f(b) ? 1 : f(a) < f(b) ? -1 : 0) * sort.dir);
}

function cell(label: string, ...content: (HTMLElement | string)[]) {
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
  $('[data-stat="total"]').textContent = String(bank.length);
  $('[data-stat="courses"]').textContent = String(new Set(bank.map((q) => q.course)).size);
  $('[data-stat="topics"]').textContent = String(new Set(bank.map((q) => q.topic).filter(Boolean)).size);
  $('[data-stat="showing"]').textContent = String(rows.length);

  $('[data-views]').replaceChildren(...[['', 'All'], ['objective', 'Objective'], ['truefalse', 'True or false'], ['theory', 'Theory']].flatMap(([v, name], i) => {
    const b = make('button', `cursor-pointer rounded-lg px-2 py-1 ${view === v ? 'bg-mist font-semibold' : 'text-royal'}`, `${name} (${base.filter((q) => !v || q.type === v).length})`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(view === v));
    b.addEventListener('click', () => { view = v; page = 1; render(); });
    const li = make('li');
    li.append(b);
    return i < 3 ? [li, make('li', 'py-1 text-line', '|')] : [li];
  }));

  const active = [course, topic, difficulty].filter((c) => c.value).length + (search.value.trim() ? 1 : 0) + (view ? 1 : 0);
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
  $('[data-rows]').replaceChildren(...slice.map((q) => {
    const tr = make('tr', 'border-b border-line last:border-0 hover:bg-mist/60 max-md:relative max-md:mb-2 max-md:block max-md:rounded-xl max-md:border max-md:p-3');
    const check = Object.assign(make('input', 'size-4 accent-royal'), { type: 'checkbox', checked: selected.has(q.id) });
    check.setAttribute('aria-label', `Select question: ${preview(q).slice(0, 40)}`);
    check.addEventListener('change', () => { check.checked ? selected.add(q.id) : selected.delete(q.id); bar(); });
    const pick = make('td', 'px-3 py-3 align-top max-md:absolute max-md:right-3 max-md:top-3 max-md:p-0');
    pick.append(check);

    const text = make('p', 'line-clamp-2 max-w-[22rem] font-semibold', preview(q));
    text.title = preview(q);
    const first = cell('Question', text);
    first.className += ' max-md:pr-8';
    if (q.image) first.querySelector('div')!.append(make('span', 'mt-1 inline-block rounded-full bg-mist px-2 py-0.5 text-xs', 'Has picture'));

    const edit = make('button', 'cursor-pointer rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-white', 'Edit');
    const del = make('button', 'cursor-pointer rounded-lg px-3 py-1.5 text-sm text-[#d63d4d] hover:bg-white', 'Delete');
    edit.type = del.type = 'button';
    edit.setAttribute('aria-label', 'Edit question');
    del.setAttribute('aria-label', 'Delete question');
    edit.addEventListener('click', () => openEditor(q));
    del.addEventListener('click', () => remove([q]));
    const actions = make('td', 'flex justify-end gap-1 px-3 py-3 align-top max-md:mt-2 max-md:justify-start max-md:px-0 max-md:pb-0');
    actions.append(edit, del);

    tr.append(
      pick, first, cell('Type', make('span', 'whitespace-nowrap', typeName[q.type])), cell('Course', make('span', 'font-semibold', q.course)),
      cell('Topic', make('span', q.topic ? '' : 'text-muted', q.topic || '—')),
      cell('Level', make('span', `rounded-full px-2 py-0.5 text-xs ${q.difficulty === 'Hard' ? 'bg-[#fde3e6]' : q.difficulty === 'Easy' ? 'bg-[#dff5e8]' : 'bg-sun/60'}`, q.difficulty)),
      cell('Marks', String(q.marks)), cell('Answer', make('span', 'text-muted', answerOf(q))), actions,
    );
    return tr;
  }));

  const empty = $('[data-empty]');
  empty.hidden = rows.length > 0;
  empty.textContent = bank.length ? 'No questions match these filters.' : 'Your bank is empty. Press Add question, or use “Save to bank” on a question while creating an exam.';
  $('[data-count]').textContent = `${rows.length} ${rows.length === 1 ? 'question' : 'questions'}`;
  pager(rows.length);
  $<HTMLInputElement>('[data-all]').checked = slice.length > 0 && slice.every((q) => selected.has(q.id));
  bar();
}

function bar() {
  $('[data-selected]').textContent = selected.size ? `${selected.size} selected` : '';
}

function refresh() {
  options();
  fillLists();
  render();
}

/* ---------- Delete ---------- */

async function remove(list: BankQuestion[]) {
  const one = list.length === 1;
  if (!confirm(one ? 'Delete this question from the bank? Exams that already use it keep their copy.' : `Delete ${list.length} questions from the bank? Exams that already use them keep their copies.`)) return;
  const ids = new Set(list.map((q) => q.id));
  try { bank = await removeFromBank([...ids]); } catch (e) { return alert(e instanceof ApiError ? e.message : 'Could not delete. Try again.'); }
  ids.forEach((x) => selected.delete(x));
  refresh();
}

/* ---------- Editor ---------- */

const dialog = $<HTMLDialogElement>('[data-dialog]');
const form = $<HTMLFormElement>('[data-form]');
let editing: BankQuestion | null = null;
let image = '';

const optionInputs = () => [...form.querySelectorAll<HTMLInputElement>('[data-option]')];

function setImage(src: string) {
  image = src;
  const img = $<HTMLImageElement>('[data-preview]');
  void showPicture(img, src);
  img.hidden = !src;
  $('[data-clear]').hidden = !src;
}

function showGroups() {
  form.querySelectorAll<HTMLElement>('[data-group]').forEach((g) => (g.hidden = g.dataset.group !== form.type.value));
}

/** Courses and topics already used are offered as suggestions. */
function fillLists() {
  const codes = new Set<string>([...bank.map((q) => q.course), ...get<any[]>(STORE_KEY, []).map((e) => e.code as string)].filter(Boolean));
  $('#bq-courses').replaceChildren(...[...codes].sort().map((c) => Object.assign(document.createElement('option'), { value: c })));
  const topics = new Set(bank.filter((q) => !form.course.value || q.course === form.course.value.trim().toUpperCase()).map((q) => q.topic).filter(Boolean));
  $('#bq-topics').replaceChildren(...[...topics].sort().map((t) => Object.assign(document.createElement('option'), { value: t })));
}

function openEditor(q?: BankQuestion) {
  editing = q ?? null;
  form.reset();
  $('[data-dialog-title]').textContent = q ? 'Edit question' : 'Add question';
  $('[data-error]').textContent = '';
  setImage(q?.image ?? '');
  if (q) {
    form.type.value = q.type;
    form.text.value = q.text;
    form.marks.value = String(q.marks);
    form.format.value = q.format;
    form.answer.value = q.answer;
    form.course.value = q.course;
    form.topic.value = q.topic;
    form.difficulty.value = q.difficulty;
    optionInputs().forEach((o, i) => (o.value = q.type === 'objective' ? q.options[i] ?? '' : ''));
    const radios = form.querySelectorAll<HTMLInputElement>(q.type === 'truefalse' ? '[name="correctTf"]' : '[name="correct"]');
    if (radios[q.correct]) radios[q.correct].checked = true;
  } else if (course.value) {
    form.course.value = course.value; // adding while filtered to one course starts on that course
  }
  showGroups();
  fillLists();
  dialog.showModal();
}

form.type.addEventListener('change', showGroups);
form.course.addEventListener('input', fillLists);
$('[data-image]').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    setImage(await uploadQuestionImage(await shrinkToBlob(file, 1400)));
  } catch (err) {
    alert(err instanceof ApiError ? err.message : 'That file could not be read as a picture. Try a JPG or PNG.');
  }
  input.value = '';
});
$('[data-clear]').addEventListener('click', () => setImage(''));
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('[data-error]');
  const type = form.type.value as Question['type'];
  const text = form.text.value.trim();
  const marks = Number(form.marks.value);
  const courseCode = form.course.value.trim().toUpperCase().replace(/\s+/g, ' ');
  const fail = (m: string) => void (error.textContent = m);

  if (!text && !image) return fail('Type the question or add a picture of it.');
  if (!(marks >= 1)) return fail('Marks must be at least 1.');
  if (!courseCode) return fail('Enter the course, for example CSC 205, so you can find this question later.');

  let options: string[] = [];
  let correct = -1;
  if (type === 'objective') {
    options = optionInputs().map((o) => o.value.trim());
    if (options.filter(Boolean).length < 2) return fail('Give at least two options.');
    const picked = form.querySelector<HTMLInputElement>('[name="correct"]:checked');
    if (!picked) return fail('Select the correct option.');
    correct = Number(picked.value);
    if (!options[correct]) return fail('The correct option is empty. Type it or select another.');
  } else if (type === 'truefalse') {
    const picked = form.querySelector<HTMLInputElement>('[name="correctTf"]:checked');
    if (!picked) return fail('Select whether the answer is True or False.');
    options = ['True', 'False'];
    correct = Number(picked.value);
  }

  const saved: BankQuestion = {
    id: editing?.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: editing?.at ?? Date.now(),
    type, text, image, options, correct, answer: type === 'theory' ? form.answer.value.trim() : '', format: type === 'theory' ? form.format.value : 'short',
    marks, elective: false, course: courseCode, topic: form.topic.value.trim(), difficulty: form.difficulty.value,
  };
  try {
    bank = await saveBankQuestion(saved, !!editing);
  } catch (x) {
    return fail(x instanceof ApiError ? (x.extra?.fields ? Object.values(x.extra.fields).join(' ') : x.message) : 'Could not save. Try again.');
  }
  dialog.close();
  refresh();
});

/* ---------- Controls ---------- */

$('[data-new]').addEventListener('click', () => openEditor());
for (const c of [topic, difficulty, search]) c.addEventListener('input', () => { page = 1; render(); });
course.addEventListener('input', () => { options(); page = 1; render(); });
$('[data-reset]').addEventListener('click', () => {
  [course, topic, difficulty, search].forEach((c) => (c.value = ''));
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
  for (const q of visible().slice((page - 1) * perPage, page * perPage)) on ? selected.add(q.id) : selected.delete(q.id);
  render();
});
$('[data-apply]').addEventListener('click', () => {
  const action = $<HTMLSelectElement>('[data-bulk]').value;
  const picked = bank.filter((q) => selected.has(q.id));
  if (!action || !picked.length) return void ($('[data-selected]').textContent = picked.length ? 'Choose an action.' : 'Select some questions first.');
  remove(picked);
});

refresh();
