import { expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';

it('applies migrations once and is safe to run again', async () => {
  const db = await openPglite();
  expect((await migrate(db)).length).toBeGreaterThan(0);
  expect(await migrate(db)).toEqual([]);
  const tables = (await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")).map((r) => r.table_name);
  expect(tables).toEqual(expect.arrayContaining(['users', 'sessions', 'email_tokens', 'settings', 'audit']));
  await db.close();
});
