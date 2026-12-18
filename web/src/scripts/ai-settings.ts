// Settings: the AI section. Pick a provider, paste your own key, see how many tokens you have used.
// The key is sent once to the HallPass server, stored encrypted there, and never comes back.
import { providers, providerOf, getAccount, saveAccount, saveKey, removeKey, type Account, type ProviderId } from './ai';
import { ApiError } from './api';

const root = document.querySelector<HTMLElement>('[data-ai]')!;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
const fmt = (n: number) => n.toLocaleString();
let status = '';
let acct: Account | null = null;
let failed = '';
const say = (e: unknown) => (e instanceof ApiError ? e.message : 'Could not reach the server.');

async function load() {
  try { acct = await getAccount(); failed = ''; } catch (e) { failed = say(e); }
  draw();
}

function draw() {
  root.className = 'card space-y-4 p-4 lg:p-5';
  root.replaceChildren();
  const head = make('div');
  head.append(make('h2', 'text-xl', 'AI assistant'), make('p', 'mt-1 text-sm text-muted', 'Use your own AI account to suggest marks for theory answers. You pay your provider directly, so HallPass never runs out of AI for you. Pick a provider and paste your key.'));
  if (!acct) { root.append(head, make('p', 'text-sm text-muted', failed || 'Loading…')); return; }
  const c = acct;
  const p = providerOf(c.active);
  const mine = (id: ProviderId) => c.providers.find((x) => x.id === id)!;
  const cur = mine(c.active);
  const used = c.usage?.tokens ?? 0;

  if (!c.available) head.append(make('p', 'mt-3 rounded-xl bg-sun/40 p-3 text-sm', 'AI keys cannot be stored on this server yet. The person who runs the server must set AI_MASTER_KEY first (see the server README).'));

  const run = async (fn: () => Promise<Account>, ok: string) => {
    try { acct = await fn(); status = ok; } catch (e) { status = say(e); }
    draw();
  };
  const settings = (over: Partial<{ active: ProviderId; fallback: ProviderId | ''; limit: number; models: Record<string, string> }> = {}) =>
    saveAccount({ active: c.active, fallback: c.fallback, limit: c.limit, ...over });

  // Provider choice
  const pick = make('div', 'grid grid-cols-2 gap-2 text-sm sm:grid-cols-4');
  for (const x of providers) {
    const k = mine(x.id);
    const b = make('button', `cursor-pointer rounded-xl border px-3 py-3 text-left ${x.id === c.active ? 'border-royal bg-royal/5 font-semibold' : 'border-line hover:bg-mist'}`);
    b.type = 'button';
    b.append(make('span', 'block', x.name), make('span', `mt-0.5 block text-xs font-normal ${k.hasKey ? 'text-[#14804a]' : 'text-muted'}`, k.hasKey ? '✓ Key saved' : 'No key yet'));
    b.addEventListener('click', () => run(() => settings({ active: x.id, fallback: c.fallback === x.id ? '' : c.fallback }), ''));
    pick.append(b);
  }

  // Key and model
  const form = make('form', 'space-y-3');
  form.noValidate = true;
  const keyLabel = make('label', 'block text-sm font-semibold', `${p.name} key`);
  const key = Object.assign(make('input', 'field mt-1.5 font-mono text-sm font-normal'), { type: 'password', autocomplete: 'off', placeholder: cur.hasKey ? `Saved …${cur.last4}. Paste to replace.` : p.keyHint, name: 'key' });
  keyLabel.append(key);
  const modelLabel = make('label', 'block text-sm font-semibold', 'Model');
  const model = Object.assign(make('input', 'field mt-1.5 font-normal'), { value: cur.model, placeholder: cur.defaultModel, name: 'model' });
  modelLabel.append(model);
  const links = make('p', 'text-sm text-muted');
  links.append(
    Object.assign(make('a', 'text-royal underline', `Get a ${p.name} key`), { href: p.keyUrl, target: '_blank', rel: 'noopener noreferrer' }), ' · ',
    Object.assign(make('a', 'text-royal underline', 'Add credit'), { href: p.billingUrl, target: '_blank', rel: 'noopener noreferrer' }),
  );
  const buttons = make('div', 'flex flex-wrap gap-2 text-sm');
  buttons.append(make('button', 'btn btn-dark cursor-pointer', 'Save'));
  if (cur.hasKey) {
    const rm = Object.assign(make('button', 'btn btn-line cursor-pointer text-[#d63d4d]', 'Remove key'), { type: 'button' });
    rm.addEventListener('click', () => run(() => removeKey(c.active), 'Key removed.'));
    buttons.append(rm);
  }
  const note = make('p', 'text-sm text-muted', status);
  note.setAttribute('role', 'status');
  form.append(keyLabel, modelLabel, links, buttons, note);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const k = key.value.trim();
    note.textContent = 'Saving…';
    try {
      if (k) acct = await saveKey(c.active, k);
      acct = await saveAccount({ active: c.active, fallback: c.fallback, limit: c.limit, models: { [c.active]: model.value.trim() } });
      status = k ? 'Key saved on the server, encrypted.' : 'Model saved.';
    } catch (err) { status = say(err); }
    draw();
  });

  // Backup provider and limit
  const rules = make('div', 'grid gap-3 sm:grid-cols-2');
  const backupL = make('label', 'block text-sm font-semibold', 'Backup provider');
  const backup = make('select', 'field mt-1.5 font-normal');
  backup.append(new Option('None', ''), ...providers.filter((x) => x.id !== c.active).map((x) => new Option(`${x.name}${mine(x.id).hasKey ? '' : ' (no key yet)'}`, x.id)));
  backup.value = c.fallback;
  backup.addEventListener('change', () => run(() => settings({ fallback: backup.value as ProviderId | '' }), 'Backup saved.'));
  backupL.append(backup, make('span', 'mt-1 block text-xs font-normal text-muted', 'Used automatically if your main account runs out of credit.'));
  const limitL = make('label', 'block text-sm font-semibold', 'Monthly limit (tokens)');
  const limit = Object.assign(make('input', 'field mt-1.5 font-normal'), { type: 'number', min: '0', step: '1000', value: c.limit ? String(c.limit) : '', placeholder: 'No limit' });
  limit.addEventListener('change', () => run(() => settings({ limit: Math.max(0, Math.floor(Number(limit.value) || 0)) }), 'Limit saved.'));
  limitL.append(limit, make('span', 'mt-1 block text-xs font-normal text-muted', 'AI stops when you reach it. Leave empty for no limit.'));
  rules.append(backupL, limitL);

  // Usage
  const usage = make('div', 'rounded-xl border border-line p-4');
  const top = make('div', 'flex items-baseline justify-between gap-3');
  top.append(make('p', 'font-semibold', 'Used this month'), make('p', 'text-sm text-muted', c.limit ? `${fmt(used)} of ${fmt(c.limit)} tokens` : `${fmt(used)} tokens`));
  usage.append(top);
  if (c.limit) {
    const pct = Math.min(100, (used / c.limit) * 100);
    const bar = make('div', 'mt-2 h-2 overflow-hidden rounded-full bg-line');
    bar.append(Object.assign(make('div', `h-full rounded-full ${pct >= 100 ? 'bg-[#d63d4d]' : pct >= 80 ? 'bg-sun' : 'bg-royal'}`), { style: `width:${pct}%` }));
    usage.append(bar);
    if (pct >= 100) usage.append(make('p', 'mt-2 text-sm text-[#d63d4d]', 'Limit reached. Raise it above, or AI stays off until next month.'));
    else if (pct >= 80) usage.append(make('p', 'mt-2 text-sm', 'You have used over 80% of your limit.'));
  }
  const table = make('div', 'mt-3 divide-y divide-line text-sm');
  for (const r of (c.usage?.rows ?? []).filter((r) => r.calls)) {
    const row = make('div', 'flex justify-between gap-3 py-2');
    row.append(make('span', '', providerOf(r.provider).name), make('span', 'text-muted', `${r.calls} request${r.calls === 1 ? '' : 's'} · ${fmt(r.input)} in · ${fmt(r.output)} out`));
    table.append(row);
  }
  usage.append(table.children.length ? table : make('p', 'mt-2 text-sm text-muted', 'Nothing used yet this month.'));
  usage.append(make('p', 'mt-3 text-xs text-muted', 'Counted from what your provider reports. For your real balance, open your provider account with "Add credit" above.'));

  const warn = make('p', 'rounded-xl bg-sun/40 p-3 text-sm', 'Your key is stored encrypted on the HallPass server and used only to call the provider you picked. It is never shown again, only its last four characters. Create a key with a spending limit. Student answers are sent to the provider when you ask for suggested marks. Names are never sent.');

  root.append(head, pick, form, rules, usage, warn);
}

draw();
load();
