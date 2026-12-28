// Lets the exam room (take.ts) run from the server. The student's device holds only a secret token.
// Everything else (who is allowed in, the hall code, the clock, the questions) comes from the server and is kept in memory here,
// never written over the lecturer's own copies in this browser.
import { ApiError } from './api';
import { attemptState, enterExam, lookupExam, tokenKey, codeKey, getWork, putWork, submitWork, type AttemptState, type Submission, type WorkSnapshot } from './entry-api';
import type { Question, Session } from './store';

/* What this device keeps so a lost connection does not lock the student out: the exam page details, the last clock
   from the server, and the student's own questions (never any answers or marks). */
interface Cache { exam?: any; st?: AttemptState; at?: number; questions?: any[] }
const cacheKey = (id: string) => `hallpass.cache.${id}`;
function readCache(id: string): Cache | null { try { return JSON.parse(localStorage.getItem(cacheKey(id)) ?? 'null'); } catch { return null; } }
function writeCache(id: string, patch: Cache) { try { localStorage.setItem(cacheKey(id), JSON.stringify({ ...readCache(id), ...patch })); } catch { /* storage full: carry on without */ } }
export const dropCache = (id: string) => { try { localStorage.removeItem(cacheKey(id)); } catch { /* ignore */ } };

export interface Srv {
  token: string; code: string; exam: any; status: 'pending' | 'in' | 'rejected'; reason: string; studentId: string;
  session: Session | null; entered: boolean; lost: boolean; offset: number; clockState: string;
  submittedOnServer: boolean; submission: Submission | null; synced: Record<string, string>; sentCounters: string; cid: string;
  heardAt: number; // when the server last told us about the exam (this device's clock)
}

const toLocal = (iso: string | null, offset: number) => (iso ? Date.parse(iso) + offset : 0);

function mirror(srv: Srv, st: AttemptState) {
  srv.heardAt = Date.now();
  srv.offset = Date.now() - st.serverTime; // the server's clock, not this phone's
  srv.status = st.status;
  srv.reason = st.reason;
  srv.entered = st.entered;
  srv.studentId = st.student.id;
  srv.clockState = st.state;
  srv.submittedOnServer = !!st.submitted;
  if (st.state === 'waiting' || !st.opensAt) { srv.session = null; return; }
  srv.session = {
    // While paused the server's end keeps moving away; the exam room adds the same growth from the moment of this poll, so it stays in step.
    opensAt: toLocal(st.opensAt, srv.offset), endsAt: toLocal(st.endsAt, srv.offset), ended: st.state === 'ended', cancelled: st.state === 'cancelled',
    ...(st.paused ? { pausedAt: Date.now(), pauseReason: st.pauseReason } : {}),
    pin: '', venue: srv.exam.mode !== 'remote' ? { name: srv.exam.venue, lat: 0, lng: 0, radius: 0 } : undefined,
  };
}

/** Returns null when this visit has no server sign-in (an old local exam). */
export async function bootServer(id: string): Promise<Srv | null> {
  const token = sessionStorage.getItem(tokenKey(id)), code = sessionStorage.getItem(codeKey(id));
  if (!token || !code) return null;
  const srv: Srv = { token, code, exam: null, status: 'pending', reason: '', studentId: '', session: null, entered: false, lost: false, offset: 0, clockState: 'waiting', submittedOnServer: false, submission: null, synced: {}, sentCounters: '', cid: id, heardAt: 0 };
  try {
    const p = await lookupExam(code);
    srv.exam = {
      id: p.id, title: p.title, code: p.courseCode, date: p.date, time: p.time, minutes: p.minutes, mode: p.mode, venue: p.venue,
      instructions: p.instructions, strikes: p.strikes, electiveCount: p.electiveCount, verifyLocation: p.verifyLocation, hallPin: p.hallPin,
      fullScreen: p.fullScreen, semester: p.semester, session: p.session, kind: p.kind, supervisor: p.supervisor, late: p.late,
      shuffleOptions: p.shuffleOptions, shuffleQuestions: false, hasElectives: p.hasElectives, questions: p.questions,
      showScore: false, items: [], departments: p.departments, eligibility: p.eligibility,
    };
    const st = await attemptState(token);
    mirror(srv, st);
    writeCache(id, { exam: srv.exam, st, at: Date.now() });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) srv.lost = true; // another phone took over, or the token is old
    else {
      // No connection: carry on from the copy kept on this device, with the clock moved forward by the time that has passed.
      const c = readCache(id);
      if (c?.exam && c.st && c.at) {
        srv.exam = c.exam;
        mirror(srv, { ...c.st, serverTime: c.st.serverTime + (Date.now() - c.at) });
        srv.heardAt = 0; // from this device's memory, not from the server
      } else if (!srv.exam) srv.lost = true;
    }
  }
  return srv;
}

