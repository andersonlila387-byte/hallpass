// Exams live on the server. The browser keeps a copy of the signed-in lecturer's exams so pages that
// read them straight away (start, monitor, results...) keep working. Writes go to the server first.
import { STORE_KEY } from '../data/exams';
import { api } from './api';
import { get, set } from './store';
import { bankKey, bankWire, legacyBank, refreshBank, type BankQuestion } from './bank';

export const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const owner = 'hallpass.cacheUser';
const skip = new Set(['id', 'status', 'items', 'list', 'departments', 'serverCode', 'students', 'takenDown']);

/** Server document -> the shape the pages already use. */
export function toLocal(doc: any): any {
  const settings = doc.settings ?? {};
  const list = doc.list ?? [];
  return {
    ...settings, id: doc.id, status: doc.status === 'published' ? 'Scheduled' : 'Draft', serverCode: doc.code, takenDown: doc.takenDown ?? null,
    items: doc.items ?? [], list, departments: doc.departments ?? [], students: list.length || Number(settings.students) || 0,
  };
}

/** The shape the pages use -> what the server takes. */
export function toBody(exam: Record<string, any>, publish: boolean) {
  const settings: Record<string, string | boolean | number> = {};
  for (const [k, v] of Object.entries(exam)) if (!skip.has(k) && ['string', 'boolean', 'number'].includes(typeof v)) settings[k] = v as any;
  settings.students = exam.students ?? settings.students ?? 0;
  return {
    settings, departments: exam.departments ?? [], publish,
    items: (exam.items ?? []).map((q: any) => ({ ...bankWire(q), id: isUuid(q.id) ? q.id : undefined })),
    list: (exam.list ?? []).map((s: any) => ({ matric: s.matric ?? '', reg: s.reg ?? '', name: s.name ?? '', department: s.department ?? '', level: s.level ?? '' })),
  };
}

export const cached = (): any[] => get<any[]>(STORE_KEY, []);
export const cacheExam = (doc: any) => set(STORE_KEY, [toLocal(doc), ...cached().filter((x) => x.id !== doc.id)]);
export const uncacheExam = (id: string) => set(STORE_KEY, cached().filter((x) => x.id !== id));

/** Forget everything kept for the last person, e.g. when someone else signs in or logs out on this computer. */
export function clearCache() {
  for (const k of [STORE_KEY, bankKey, owner]) localStorage.removeItem(k);
}

export async function syncExams(userId: string) {
  const first = localStorage.getItem(owner) === null;
  if (!first && localStorage.getItem(owner) !== userId) clearCache();
  // Exams made before the server existed are uploaded once, as drafts, for whoever signs in first.
  if (first) {
    for (const old of cached().filter((x) => !isUuid(x.id))) {
      try { await api('POST', '/v1/exams', toBody(old, false)); } catch { /* an old test exam that cannot be saved is left behind */ }
    }
    const byCourse = new Map<string, BankQuestion[]>();
    for (const q of legacyBank()) byCourse.set(q.course, [...(byCourse.get(q.course) ?? []), q]);
    for (const [course, qs] of byCourse) { try { await api('POST', '/v1/bank', { course, topic: qs[0].topic, questions: qs.map(bankWire) }); } catch { /* same */ } }
  }
  const { items } = await api<{ items: any[] }>('GET', '/v1/exams?full=1');
  set(STORE_KEY, items.map(toLocal));
  await refreshBank();
  localStorage.setItem(owner, userId);
}
