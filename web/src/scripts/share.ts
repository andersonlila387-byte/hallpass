// Sharing an exam with students: a short exam code, a link, a QR code and a ready-made message.
import { STORE_KEY, time12 } from '../data/exams';
import { findExam, get } from './store';

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0 or 1: they get mixed up when read out

/** Six characters made from the exam's id, so the same exam always has the same code. */
export function examCode(id: string): string {
  const saved = get<any[]>(STORE_KEY, []).find((x) => x.id === id);
  if (saved?.serverCode) return saved.serverCode; // exams on the server have their own unique code
  let a = 2166136261, b = 5381;
  for (const c of id) { a = Math.imul(a ^ c.charCodeAt(0), 16777619); b = (Math.imul(b, 33) ^ c.charCodeAt(0)) | 0; }
  let out = '';
  for (let i = 1; i <= 6; i++) {
    let x = Math.imul(a ^ Math.imul(i, 0x9e3779b1), 0x85ebca6b) ^ b;
    x ^= x >>> 13;
    out += LETTERS[(x >>> 0) % LETTERS.length];
  }
  return out;
}

export const allExams = (): any[] => [
  ...get<any[]>(STORE_KEY, []),
];

/** Finds an exam from what a student typed. Spaces, dashes and lower case do not matter. */
export function findByCode(raw: string): any | undefined {
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === 6 ? allExams().find((e) => examCode(e.id) === code) : undefined;
}

export const shareUrl = (id: string) => `${location.origin}/exam/${examCode(id)}`;

export function when(exam: any): string {
  if (!exam.date) return '';
  const day = new Date(`${exam.date}T00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return exam.time ? `${day}, ${time12(exam.time)}` : day;
}

export function message(exam: any): string {
  const at = when(exam);
  return [
    `${exam.code} ${exam.title}`.trim() + ' exam',
    at && `When: ${at}`,
    `Open this link: ${shareUrl(exam.id)}`,
    `Exam code: ${examCode(exam.id)}`,
    'Have your matric or registration number ready, and keep your phone charged.',
  ].filter(Boolean).join('\n');
}

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

/** Opens the Share panel for an exam. The panel is made here, so any page can use it. */
export async function openShare(id: string) {
  const exam = findExam(id);
  if (!exam) return;
  document.querySelector('[data-share-dialog]')?.remove();

  const url = shareUrl(id);
  const code = examCode(id);
  const text = message(exam);
  const dialog = make('dialog', 'm-auto w-[min(32rem,calc(100vw-1.5rem))] rounded-2xl p-0 backdrop:bg-ink/50') as HTMLDialogElement;
  dialog.dataset.shareDialog = '';
  const box = make('div', 'max-h-[90vh] space-y-4 overflow-y-auto p-5');

  const head = make('div', 'flex items-start justify-between gap-3');
  const titles = make('div');
  titles.append(make('h2', 'text-xl', 'Share with your students'), make('p', 'text-sm text-muted', `${exam.code ?? ''} ${exam.title ?? ''}`.trim()));
  const close = Object.assign(make('button', 'flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-mist', '✕'), { type: 'button' });
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => dialog.close());
  head.append(titles, close);
  box.append(head);

  if (exam.status === 'Draft') box.append(make('p', 'rounded-xl bg-sun/40 p-3 text-sm', 'This exam is still a draft. Students cannot join until you publish it.'));

  const status = make('p', 'text-sm text-[#14804a]');
  status.setAttribute('role', 'status');
  const button = (label: string, run: () => void | Promise<void>, cls = 'btn btn-line') => {
    const b = Object.assign(make('button', `${cls} cursor-pointer text-sm`, label), { type: 'button' });
    b.addEventListener('click', run);
    return b;
  };
  const done = (ok: boolean, label: string) => { status.textContent = ok ? `${label} copied ✓` : 'Could not copy here. Select the text and copy it.'; };

  const codeBox = make('div', 'rounded-2xl bg-mist p-4 text-center');
  codeBox.append(make('p', 'text-xs uppercase tracking-wide text-muted', 'Exam code'), make('p', 'mt-1 select-all text-4xl font-semibold tracking-[0.3em]', code));
  box.append(codeBox, button('Copy code', async () => done(await copy(code), 'Code')));

  const link = Object.assign(make('input', 'field text-sm'), { value: url, readOnly: true });
  link.setAttribute('aria-label', 'Link for students');
  link.addEventListener('focus', () => link.select());
  const linkRow = make('div', 'flex gap-2');
  linkRow.append(link, button('Copy link', async () => done(await copy(url), 'Link')));
  box.append(linkRow);

  const qr = make('div', 'mx-auto size-44 rounded-xl border border-line bg-white p-2');
  qr.setAttribute('role', 'img');
  qr.setAttribute('aria-label', 'QR code for the exam link');
  box.append(qr, make('p', 'text-center text-xs text-muted', 'Show this on a screen in the hall. Students scan it with their phone camera.'));

  const send = make('div', 'grid grid-cols-1 gap-2 sm:grid-cols-3');
  const whatsapp = Object.assign(make('a', 'btn btn-line cursor-pointer text-center text-sm', 'WhatsApp'), { href: `https://wa.me/?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener' });
  const email = Object.assign(make('a', 'btn btn-line cursor-pointer text-center text-sm', 'Email'), { href: `mailto:?subject=${encodeURIComponent(`${exam.code} exam link`)}&body=${encodeURIComponent(text)}` });
  send.append(whatsapp, email, button('Copy message', async () => done(await copy(text), 'Message')));
  box.append(send, status, make('pre', 'whitespace-pre-wrap rounded-xl bg-mist p-3 text-xs text-muted', text));

  dialog.append(box);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();

  try {
    const { default: QRCode } = await import('qrcode');
    // The library draws the picture from our own link; it is parsed as an image, not run as page code.
    const svg = new DOMParser().parseFromString(await QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' }), 'image/svg+xml').documentElement;
    svg.setAttribute('class', 'size-full');
    qr.replaceChildren(document.importNode(svg, true));
  } catch {
    qr.textContent = 'QR code could not be made.';
  }
}
