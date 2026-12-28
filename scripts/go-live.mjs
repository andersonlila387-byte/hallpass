// Run once by the owner: node scripts/go-live.mjs
// Adds the free Neon database (you accept Neon's terms) and makes the secret settings for the live site.
// The secrets are saved only in a file in your Documents folder and in Vercel. They are never printed, except the set-up code.
import { spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const win = process.platform === 'win32';
const vc = win ? join(process.env.APPDATA, 'npm/node_modules/vercel/dist/vc.js') : null;
const vercel = (args, opts) => (win ? spawnSync(process.execPath, [vc, ...args], opts) : spawnSync('vercel', args, opts));
const stop = (m) => { console.error(`\nSTOPPED: ${m}`); process.exit(1); };
if (!existsSync('.vercel/project.json')) stop('Run this from the HallPass CBT folder.');

const names = () => {
  const r = vercel(['env', 'ls', 'production'], { encoding: 'utf8' });
  if (r.status !== 0) stop('Vercel did not answer. Check your internet and run this again.');
  return `${r.stdout}${r.stderr}`;
};
const has = (list, name) => new RegExp(`(^|\\s)${name}\\s`, 'm').test(list);

let list = names();
if (has(list, 'DATABASE_URL')) console.log('1. The database is already connected.');
else {
  console.log('1. Adding the free Neon database in London. Read and accept the terms if asked.\n');
  const r = vercel(['integration', 'add', 'neon', '--name', 'hallpass-db', '--billing-plan', 'free_v3', '--meta', 'region=lhr1', '--meta', 'auth=false', '-e', 'production', '--no-env-pull'], { stdio: 'inherit' });
  list = names();
  if (r.status !== 0 || !has(list, 'DATABASE_URL')) stop('The database was not connected. If a web page opened, finish there, then run this again.');
}

// The same file is used again on a second run, so the keys never change by accident.
const folder = join(homedir(), 'Documents', 'HallPass private'); const file = join(folder, 'hallpass-secrets.json');
mkdirSync(folder, { recursive: true });
const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const secrets = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {
  SETUP_CODE: Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('')).join('-'),
  AI_MASTER_KEY: randomBytes(32).toString('base64'),
  CRON_SECRET: randomBytes(32).toString('hex'),
};
writeFileSync(file, JSON.stringify(secrets, null, 2));

console.log('\n2. Saving the secret settings in Vercel.');
for (const [name, value] of Object.entries(secrets)) {
  if (has(list, name)) { console.log(`   ${name}: already there`); continue; }
  const r = vercel(['env', 'add', name, '--environment', 'production', '--sensitive', '--yes'], { input: value, encoding: 'utf8' });
  if (r.status !== 0) stop(`${name} was not saved. Run this again.\n${r.stderr}`);
  console.log(`   ${name}: saved`);
}
console.log(`\nALL DONE.\nYour set-up code for the admin page: ${secrets.SETUP_CODE}\nIt is also in: ${file}\nKeep that file safe and private. Do not send it to anyone.\nNow go back to Claude and say "done".`);
