// The student's side of the server: look up an exam by its code, sign in, and keep the secret attempt token.
// A student has no account. The token belongs to one exam on one device and lives only in this tab's session storage.
import { apiBase, ApiError } from './api';

export interface PublicExam {
  id: string; code: string; state: string; serverTime: number; opensAt: string | null; endsAt: string | null;
  title: string; courseCode: string; date: string; time: string; minutes: number; mode: 'remote' | 'venue'; venue: string; questions: number;
  eligibility: 'list' | 'open'; accessCodeRequired: boolean; departments: string[]; instructions: string; strikes: number; electiveCount: number;
  semester: string; session: string; kind: string; supervisor: string; late: number; shuffleOptions: boolean;
  hallPin: boolean; verifyLocation: boolean; fullScreen: boolean; hasElectives: boolean;
}
export interface AttemptState {
  status: 'pending' | 'in' | 'rejected'; reason: string; state: string; serverTime: number; entered: boolean;
  opensAt: string | null; endsAt: string | null; paused: boolean; pauseReason: string; entryClosesAt: string | null; student: { name: string; id: string };
}

export const tokenKey = (id: string) => `hallpass.tok.${id}`;
export const codeKey = (id: string) => `hallpass.code.${id}`;

/** On weak mobile data a request can hang for minutes. Give up after this long and try again. */
const TIMEOUT_MS = 20_000;

async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, token = ''): Promise<T> {
  let res: Response, data: any;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers['x-attempt-token'] = token;
    const text = body === undefined ? undefined : JSON.stringify(body);
    // Leaving the page must not cut off a save. Browsers only allow this for small requests.
    const keepalive = method !== 'GET' && document.hidden && (text?.length ?? 0) < 15_000;
    res = await fetch(apiBase + path, { method, headers, body: text, signal: stop.signal, ...(keepalive ? { keepalive } : {}) });
    data = await res.json().catch((e) => { if (stop.signal.aborted || res.ok) throw e; return {}; });
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the HallPass server. Check your internet connection and try again.');
  } finally { clearTimeout(timer); }
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? 'Something went wrong.', e.fields ?? {}, e.retryAfterSeconds ?? 0, e);
  }
  return data as T;
}

export const lookupExam = (code: string) => call<PublicExam>('GET', `/v1/exams/by-code/${encodeURIComponent(code.trim().toUpperCase())}`);
export const signIn = (code: string, person: object) => call<{ token: string; status: 'pending' | 'in'; reason: string; state: string; id: string; student: { name: string; id: string }; serverTime: number }>('POST', `/v1/exams/by-code/${encodeURIComponent(code)}/signin`, person);
export const attemptState = (token: string) => call<AttemptState>('GET', '/v1/attempt/state', undefined, token);
export const enterExam = (token: string, body: object) => call<{ questions: any[]; endsAt: string; serverTime: number; shuffleOptions: boolean; electiveCount: number; strikes: number }>('POST', '/v1/attempt/enter', body, token);

/** A device id so the server can tell a new phone from a refresh. Kept for the browser's life, not tied to a person. */
export function deviceId(): string {
  try {
    let d = localStorage.getItem('hallpass.device');
    if (!d) { d = crypto.randomUUID(); localStorage.setItem('hallpass.device', d); }
    return d;
  } catch { return ''; }
}

export interface WorkSnapshot { answers: Record<string, string>; left: number; offline: number; marked: string[]; visited: string[]; submitted: Submission | null }
export interface Submission { submittedAt: string; kind: 'manual' | 'auto'; receipt: string; answered: number; total: number; score?: { got: number; of: number } }
export const getWork = (token: string) => call<WorkSnapshot>('GET', '/v1/attempt/work', undefined, token);
export const putWork = (token: string, body: object) => call<{ saved: number; state?: AttemptState }>('PUT', '/v1/attempt/answers', body, token);
export const submitWork = (token: string, body: object) => call<{ submission: Submission }>('POST', '/v1/attempt/submit', body, token);
