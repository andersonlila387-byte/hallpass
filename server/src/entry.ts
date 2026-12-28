import { randomInt } from 'node:crypto';

/** "csc 21-001" and "CSC/21/001" are the same number. */
export const normId = (s: string) => s.toUpperCase().trim().replace(/[\s.\-\\/]+/g, '/');

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}'\s-]/gu, ' ').split(/\s+/).filter(Boolean);

/** Same person, whatever the order of names or a missing middle name. */
export function sameName(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return false;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  if (small.length < 2) return small.length === big.length && small[0] === big[0];
  return small.every((w) => big.includes(w));
}

export interface SessionRow {
  opens_at: Date; ends_at: Date; pin: string; paused_at: Date | null; pause_reason: string;
  paused_ms: string | number; extra_ms: string | number; ended_at?: Date | null; ended: boolean; cancelled: boolean; venue: { name?: string; lat: number; lng: number; radius: number } | null;
}
export type RunState = 'waiting' | 'countdown' | 'open' | 'paused' | 'ended' | 'cancelled';

/** When the exam really ends: the planned end, plus any time the clock was stopped. */
export const endMs = (s: SessionRow, now = Date.now()) =>
  s.ends_at.getTime() + Number(s.paused_ms) + Number(s.extra_ms) + (s.paused_at ? now - s.paused_at.getTime() : 0);

export function stateOf(s: SessionRow | null, now = Date.now()): RunState {
  if (!s) return 'waiting';
  if (s.cancelled) return 'cancelled';
  if (s.ended || now >= endMs(s, now)) return 'ended';
  if (now < s.opens_at.getTime()) return 'countdown';
  if (s.paused_at) return 'paused';
  return 'open';
}

export const newPin = () => String(randomInt(1000, 10000));

export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The same student always gets the same question order, different from their neighbour's. */
export function shuffled(n: number, seed: string): number[] {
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

/** Simple in-memory limiter for sign-in tries, for one always-on server. With several copies `countTry` in limits.ts is used instead. */
const seen = new Map<string, number[]>();
export function tooMany(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (seen.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  seen.set(key, list);
  if (seen.size > 50_000) for (const [k, v] of seen) if (!v.some((t) => now - t < windowMs)) seen.delete(k);
  return list.length > max;
}
export const resetLimiter = () => seen.clear();

/** Setting helpers: the Create exam form stores toggles as booleans and text as strings. */
export const flag = (s: Record<string, any>, k: string, fallback: boolean) => (k in s ? !!s[k] : fallback);

/** Students who get extra time are named in the exam settings, by matric or registration number. */
export function hasExtraTime(settings: Record<string, any>, ...ids: string[]): boolean {
  const list = String(settings.extraList ?? '').split(/[,;\n]+/).flatMap((chunk) => {
    const parts = chunk.trim().split(/\s+/).filter(Boolean);
    // 'CSC/21/001 CSC/21/002' is two numbers; 'csc 21 002' is one typed with spaces
    return parts.length > 1 && parts.every((p) => /[\/-]/.test(p)) ? parts : [chunk];
  }).map(normId).filter(Boolean);
  return ids.filter(Boolean).some((i) => list.includes(normId(i)));
}

/** What a student's phone needs to know about the exam right now. Sent for a check, and with every save so a save needs no extra check. */
export function studentState(a: { status: string; reason: string; entered_at: Date | null; submitted_at: Date | null; student_key: string; matric: string; reg: string; name: string }, s: SessionRow | null, settings: Record<string, any>, now = Date.now()) {
  const late = Math.max(1, Number(settings.late) || 0);
  return {
    status: a.status, reason: a.status === 'pending' ? a.reason : '', state: stateOf(s, now), serverTime: now, entered: !!a.entered_at, submitted: !!a.submitted_at,
    opensAt: s?.opens_at ?? null, endsAt: s ? new Date(personalEndMs(s, settings, [a.student_key, a.matric, a.reg], now)) : null, paused: !!s?.paused_at, pauseReason: s?.paused_at ? s.pause_reason : '',
    entryClosesAt: s ? new Date(s.opens_at.getTime() + late * 60_000) : null,
    student: { name: a.name, id: a.student_key },
  };
}

/** This student's own end time: the exam's end, plus the extra minutes they were given (a share of the planned length). */
export function personalEndMs(s: SessionRow, settings: Record<string, any>, ids: string[], now = Date.now()): number {
  const base = endMs(s, now);
  const pct = Math.min(100, Math.max(0, Number(settings.extraPercent) || 0));
  return pct && hasExtraTime(settings, ...ids) ? base + Math.round((s.ends_at.getTime() - s.opens_at.getTime()) * pct / 100) : base;
}
