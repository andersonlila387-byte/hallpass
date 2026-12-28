// The student's side of an exam. Correct answers are never put on the page.
import {
  findExam, get, set, sessionKey, subsKey, reqKey, inKey, normId, sameName, locate, metresBetween, clock, shrinkImage,
  type Question, type Session, type Submission, type Student, type Person, type JoinRequest, type Joined,
} from './store';
import { departments, facultyOf } from '../data/departments';
import { examCode, when } from './share';
import { receiptCode, watermark, theme, tools, battery } from './take-tools';
import { bootServer, refresh, enter as enterServer, pullWork, pushWork, submitServer, type Srv, type Counters } from './take-server';
import { ApiError } from './api';
import './offline';
import { shrinkToBlob, uploadPhotoAnswer, showPicture } from './pictures';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: object = {}) => Object.assign(document.createElement(tag), props) as HTMLElementTagNameMap[K];

const id = new URLSearchParams(location.search).get('id') ?? '';
// Signed in through the exam page: the server decides who is in, the clock and the questions. Otherwise this is an old local exam.
const srv: Srv | null = await bootServer(id);
if (srv?.lost) location.replace(`/exam/${srv.code}`);
const exam = srv?.exam ?? findExam(id);
let items: Question[] = exam?.items ?? [];
const venueMode = exam?.mode !== 'remote';
const electiveNeed = Number(exam?.electiveCount) || 0;
const hasElectives = exam?.hasElectives ?? items.some((q) => q.elective);
const strikes = Number(exam?.strikes) || 0;
const students: Student[] = exam?.list ?? [];
const listMode = exam?.eligibility === 'list';
const courseLevel = Number(exam?.level) || 0;
const allowed: string[] = exam?.departments?.length ? exam.departments : departments;

interface Work { name: string; answers: Record<string, string>; flags: string[]; left: number; started: boolean; seen?: number; offline?: number; marked?: number[]; visited?: number[] }
let me: Person | null = null; // what the student typed
let key = ''; // their one number on the list, or the number they typed
let matric = '';
let reg = '';
let admitted = false;
let work: Work = { name: '', answers: {}, flags: [], left: 0, started: false };
let order: number[] = [];
let at = 0;
let view = '';
let picking = false;
let saved = false; // true once this attempt has been written to storage

// A refresh keeps the student signed in to their own attempt.
const meKey = `hallpass.me.${id}`;
const workKey = () => `hallpass.work.${id}.${key}`;
const session = () => (srv ? srv.session : get<Session | null>(sessionKey(id), null));
const submitted = (): Submission | undefined => {
  if (!srv) return get<Submission[]>(subsKey(id), []).find((s) => s.matric === key || s.reg === key);
  const r = srv.submission;
  if (!r) return undefined;
  exam.showScore = !!r.score;
  return { name: work.name || me?.name || '', matric, reg, department: me?.department ?? '', level: me?.level ?? '', carryover: !!me?.carryover, answers: {}, at: Date.parse(r.submittedAt), flags: [] } as Submission;
};

/* ---------- Saving to the server (the device copy above stays as a backup) ---------- */

const idAt = (i: number) => (items[i] as Question & { id?: string })?.id;
const toIds = (list: number[] | undefined) => (list ?? []).map(idAt).filter(Boolean) as string[];
function answersById(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [i, v] of Object.entries(work.answers)) { const q = idAt(Number(i)); if (q && v) out[q] = v; }
  return out;
}
const counters = (): Counters => ({ left: work.left, offline: work.offline ?? 0, marked: toIds(work.marked), visited: toIds(work.visited) });
// Answers are on this device at once and go to the server together, at most this long after the first change.
const SAVE_EVERY = 15_000;
let pushTimer = 0;
let pushDue = 0;
let pushing = false;
let checkTimer = 0; // see "Checking with the server" at the end of this file
let checking = false;
const noteSaved = (text: string) => { $('[data-saved]').textContent = text; };
function queuePush(delay = SAVE_EVERY) {
  if (!srv || !items.length || srv.submission) return;
  const due = Date.now() + delay;
  if (pushTimer && pushDue <= due) return; // one is already coming sooner: typing must not keep pushing it back
  clearTimeout(pushTimer);
  pushDue = due;
  pushTimer = window.setTimeout(() => { pushTimer = 0; void flush(); }, delay);
}
async function flush() {
  if (!srv || !items.length || srv.submission) return;
  if (pushing) return queuePush(1000);
  pushing = true;
  try {
    await pushWork(srv, answersById(), counters());
    noteSaved('✓ Saved');
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) { await adopt(); void check(); return; } // submitted already, cancelled, or time is over
    noteSaved(e instanceof ApiError && e.status && e.status < 500 && e.status !== 429 ? e.message : '✓ Saved on this device. It will be sent when you are online.');
    queuePush(5000 + Math.random() * 5000);
  } finally { pushing = false; }
}
/** The server already has a final record (the sweep submitted for us, or another phone did): show it. */
async function adopt() { try { await pullWork(srv!); } catch { /* try again on the next poll */ } tick(); }

