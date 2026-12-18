// Helpers for the exam room: receipt code, watermark, dark mode, calculator and rough work, battery.

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;

/** A short code made from what was submitted, so a receipt can be checked later. */
export function receiptCode(id: string, key: string, at: number, answers: Record<string, string>) {
  const text = `${id}|${key}|${at}|${JSON.stringify(Object.keys(answers).sort().map((k) => [k, answers[k]]))}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  const s = h.toString(16).toUpperCase().padStart(8, '0');
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/* ---------- Dark mode and watermark ---------- */

let mark = '';

function paintMark() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="280" height="170"><text x="140" y="85" text-anchor="middle" transform="rotate(-25 140 85)" font-family="sans-serif" font-size="17" font-weight="600" fill="${dark ? '#fff' : '#0b0f1c'}" fill-opacity="${dark ? '.07' : '.06'}">${mark.replace(/[<&]/g, '')}</text></svg>`;
  $('[data-watermark]').style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function watermark(text: string) {
  mark = text;
  paintMark();
}

export function theme() {
  const apply = (dark: boolean) => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('[data-theme-toggle]')?.setAttribute('aria-pressed', String(dark));
    if (mark) paintMark();
  };
  apply(localStorage.getItem('hallpass.theme') === 'dark');
  document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    try { localStorage.setItem('hallpass.theme', dark ? 'dark' : 'light'); } catch { /* keep going */ }
    apply(dark);
  });
}

/* ---------- Calculator and rough work ---------- */

export function tools(padKey: string) {
  const dialog = $<HTMLDialogElement>('[data-calc]');
  const screen = $('[data-calc-screen]');
  const pad = $<HTMLTextAreaElement>('[data-pad]');
  let cur = '0', acc: number | null = null, op = '', fresh = false;

  const show = () => (screen.textContent = cur.replace('-', '−'));
  const fmt = (n: number) => (Number.isFinite(n) ? String(Number(n.toPrecision(12))) : 'Error');
  const run = () => {
    if (acc === null || !op || fresh) return;
    const b = Number(cur);
    const r = op === '+' ? acc + b : op === '−' ? acc - b : op === '×' ? acc * b : b === 0 ? NaN : acc / b;
    cur = fmt(r);
    acc = null;
  };
  const press = (k: string) => {
    if (cur === 'Error' && k !== 'C') return;
    if (/^\d$/.test(k)) { cur = fresh || cur === '0' ? k : cur + k; fresh = false; }
    else if (k === '.') { if (fresh) { cur = '0.'; fresh = false; } else if (!cur.includes('.')) cur += '.'; }
    else if ('+−×÷'.includes(k)) { if (!fresh) run(); op = k; acc = Number(cur); fresh = true; }
    else if (k === '=') { run(); op = ''; fresh = true; }
    else if (k === 'C') { cur = '0'; acc = null; op = ''; fresh = false; }
    else if (k === '⌫') { cur = cur.length > 1 && !fresh ? cur.slice(0, -1) : '0'; if (cur === '-') cur = '0'; }
    else {
      const n = Number(cur);
      cur = fmt(k === '±' ? -n : k === '%' ? n / 100 : k === '√' ? Math.sqrt(n) : k === 'x²' ? n * n : k === '1/x' ? 1 / n : k === 'π' ? Math.PI : n);
      fresh = true;
    }
    show();
  };
  $('[data-calc-keys]').addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest<HTMLElement>('[data-k]');
    if (k) press(k.dataset.k!);
  });

  try { pad.value = localStorage.getItem(padKey) ?? ''; } catch { /* keep going */ }
  pad.addEventListener('input', () => { try { localStorage.setItem(padKey, pad.value); } catch { /* keep going */ } });

  const tab = (name: string) => {
    document.querySelectorAll<HTMLElement>('[data-calc-tab]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.calcTab === name)));
    document.querySelectorAll<HTMLElement>('[data-calc-pane]').forEach((p) => (p.hidden = p.dataset.calcPane !== name));
  };
  document.querySelectorAll<HTMLElement>('[data-calc-tab]').forEach((t) => t.addEventListener('click', () => tab(t.dataset.calcTab!)));
  document.querySelector('[data-calc-open]')?.addEventListener('click', () => { tab('calc'); dialog.showModal(); });
  $('[data-calc-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  show();
}

/* ---------- Battery ---------- */

/** Calls `low` once when the battery drops under 20% and is not charging. Browsers without the Battery API are skipped. */
export function battery(low: () => void) {
  let told = false;
  (navigator as any).getBattery?.().then((b: any) => {
    const check = () => { if (!told && b.level < 0.2 && !b.charging) { told = true; low(); } };
    b.addEventListener('levelchange', check);
    b.addEventListener('chargingchange', () => { if (b.charging) told = false; });
    check();
  }).catch(() => {});
}
