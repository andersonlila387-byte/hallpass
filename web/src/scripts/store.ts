// Stand-in for the server: everything is kept in this browser, so the lecturer page
// and the student page only see each other when both are open on the same device.
import { STORE_KEY } from '../data/exams';
import { departments } from '../data/departments';

export interface Question {
  type: 'objective' | 'truefalse' | 'theory';
  text: string;
  image: string;
  options: string[];
  correct: number;
  answer: string;
  rubric?: string; // theory marking criteria, one per line, like "Definition: 2"
  format: 'short' | 'essay' | 'number' | 'photo';
  marks: number;
  elective: boolean;
}

export interface Session {
  opensAt: number;
  endsAt: number;
  ended: boolean;
  cancelled?: boolean;
  pausedAt?: number; // set while the lecturer has stopped the clock
  pauseReason?: string;
  pauses?: { at: number; ms: number; reason: string }[];
  pin: string;
  venue?: { name: string; lat: number; lng: number; radius: number };
}

/** One row of an uploaded class list. A student has a matric number, a registration number, or both. */
export interface Student {
  matric: string;
  reg: string;
  name: string;
  department: string;
  level: string;
}

/** What a student types on the join form. */
export interface Person {
  name: string;
  id: string; // the number they typed, already tidied
  kind: 'matric' | 'reg';
  department: string;
  level: string;
  carryover: boolean;
}

export interface JoinRequest extends Person {
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  at: number;
}

export interface Joined extends Person {
  key: string;
  flags: string[];
  at: number;
}

export interface Submission {
  name: string;
  matric: string;
  reg: string;
  department: string;
  level: string;
  carryover: boolean;
  answers: Record<string, string>;
  at: number;
  flags: string[];
}

export function get<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '') as T;
  } catch {
    return fallback;
  }
}

export function set(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const sessionKey = (id: string) => `hallpass.session.${id}`;
export const subsKey = (id: string) => `hallpass.subs.${id}`;
export const reqKey = (id: string) => `hallpass.req.${id}`;
export const inKey = (id: string) => `hallpass.in.${id}`;

/** "csc 21-001" and "CSC/21/001" are the same number. */
export const normId = (s: string) => s.toUpperCase().trim().replace(/[\s.\-\\/]+/g, '/');

const words = (s: string) => s.toLowerCase().replace(/[^a-z'\s-]/g, ' ').split(/\s+/).filter(Boolean);

/** Same person, whatever the order of names or a missing middle name. */
export function sameName(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return false;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  if (small.length < 2) return small.length === big.length && small[0] === big[0];
  return small.every((w) => big.includes(w));
}

const q = (part: Partial<Question>): Question => ({
  type: 'objective', text: '', image: '', options: [], correct: -1, answer: '', format: 'short', marks: 1, elective: false, ...part,
});

export function findExam(id: string): any {
  const saved = get<any[]>(STORE_KEY, []).find((x) => x.id === id);
  if (saved) return saved;
  return undefined;
}

/** Highest score possible: every compulsory question plus the best allowed electives. */
export function maxMarks(items: Question[], electiveCount: number): number {
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const electives = items.filter((x) => x.elective).map((x) => x.marks).sort((a, b) => b - a);
  return sum(items.filter((x) => !x.elective).map((x) => x.marks)) + sum(electives.slice(0, electiveCount || electives.length));
}

export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

export function locate(): Promise<GeolocationCoordinates> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('unsupported'));
    navigator.geolocation.getCurrentPosition((p) => resolve(p.coords), reject, { enableHighAccuracy: true, timeout: 15000 });
  });
}

/** Photos are scaled down so they fit in browser storage. */
export async function shrinkImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1100 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