let submitting = false;
let retryAt = 0;
// A submit that could not be sent stays on this device and is sent again by itself when the connection is back.
const queueKey = () => `hallpass.submitq.${id}`;
const queued = (): { automatic: boolean } | null => { try { return JSON.parse(localStorage.getItem(queueKey()) ?? 'null'); } catch { return null; } };
function retryQueued() { const q = queued(); if (srv && q && !srv.submission && items.length) void sendSubmit(q.automatic); }
async function sendSubmit(automatic: boolean) {
  if (!srv || submitting || Date.now() < retryAt) return;
  submitting = true;
  try {
    await submitServer(srv, answersById(), automatic, counters());
    localStorage.removeItem(queueKey());
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'submitted' || e.code === 'closed')) { localStorage.removeItem(queueKey()); await adopt(); }
    else if (e instanceof ApiError && e.code === 'too_many_electives') alert(e.message);
    else {
      retryAt = Date.now() + 3000 + Math.random() * 3000;
      localStorage.setItem(queueKey(), JSON.stringify({ automatic }));
      noteSaved('Waiting for the network to send your exam…');
      const warn = $('[data-warn]');
      warn.hidden = false;
      $('[data-warn-text]').textContent = 'Your exam could not be sent yet. Your answers are safe on this device and will be sent by themselves when you are back online. Keep this page open.';
    }
  } finally { submitting = false; tick(); }
}
let closing = false;
/** The time is up on this phone. Ask the server once more first: a pause or extra time may have come since the last check. */
async function timeUp() {
  if (!srv || closing || submitting || Date.now() < retryAt) return;
  closing = true;
  try {
    if (Date.now() - srv.heardAt > 3000) await refresh(srv);
    const s = session();
    if (!srv.submission && s && !s.cancelled && (s.ended || Date.now() >= endsAt(s))) submit(true);
  } finally { closing = false; }
}
const persist = () => {
  work.seen = Date.now(); // lets the live monitor tell who is still connected
  saved = true;
  const note = set(workKey(), work) ? '✓ Saved on this device' : 'Could not save. Tell your invigilator.';
  $('[data-saved]').textContent = note;
  queuePush();
};

function show(name: string) {
  if (view === name) return;
  view = name;
  document.querySelectorAll<HTMLElement>('[data-view]').forEach((v) => (v.hidden = v.dataset.view !== name));
  $('[data-clock]').hidden = name !== 'exam';
  $('[data-tools]').hidden = name !== 'exam';
  $('[data-watermark]').hidden = name !== 'exam';
  $('[data-topbar]').hidden = name !== 'exam';
  $('[data-submit]').dataset.show = String(name === 'exam');
  document.querySelector('main')!.dataset.mode = name;
}

function endsAt(s: Session) {
  const base = s.pausedAt ? s.endsAt + (Date.now() - s.pausedAt) : s.endsAt; // the clock is stopped while the lecturer has paused
  const extra = String(exam.extraList ?? '').split(/[\s,]+/).filter(Boolean).map(normId);
  return extra.includes(key) || (me && extra.includes(me.id)) ? base + (s.endsAt - s.opensAt) * ((Number(exam.extraPercent) || 0) / 100) : base;
}

