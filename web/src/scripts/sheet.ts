// Reading a class list from an Excel or CSV file. Shared by Create exam and Students.
import { normId, type Student } from './store';
import { departments } from '../data/departments';

const text = (v: unknown) => (v == null ? '' : String(v).trim());
const levelOf = (v: unknown) => text(v).match(/[1-5]00/)?.[0] ?? '';
// "computer science" in the file becomes "Computer Science" on the list.
const knownDept = (v: string) => departments.find((d) => d.toLowerCase() === v.toLowerCase()) ?? v;

export function csv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const data = source.replace(/^﻿/, '');
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (data[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && data[i + 1] === '\n') i++;
      row.push(cell); cell = ''; rows.push(row); row = [];
    } else cell += c;
  }
  row.push(cell);
  rows.push(row);
  return rows.filter((r) => r.some((x) => x.trim()));
}

/** Rows of text from an .xlsx or .csv file. Throws if it is neither or has no data. */
export async function readRows(file: File, minRows = 2): Promise<string[][]> {
  let rows: string[][];
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/browser');
    rows = (await readSheet(file)).map((r) => r.map(text));
  } else if (/\.(csv|txt)$/i.test(file.name)) {
    rows = csv(await file.text()).map((r) => r.map(text));
  } else {
    throw new Error('type');
  }
  rows = rows.filter((r) => r.some(Boolean));
  if (rows.length < minRows) throw new Error("empty");
  return rows;
}

const keys = ['matric', 'reg', 'name', 'department', 'level'] as const;
type Key = (typeof keys)[number];
const guess: Record<Key, RegExp> = {
  matric: /matric/i, reg: /^reg|registration/i, name: /name/i, department: /dep/i, level: /level|lvl|year/i,
};

/**
 * Wires up the upload box (see UploadList.astro): pick a file, check the columns, use it.
 * `done` gets the students found and how many rows had no name or number.
 */
export function bindUpload(root: HTMLElement, done: (students: Student[], skipped: number) => void) {
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const note = $('[data-list-error]');
  const file = $<HTMLInputElement>('[data-list-file]');
  let sheet: string[][] = [];

  file.addEventListener('change', async () => {
    note.textContent = '';
    $('[data-mapping]').hidden = true;
    if (!file.files?.[0]) return;
    try {
      sheet = await readRows(file.files[0]);
    } catch {
      note.textContent = 'That file could not be read. Save it as .xlsx or .csv, with the column names in the first row.';
      return;
    }
    for (const k of keys) {
      const select = $<HTMLSelectElement>(`[data-map="${k}"]`);
      select.replaceChildren(new Option('Not in my file', ''), ...sheet[0].map((h, i) => new Option(h || `Column ${i + 1}`, String(i))));
      const hit = sheet[0].findIndex((h) => guess[k].test(h));
      select.value = hit >= 0 ? String(hit) : '';
    }
    $('[data-map-count]').textContent = `· ${sheet.length - 1} rows found`;
    $('[data-mapping]').hidden = false;
  });

  $('[data-map-apply]').addEventListener('click', () => {
    const col = Object.fromEntries(keys.map((k) => [k, $<HTMLSelectElement>(`[data-map="${k}"]`).value])) as Record<Key, string>;
    if (col.name === '' || (col.matric === '' && col.reg === '')) {
      note.textContent = 'Choose the column for the full name and at least one number column.';
      return;
    }
    note.textContent = '';
    const cell = (r: string[], k: Key) => (col[k] === '' ? '' : text(r[Number(col[k])]));
    let skipped = 0;
    const found: Student[] = [];
    for (const r of sheet.slice(1)) {
      const s: Student = {
        matric: normId(cell(r, 'matric')), reg: normId(cell(r, 'reg')), name: cell(r, 'name'),
        department: knownDept(cell(r, 'department')), level: levelOf(cell(r, 'level')),
      };
      if (!s.name || (!s.matric && !s.reg)) skipped++;
      else found.push(s);
    }
    $('[data-mapping]').hidden = true;
    file.value = '';
    done(found, skipped);
  });
}
