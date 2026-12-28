// Talks to the HallPass server. The address comes from PUBLIC_API_URL at build time: "/" means the same address as the website
// (on Vercel). Default: the local dev server.
export const apiBase: string = ((import.meta.env.PUBLIC_API_URL as string | undefined) || 'http://localhost:3000').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields: Record<string, string> = {}, public retryAfter = 0, public extra: any = {}) { super(message); }
}

export async function api<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(apiBase + path, { method, credentials: 'include', headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the HallPass server. Check that it is running, then try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? 'Something went wrong.', e.fields ?? {}, e.retryAfterSeconds ?? 0, e);
  }
  return data as T;
}

/** Same rule as the server, so people see the problem before sending. The server checks again. */
export function passwordProblem(p: string, email = ''): string {
  if (p.length < 10) return 'Use at least 10 characters.';
  if (!/[a-z]/i.test(p) || !/\d/.test(p)) return 'Use letters and at least one number.';
  const local = email.split('@')[0] ?? '';
  if (local.length > 3 && p.toLowerCase().includes(local.toLowerCase())) return 'Do not put your email name in the password.';
  return '';
}

export interface AdminUser { id: string; email: string; name: string; role: 'admin' | 'lecturer'; status: 'unverified' | 'active' | 'suspended'; institution: string; createdAt: string }