/** The same student always gets the same order, different from their neighbour's. */
function shuffled(n: number, seed: string): number[] {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const out = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822519) + i;
    const j = (h >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ---------- Joining ---------- */

/** Things the lecturer may want to look at. Nobody is blocked for these. */
function standing(p: Person): string[] {
  const flags: string[] = [];
  const level = Number(p.level);
  if (!allowed.includes(p.department)) flags.push(`department: ${p.department}`);
  if (courseLevel && level < courseLevel) flags.push(`level ${level} is below this course`);
  if (courseLevel && level > courseLevel && !p.carryover) flags.push(`level ${level}, carryover not ticked`);
  return flags;
}

/** Decide whether this student goes straight in, waits for the lecturer, or was turned down. */
function settle(p: Person): { state: 'in' | 'pending' | 'rejected'; flags: string[]; reason: string } {
  if (srv) {
    key = srv.studentId || p.id;
    matric = p.kind === 'matric' ? key : '';
    reg = p.kind === 'reg' ? key : '';
    return { state: srv.status, flags: [], reason: srv.reason };
  }
  const hit = students.find((s) => (s.matric && s.matric === p.id) || (s.reg && s.reg === p.id));
  key = hit ? hit.matric || hit.reg : p.id;
  matric = hit?.matric ?? (p.kind === 'matric' ? p.id : '');
  reg = hit?.reg ?? (p.kind === 'reg' ? p.id : '');
  const flags = standing(p);
  if (!listMode || (hit && sameName(hit.name, p.name))) return { state: 'in', flags, reason: '' };

  const reason = hit ? `Name does not match the list (listed as ${hit.name})` : 'Not on the list';
  const requests = get<Record<string, JoinRequest>>(reqKey(id), {});
  const asked = requests[key];
  if (asked?.status === 'approved') return { state: 'in', flags: [...flags, 'approved by lecturer'], reason };
  if (asked?.status === 'rejected') return { state: 'rejected', flags, reason };
  if (!asked) set(reqKey(id), { ...requests, [key]: { ...p, reason, status: 'pending', at: Date.now() } });
  return { state: 'pending', flags, reason };
}

function admit(flags: string[]) {
  admitted = true;
  work = get<Work>(workKey(), { name: me!.name, answers: {}, flags, left: 0, started: false });
  order = srv || exam.shuffleQuestions === false ? items.map((_, i) => i) : shuffled(items.length, key);
  if (!srv) {
    const inside = get<Joined[]>(inKey(id), []);
    if (!inside.some((j) => j.key === key)) set(inKey(id), [...inside, { ...me!, key, flags, at: Date.now() }]);
  }
  persist();
  $('[data-me]').textContent = `${me!.name} · ${me!.id}`;
  $('[data-me]').hidden = false;
  watermark(me!.id);
  tools(`hallpass.pad.${id}.${key}`);
  battery(() => {
    if (view !== 'exam') return;
    persist();
    $('[data-warn]').hidden = false;
    $('[data-warn-text]').textContent = 'Your battery is below 20%. Plug in your phone if you can. Your answers are saved.';
  });
  $('[data-who]').textContent = `${me!.name} · ${me!.kind === 'matric' ? 'Matric' : 'Reg.'} ${me!.id}`;
  const w = (k: string, v: string | number | undefined | null) => document.querySelectorAll(`[data-w="${k}"]`).forEach((e) => (e.textContent = String(v ?? '') || '—'));
  w('name', me!.name);
  w('idlabel', me!.kind === 'matric' ? 'Matric number' : 'Registration number');
  w('id', me!.id);
  w('level', `${me!.level} level`);
  w('department', me!.department);
  w('faculty', facultyOf(me!.department));
  w('carryover', me!.carryover ? 'Yes' : 'No');
  w('course', `${exam.code} · ${exam.title}`);
  $('[data-w="line"]').textContent = [exam.semester && `${exam.semester} semester`, exam.session, exam.kind].filter(Boolean).join(' · ');
  w('code', exam.code);
  w('kind', exam.kind);
  w('when', when(exam) || 'To be announced');
  w('minutes', `${exam.minutes} minutes`);
  w('count', srv ? exam.questions : items.length);
  w('venue', venueMode ? exam.venue || 'At the exam hall' : 'From anywhere (online)');
  w('supervisor', exam.supervisor || 'Not named');
}

/* ---------- Writing ---------- */

const answered = (i: number) => !!work.answers[i];

const isMarked = (q: number) => !!work.marked?.includes(q);
const wasVisited = (q: number) => !!work.visited?.includes(q);

function palette() {
  const state = (q: number, i: number) => (isMarked(q) ? 'review' : answered(q) ? 'answered' : i === at || wasVisited(q) ? 'skipped' : 'new');
  const look: Record<string, string> = {
    answered: 'bg-[#14804a] text-white',
    review: 'bg-royal text-white',
    skipped: 'bg-[#f6c9ce] text-[#8f1f2c]',
    new: 'bg-line text-ink',
  };
  const count: Record<string, number> = { answered: 0, skipped: 0, review: 0, new: 0 };
  const buttons = order.map((q, i) => {
    const s = state(q, i);
    count[s]++;
    if (s === 'review' && answered(q)) count.answered++;
    const b = el('button', {
      type: 'button',
      textContent: String(i + 1),
      className: `relative flex aspect-square w-full cursor-pointer items-center justify-center rounded-full text-sm font-semibold ${look[s]} ${i === at ? 'ring-2 ring-ink ring-offset-2' : ''}`,
    });
    if (items[q].elective) b.append(el('span', { className: 'absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-white bg-sun' }));
    b.setAttribute('aria-label', `Question ${i + 1}, ${{ answered: 'answered', skipped: 'not answered', review: 'marked for review', new: 'not visited' }[s]}`);
    if (i === at) b.setAttribute('aria-current', 'true');
    b.addEventListener('click', () => { go(i); $<HTMLDialogElement>('[data-sheet]').close(); });
    return b;
  });
  document.querySelectorAll('[data-palette]').forEach((p) => p.replaceChildren(...buttons.map((b) => b.cloneNode(true) as HTMLElement)));
  document.querySelectorAll<HTMLElement>('[data-palette]').forEach((p) => p.querySelectorAll('button').forEach((b, i) => b.addEventListener('click', () => { go(i); $<HTMLDialogElement>('[data-sheet]').close(); })));
  document.querySelectorAll<HTMLElement>('[data-n]').forEach((n) => (n.textContent = String(count[n.dataset.n!])));
  const done = order.filter(answered).length;
  const picked = order.filter((q) => items[q].elective && answered(q)).length;
  $('[data-bar]').style.width = `${order.length ? (done / order.length) * 100 : 0}%`;
  const text = `${done} of ${order.length} answered${hasElectives ? ` · pick ${electiveNeed} elective (yellow dot)` : ''}`;
  document.querySelectorAll('[data-progress]').forEach((p) => (p.textContent = text));
}

function answer(q: number, v: string) {
  if (v) work.answers[q] = v;
  else delete work.answers[q];
  persist();
  palette();
}

function go(i: number) {
  at = i;
  const q = order[at];
  const item = items[q];
  work.visited = [...new Set([...(work.visited ?? []), q])];
  $('[data-qno]').textContent = `Q.${at + 1}`;
  $('[data-qtype]').textContent = item.type === 'theory' ? 'Written answer' : 'Multiple choice';
  $('[data-qmeta]').textContent = `${item.marks} mark${item.marks === 1 ? '' : 's'} · ${item.elective ? 'Elective' : 'Compulsory'}`;
  $('[data-jump-text]').textContent = `${at + 1} / ${order.length}`;
  const mark = $<HTMLButtonElement>('[data-mark]');
  mark.setAttribute('aria-pressed', String(isMarked(q)));
  $('[data-mark-text]').textContent = isMarked(q) ? 'Marked' : 'Mark for review';
  $('[data-clear]').hidden = !answered(q);
  $('[data-qtext]').textContent = item.text;
  const img = $<HTMLImageElement>('[data-qimage]');
  img.hidden = !item.image;
  if (item.image) void showPicture(img, item.image, srv?.token ?? '');

  const box = $('[data-answer]');
  box.replaceChildren();
  if (item.type !== 'theory') {
    const options = item.options.map((text, value) => ({ text, value })).filter((o) => o.text);
    const mix = item.type === 'objective' && exam.shuffleOptions !== false ? shuffled(options.length, `${key}-${q}`) : options.map((_, n) => n);
    mix.forEach((n, pos) => {
      const o = options[n];
      const label = el('label', { className: 'group flex cursor-pointer items-center gap-3 rounded-2xl border-2 border-line bg-white p-4 transition-colors hover:border-royal/40 has-checked:border-royal has-checked:bg-royal/5 has-focus-visible:outline-2 has-focus-visible:outline-offset-2' });
      const radio = el('input', { type: 'radio', name: 'choice', checked: work.answers[q] === String(o.value), className: 'sr-only' });
      radio.addEventListener('change', () => answer(q, String(o.value)));
      label.append(radio, el('span', { className: 'flex size-8 shrink-0 items-center justify-center rounded-lg bg-mist text-sm font-semibold group-has-checked:bg-royal group-has-checked:text-white', textContent: String.fromCharCode(65 + pos) }), el('span', { className: 'text-base sm:text-lg', textContent: o.text }));
      box.append(label);
    });
  } else if (item.format === 'photo') {
    const file = el('input', { type: 'file', accept: 'image/*', className: 'field' });
    file.setAttribute('aria-label', 'Photo of your written answer');
    const preview = el('img', { alt: 'Your answer', className: 'max-h-72 rounded-xl', hidden: !work.answers[q] });
    if (work.answers[q]) void showPicture(preview, work.answers[q], srv?.token ?? '');
    // Opening the camera sends the browser to the background; that is not cheating.
    file.addEventListener('click', () => (picking = true));
    file.addEventListener('cancel', () => (picking = false));
    file.addEventListener('change', async () => {
      picking = false;
      if (!file.files?.[0]) return;
      try {
        if (srv) {
          const blob = await shrinkToBlob(file.files[0]);
          noteSaved('Uploading the photo…');
          const id = idAt(q);
          if (!id) throw new Error('no id');
          const ref = await uploadPhotoAnswer(srv.token, id, blob);
          answer(q, ref);
          await showPicture(preview, ref, srv.token);
          noteSaved('Photo saved.');
        } else {
          preview.src = await shrinkImage(file.files[0]);
          answer(q, preview.src);
        }
        preview.hidden = false;
      } catch (e) {
        $('[data-saved]').textContent = e instanceof ApiError ? e.message : 'That file is not a picture.';
      }
    });
    box.append(file, preview);
  } else {
    const input = item.format === 'essay' ? el('textarea', { rows: 8 }) : el('input', { inputMode: item.format === 'number' ? 'decimal' : 'text' });
    input.className = 'field !py-3.5 text-base';
    input.value = work.answers[q] ?? '';
    input.setAttribute('aria-label', 'Your answer');
    input.addEventListener('input', () => answer(q, input.value));
    box.append(input);
  }
  $<HTMLButtonElement>('[data-prev]').disabled = at === 0;
  const last = at === order.length - 1;
  $<HTMLButtonElement>('[data-next]').hidden = last;
  $<HTMLButtonElement>('[data-finish]').hidden = !last;
  palette();
}

function score() {
  let got = 0, of = 0;
  items.forEach((q, i) => {
    if (q.type === 'theory' || (q.elective && !answered(i))) return;
    of += q.marks;
    if (work.answers[i] === String(q.correct)) got += q.marks;
  });
  return { got, of };
}

function submit(automatic: boolean) {
  if (submitted()) return;
  const chosen = order.filter((q) => items[q].elective && answered(q));
  if (!automatic) {
    if (electiveNeed && chosen.length > electiveNeed) {
      return alert(`You answered ${chosen.length} electives. Clear ${chosen.length - electiveNeed} before submitting: only ${electiveNeed} allowed.`);
    }
    const missing = order.filter((q) => !items[q].elective && !answered(q)).length;
    const short = hasElectives ? Math.max(0, electiveNeed - chosen.length) : 0;
    const notes = [missing && `${missing} compulsory unanswered`, short && `${short} elective still to choose`].filter(Boolean).join(', ');
    if (!confirm(`${notes ? `${notes}. ` : ''}Submit now? You cannot come back.`)) return;
  } else {
    chosen.slice(electiveNeed || chosen.length).forEach((q) => delete work.answers[q]);
  }
  if (srv) return void sendSubmit(automatic);
  const record: Submission = {
    name: work.name, matric, reg, department: me!.department, level: me!.level, carryover: me!.carryover,
    answers: work.answers, at: Date.now(), flags: [...work.flags, ...(work.left ? [`left screen ${work.left}×`] : []), ...(work.offline ? [`network dropped ${work.offline}×`] : [])],
  };
  if (!set(subsKey(id), [...get<Submission[]>(subsKey(id), []), record])) {
    return alert('Your answers could not be submitted. Keep this page open and call your invigilator.');
  }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  tick();
}

function tick() {
  // Students sign in on the exam site first.
  if (!me) return void location.replace(`/exam/${srv?.code ?? examCode(id)}`);
  if (!admitted) {
    const r = settle(me);
    if (r.state === 'pending') {
      $('[data-pending-reason]').textContent = 'Your details do not match the class list.';
      return show('pending');
    }
    if (r.state === 'rejected') return show('rejected');
    admit(r.flags);
  }
  const live = session();
  if (live?.cancelled) {
    $('[data-receipt]').hidden = true;
    $('[data-receipt-note]').hidden = true;
    $('[data-done]').textContent = 'This exam was cancelled by your lecturer. Do not write anything. Wait for instructions.';
    return show('done');
  }
  // The lecturer allowed a retake: their record of this attempt was cleared, so start again.
  if (!srv && saved && !localStorage.getItem(workKey()) && !submitted()) {
    work = { name: work.name, answers: {}, flags: [], left: 0, started: false };
    saved = false;
    persist();
  }
  const sub = submitted();
  if (sub) {
    const s = srv ? { got: srv.submission!.score?.got ?? 0, of: srv.submission!.score?.of ?? 0 } : score();
    const set$ = (k: string, v: string) => ($(`[data-r="${k}"]`).textContent = v);
    set$('name', sub.name);
    set$('id', sub.matric || sub.reg);
    set$('time', new Date(sub.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }));
    set$('count', srv ? `${srv.submission!.answered} of ${srv.submission!.total}` : `${Object.keys(sub.answers).length} of ${items.length}`);
    set$('code', srv ? srv.submission!.receipt : receiptCode(id, key, sub.at, sub.answers));
    $('[data-r-idlabel]').textContent = sub.matric ? 'Matric' : 'Reg.';
    $('[data-receipt]').hidden = false;
    $('[data-receipt-note]').hidden = false;
    $('[data-done]').textContent = `${work.name}, your answers were received at ${new Date(sub.at).toLocaleTimeString()}.${exam.showScore && s.of ? ` Objective score: ${s.got} of ${s.of}.` : ''}`;
    return show('done');
  }
  if (srv && work.started && !items.length) return show('wait'); // back after a refresh: the questions are being fetched
  const s = session();
  if (!s) return show('wait');
  const now = Date.now();
  if (now < s.opensAt) {
    $('[data-count]').textContent = clock(s.opensAt - now);
    return show('count');
  }
  const over = s.ended || now >= endsAt(s);
  if (!work.started) {
    const cutoff = s.opensAt + Math.max(1, Number(exam.late) || 0) * 60000;
    const late = now > cutoff;
    const needPin = venueMode && exam.hallPin !== false;
    const closed = over || late;
    $<HTMLButtonElement>('[data-view="ready"] button').disabled = closed;
    $('[data-ready-title]').textContent = closed ? 'Entry is closed' : needPin ? 'Enter the exam code' : 'The exam is open';
    $('[data-ready-note]').textContent = over ? 'This exam has ended.'
      : late ? 'The time to enter has passed, so you can no longer take this exam. See your invigilator.'
      : needPin ? 'Type the code shown in the exam hall.'
      : venueMode && s.venue && exam.verifyLocation !== false ? `Your location will be checked against ${s.venue.name || 'the venue'}.` : 'Good luck.';
    $('[data-ready-left]').hidden = closed;
    if (closed) $('[data-ready-error]').textContent = '';
    $('[data-ready-left]').textContent = `Entry closes in ${clock(cutoff - now)}. Enter your code before then.`;
    $('[data-pin-row]').hidden = closed || !needPin;
    return show('ready');
  }
  if (over) return srv ? void timeUp() : submit(true);
  $('[data-paused]').hidden = !s.pausedAt;
  $('[data-paused-text]').textContent = s.pauseReason ? `Reason: ${s.pauseReason}. Your time is stopped and your answers are safe.` : 'Your time is stopped and your answers are safe.';
  const left = endsAt(s) - now;
  $('[data-clock-text]').textContent = clock(left);
  $('[data-clock]').dataset.low = left < 120000 ? 'danger' : left < 600000 ? 'warn' : '';
  if (now - (work.seen ?? 0) > 5000) persist();
  if (view !== 'exam') {
    show('exam');
    go(at);
  }
}

