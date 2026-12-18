import type { Db } from './db.js';

export interface Platform { name: string; supportEmail: string; openSignup: boolean; verifyEmail: boolean }
export interface Limits { maxStudents: number; examsPerDay: number; aiCalls: number; signupsPerHour: number }

export const defaultPlatform: Platform = { name: 'HallPass', supportEmail: '', openSignup: true, verifyEmail: true };
export const defaultLimits: Limits = { maxStudents: 2000, examsPerDay: 5, aiCalls: 3000, signupsPerHour: 5 };

export async function getSetting<T extends object>(db: Db, key: string, fallback: T): Promise<T> {
  const rows = await db.query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
  return { ...fallback, ...(rows[0]?.value ?? {}) };
}

export async function putSetting(db: Db, key: string, value: object) {
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
}
