// Help & support: search the answers, and write up a problem to send on.
import { api, ApiError } from './api';
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;

/* ---------- Search ---------- */

const search = $<HTMLInputElement>('[data-search]');
const faqs = [...document.querySelectorAll<HTMLDetailsElement>('[data-faq]')];
const topics = [...document.querySelectorAll<HTMLElement>('[data-topic]')];

function filter() {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const f of faqs) {
    const text = f.textContent!.toLowerCase();
    const hit = words.every((w) => text.includes(w));
    f.hidden = !hit;
    if (words.length) f.open = hit; // matches open so the answer is right there
    else f.open = false;
    if (hit) shown++;
  }
  for (const t of topics) t.hidden = !t.querySelector('[data-faq]:not([hidden])');
  $('[data-guide]').hidden = words.length > 0;
  $('[data-none]').hidden = shown > 0;
}
search.addEventListener('input', filter);

/* ---------- Report a problem ---------- */

const form = $<HTMLFormElement>('[data-report]');
const val = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();

function report() {
  const err = $('[data-report-error]');
  err.textContent = '';
  if (val('what').length < 10) { err.textContent = 'Tell us a little more about what happened.'; return null; }
  return [
    'HallPass problem report',
    `Topic: ${val('topic')}`,
    `Page: ${val('page') || 'Not sure'}`,
    '',
    val('what'),
    '',
    '--- Details ---',
    `Time: ${new Date().toString()}`,
    `Browser: ${navigator.userAgent}`,
    `Screen: ${innerWidth}x${innerHeight}`,
    `Online: ${navigator.onLine ? 'yes' : 'no'}`,
  ].join('\n');
}

const say = (t: string) => { $('[data-report-note]').textContent = t; };

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = report();
  if (!text) return;
  const topic = form.elements.namedItem('topic') as HTMLSelectElement;
  const btn = form.querySelector<HTMLButtonElement>('button:not([type])')!;
  btn.disabled = true; say('Sending…');
  try {
    await api('POST', '/v1/reports', { kind: topic.value, contact: val('contact'), about: val('page') || topic.selectedOptions[0].textContent, detail: text });
    say('Sent ✓ Thank you. The platform admin will look at it.');
    (form.elements.namedItem('what') as HTMLTextAreaElement).value = '';
  } catch (err) {
    say(err instanceof ApiError ? err.message : 'Could not send. Check your connection, or use “Save a copy as a file”.');
  }
  btn.disabled = false;
});

$('[data-report-file]').addEventListener('click', () => {
  const text = report();
  if (!text) return;
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })), download: 'hallpass-problem-report.txt' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  say('Saved ✓ Send the file to whoever is helping you.');
});