/** A refresh or a new phone: take back what the server holds, without overwriting anything newer on this device. */
async function restore() {
  try {
    const w = await pullWork(srv!);
    const idx = (qid: string) => items.findIndex((q) => (q as Question & { id?: string }).id === qid);
    for (const [qid, v] of Object.entries(w.answers)) { const i = idx(qid); if (i >= 0 && !work.answers[i]) work.answers[i] = v; }
    work.left = Math.max(work.left, w.left);
    work.offline = Math.max(work.offline ?? 0, w.offline);
    if (!work.marked?.length) work.marked = w.marked.map(idx).filter((i) => i >= 0);
    if (!work.visited?.length) work.visited = w.visited.map(idx).filter((i) => i >= 0);
    // what the server has is what it has: anything newer here still gets sent
    persist();
  } catch { /* offline: carry on with the copy on this device */ }
}

let loading = false;
async function load(body: object) {
  loading = true;
  try {
    items = await enterServer(srv!, body);
    order = items.map((_, i) => i);
    await restore();
  } finally { loading = false; }
}

function enter(p: Person) {
  me = p;
  admitted = false;
  sessionStorage.setItem(meKey, JSON.stringify(p));
  tick();
}

theme();

if (!exam || (!srv && !items.length)) {
  show('missing');
} else {
  $('[data-title]').textContent = `${exam.code} · ${exam.title}`;
  const rules = [
    exam.instructions,
    hasElectives && `Answer every compulsory question and ${electiveNeed} elective.`,
    strikes ? `Leaving this screen ${strikes} times submits your exam.` : 'Leaving this screen is recorded.',
  ].filter(Boolean) as string[];
  $('[data-rules]').replaceChildren(...rules.map((textContent) => el('li', { textContent })));

  $('[data-retry]').addEventListener('click', () => {
    if (me) {
      const { [key]: _gone, ...rest } = get<Record<string, JoinRequest>>(reqKey(id), {});
      set(reqKey(id), rest);
    }
    sessionStorage.removeItem(meKey);
    me = null;
    tick(); // sends them back to sign in
  });

  $<HTMLFormElement>('[data-view="ready"]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const s = session();
    if (!s) return;
    const note = $('[data-ready-error]');
    if (srv) {
      if (exam.fullScreen) document.documentElement.requestFullscreen?.().catch(() => {});
      note.textContent = 'Checking…';
      try {
        let location: { lat: number; lng: number; accuracy: number } | undefined;
        if (venueMode && exam.verifyLocation !== false) {
          try { const c = await locate(); location = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }; } catch { /* the server notes that it was not shared */ }
        }
        await load({ pin: String((e.target as HTMLFormElement).pin?.value ?? '').trim(), location });
        work.started = true;
        persist();
        note.textContent = '';
        tick();
      } catch (err) { note.textContent = (err as Error).message; }
      return;
    }
    if (venueMode && exam.hallPin !== false && (e.target as HTMLFormElement).pin.value.trim() !== s.pin) {
      note.textContent = 'That code is not correct.';
      return;
    }
    if (exam.fullScreen) document.documentElement.requestFullscreen?.().catch(() => {});
    if (venueMode && s.venue && exam.verifyLocation !== false) {
      note.textContent = 'Checking your location…';
      try {
        const c = await locate();
        const away = metresBetween(s.venue, { lat: c.latitude, lng: c.longitude });
        if (away > s.venue.radius + c.accuracy) work.flags.push(`${Math.round(away)} m from venue`);
      } catch {
        work.flags.push('location not shared');
      }
      note.textContent = '';
    }
    work.started = true;
    persist();
    tick();
  });

  $('[data-mark]').addEventListener('click', () => {
    const q = order[at];
    const m = new Set(work.marked ?? []);
    m.has(q) ? m.delete(q) : m.add(q);
    work.marked = [...m];
    persist();
    go(at);
  });
  $('[data-clear]').addEventListener('click', () => { answer(order[at], ''); go(at); });
  const sheet = $<HTMLDialogElement>('[data-sheet]');
  $('[data-jump]').addEventListener('click', () => { if (!matchMedia('(min-width:1024px)').matches) sheet.showModal(); });
  $('[data-sheet-close]').addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  $('[data-prev]').addEventListener('click', () => go(at - 1));
  $('[data-next]').addEventListener('click', () => go(at + 1));
  document.querySelectorAll('[data-submit]').forEach((b) => b.addEventListener('click', () => submit(false)));

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || view !== 'exam' || picking || session()?.pausedAt) return;
    work.left++;
    persist();
    if (strikes && work.left >= strikes) return submit(true);
    const warn = $('[data-warn]');
    warn.hidden = false;
    $('[data-warn-text]').textContent = strikes ? `You left the exam screen. ${strikes - work.left} more and your exam is submitted.` : 'You left the exam screen. This has been recorded.';
  });

  window.addEventListener('offline', () => {
    if (view !== 'exam') return;
    work.offline = (work.offline ?? 0) + 1;
    persist();
    const warn = $('[data-warn]');
    warn.hidden = false;
    $('[data-warn-text]').textContent = 'You have lost your internet connection. Keep answering: your answers are saved on this device.';
  });
  window.addEventListener('online', () => {
    if (view === 'exam') $('[data-warn-text]').textContent = 'You are back online.';
    queuePush(0);
    void check();
  });

  me = JSON.parse(sessionStorage.getItem(meKey) ?? 'null');
  tick();
  setInterval(tick, 500);
  if (srv) {
    void follow(false); // back after a refresh: fetch the questions straight away
    planCheck();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) void flush(); // the phone may close the page while it is in the background
      else if (Date.now() - srv.heardAt > 5000) void check();
    });
  }
}