/** Asks the server how the exam stands. Returns false when the network is down: the clock keeps running from the last good time. */
export async function refresh(srv: Srv): Promise<boolean> {
  try { const st = await attemptState(srv.token); mirror(srv, st); srv.lost = false; writeCache(srv.cid, { st, at: Date.now() }); return true; }
  catch (e) { if (e instanceof ApiError && e.status === 401) srv.lost = true; return false; }
}

/** Hall code and location are checked on the server. Returns the questions, in this student's own order, without answers. */
export async function enter(srv: Srv, body: object): Promise<Question[]> {
  let r: Awaited<ReturnType<typeof enterExam>> | { questions: any[] };
  try {
    r = await enterExam(srv.token, body);
    writeCache(srv.cid, { questions: r.questions });
  } catch (e) {
    const kept = readCache(srv.cid)?.questions;
    if (e instanceof ApiError && e.status === 0 && kept?.length) r = { questions: kept }; // offline: the questions this student already had
    else throw e;
  }
  srv.entered = true;
  return r.questions.map((q) => ({ type: q.type, text: q.text, image: q.image ?? '', options: q.options ?? [], correct: -1, answer: '', format: q.format, marks: q.marks, elective: !!q.elective, id: q.id }) as Question);
}

/** What the student has written and the submitted record, from the server. Becomes the starting point for what has been synced. */
export async function pullWork(srv: Srv): Promise<WorkSnapshot> {
  const w = await getWork(srv.token);
  srv.synced = { ...w.answers };
  srv.submission = w.submitted;
  return w;
}

export interface Counters { left: number; offline: number; marked: string[]; visited: string[] }

/** Sends only what changed since the last good save. Throws when the network is down: the caller tries again later. */
export async function pushWork(srv: Srv, answers: Record<string, string>, c: Counters): Promise<boolean> {
  const diff: Record<string, string> = {};
  for (const [id, v] of Object.entries(answers)) if (srv.synced[id] !== v) diff[id] = v;
  for (const id of Object.keys(srv.synced)) if (!(id in answers)) diff[id] = '';
  const sig = JSON.stringify(c);
  if (!Object.keys(diff).length && sig === srv.sentCounters) return false;
  const { state } = await putWork(srv.token, { answers: diff, ...c });
  if (state && !srv.submission) { mirror(srv, state); writeCache(srv.cid, { st: state, at: Date.now() }); } // a save also tells us how the exam stands
  for (const [id, v] of Object.entries(diff)) { if (v === '') delete srv.synced[id]; else srv.synced[id] = v; }
  srv.sentCounters = sig;
  return true;
}

export async function submitServer(srv: Srv, answers: Record<string, string>, automatic: boolean, c: Counters): Promise<Submission> {
  const r = await submitWork(srv.token, { answers, automatic, ...c });
  srv.submission = r.submission;
  srv.submittedOnServer = true;
  srv.synced = { ...answers };
  dropCache(srv.cid);
  return r.submission;
}
