import { ZodError, type ZodType } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

/** Parses a request body or query. Throws a 400 listing what is wrong. */
export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  throw new HttpError(400, 'invalid_input', 'Some details are not right.', { fields: fieldErrors(r.error) });
}

const fieldErrors = (e: ZodError) => Object.fromEntries(e.issues.map((i) => [i.path.join('.') || 'body', i.message]));