/* ---------- Checking with the server ---------- */

/** How long to wait between checks. Every phone uses its own mobile data, and hundreds check at once, so ask only as often as needed. */
function checkEvery(): number {
  if (srv!.submission) return 60_000; // only a retake can still change anything
  return work.started && items.length && !session()?.pausedAt ? 15_000 : 8_000; // writing : waiting for approval, the start or the end of a pause
}
function planCheck() {
  clearTimeout(checkTimer);
  checkTimer = window.setTimeout(() => {
    // A save a moment ago already brought the news.
    if (!queued() && Date.now() - srv!.heardAt < checkEvery() * 0.6) return planCheck();
    void check();
  }, checkEvery() * (0.85 + Math.random() * 0.3)); // spread out, so phones do not all ask at the same moment
}
async function check() {
  if (!srv || checking) return;
  checking = true;
  try {
    const had = !!srv.submission; // read before asking: a submit may finish while the question is on its way
    const ok = await refresh(srv);
    retryQueued();
    if (srv.lost) return void location.replace(`/exam/${srv.code}`);
    if (ok) await follow(had);
  } finally { checking = false; planCheck(); }
}
/** Acts on what the server said. `had`: this phone already held a submitted record when it asked. */
async function follow(had: boolean) {
  if (!srv) return;
  if (srv.submittedOnServer && !srv.submission) await adopt(); // submitted from another phone, or by the sweep
  else if (had && !srv.submittedOnServer && srv.submission) { // the lecturer allowed a retake
    srv.submission = null; srv.synced = {}; srv.sentCounters = '';
    work = { name: work.name, answers: {}, flags: [], left: 0, started: true };
    persist();
  }
  if (srv.status === 'in' && srv.entered && !items.length && !loading && ['open', 'paused'].includes(srv.clockState)) {
    try { await load({}); work.started = true; persist(); } catch { /* try again on the next round */ }
  }
}
