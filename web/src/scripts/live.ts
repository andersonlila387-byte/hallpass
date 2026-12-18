// What the Live monitor pages share: reading an exam's students and its state.
import './dash-live';
import { findExam, get, set, sessionKey, subsKey, inKey, type Session, type Joined, type Submission } from './store';

export const SEEN_LIMIT = 30000; // a writing student silent for this long has a network problem

export interface Work { name: string; answers: Record<string, string>; flags: string[]; left: number; started: boolean; seen?: number; offline?: number }
export type Status = 'Waiting' | 'Writing' | 'Submitted';
export interface Row {
  key: string; name: string; number: string; dept: string; level: string; carryover: boolean;
  status: Status; answered: number; total: number; warns: string[]; seen: number;
  network: boolean; screen: boolean; other: boolean; problem: boolean; retook: boolean;
}

export const workKey = (id: string, key: string) => `hallpass.work.${id}.${key}`;
export const oldKey = (id: string) => `hallpass.old.${id}`;

/** Exams that have been started at least once, from this device's storage. */
export const sessionIds = () =>
  Object.keys(localStorage).filter((k) => k.startsWith('hallpass.session.')).map((k) => k.slice('hallpass.session.'.length)).filter((id) => findExam(id));

export type Phase = 'Not started' | 'Countdown' | 'Running' | 'Ended' | 'Cancelled';
export function phaseOf(s: Session | null, now = Date.now()): Phase {
  if (!s) return 'Not started';
  if (s.cancelled) return 'Cancelled';
  if (s.ended || now >= s.endsAt) return 'Ended';
  return now < s.opensAt ? 'Countdown' : 'Running';
}

/** "9:05 AM", with the day in front when it is not today. */
export function when(t: number): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

export function ago(t: number): string {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 5 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : when(t);
}

export function rowsFor(id: string): Row[] {
  const exam = findExam(id);
  const total = exam.items.length;
  const subs = get<Submission[]>(subsKey(id), []);
  const joined = get<Joined[]>(inKey(id), []);
  const old = get<{ key: string }[]>(oldKey(id), []);
  const now = Date.now();
  const s = get<Session | null>(sessionKey(id), null);
  const running = phaseOf(s, now) === 'Running';
  const list: Row[] = [];

  const build = (key: string, name: string, number: string, dept: string, level: string, carryover: boolean, sub: Submission | undefined, work: Work | null, flags: string[], joinedAt: number): Row => {
    const answers = sub?.answers ?? work?.answers ?? {};
    const warns = [...new Set([...(sub?.flags ?? []), ...flags, ...(work?.flags ?? []), ...(!sub && work?.left ? [`left screen ${work.left}×`] : []), ...(!sub && work?.offline ? [`network dropped ${work.offline}×`] : [])])].filter((w) => w !== 'approved by lecturer');
    const status: Status = sub ? 'Submitted' : work?.started ? 'Writing' : 'Waiting';
    const seen = sub ? sub.at : work?.seen ?? joinedAt;
    const silent = status === 'Writing' && running && now - seen > SEEN_LIMIT;
    const network = silent || warns.some((w) => w.startsWith('network dropped'));
    const screen = warns.some((w) => w.startsWith('left screen'));
    const other = warns.some((w) => !w.startsWith('network dropped') && !w.startsWith('left screen'));
    return {
      key, name, number, dept, level, carryover, status, answered: Object.values(answers).filter(Boolean).length, total, warns, seen,
      network: network, screen, other, problem: network || screen || other, retook: old.some((o) => o.key === key),
    };
  };

  for (const j of joined) {
    const sub = subs.find((x) => x.matric === j.key || x.reg === j.key);
    list.push(build(j.key, j.name, `${j.kind === 'matric' ? 'Matric' : 'Reg.'} ${j.id}`, j.department, j.level, j.carryover, sub, get<Work | null>(workKey(id, j.key), null), j.flags, j.at));
  }
  for (const sub of subs) {
    const key = sub.matric || sub.reg;
    if (list.some((r) => r.key === key)) continue;
    list.push(build(key, sub.name, `${sub.matric ? 'Matric' : 'Reg.'} ${key}`, sub.department, sub.level, sub.carryover, sub, null, [], sub.at));
  }
  return list;
}

/** Counts for one exam, for the overview. */
export function countsFor(id: string) {
  const rows = rowsFor(id);
  return {
    joined: rows.length,
    writing: rows.filter((r) => r.status === 'Writing').length,
    submitted: rows.filter((r) => r.status === 'Submitted').length,
    problems: rows.filter((r) => r.problem).length,
    network: rows.filter((r) => r.network).length,
  };
}

/**
 * Lets these students write again. Their old answers are kept in a record the lecturer can still reach,
 * and their attempt is cleared so the student page starts them fresh.
 */
export function allowRetake(id: string, keys: string[]) {
  const subs = get<Submission[]>(subsKey(id), []);
  const old = get<any[]>(oldKey(id), []);
  for (const key of keys) {
    const sub = subs.find((x) => x.matric === key || x.reg === key);
    old.push({ key, at: Date.now(), submission: sub ?? null, work: get<Work | null>(workKey(id, key), null) });
    localStorage.removeItem(workKey(id, key));
  }
  set(subsKey(id), subs.filter((x) => !keys.includes(x.matric) && !keys.includes(x.reg)));
  set(oldKey(id), old);
}
