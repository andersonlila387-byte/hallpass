// Shared exam types and helpers. Exams live on the server; STORE_KEY is only a cache of the signed-in lecturer's exams.
/** "13:00" becomes "1:00 PM". */
export const time12 = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  return m ? `${Number(m[1]) % 12 || 12}:${m[2]} ${Number(m[1]) < 12 ? 'AM' : 'PM'}` : t;
};

export const STORE_KEY = 'hallpass.exams';

export type Status = 'Live' | 'Scheduled' | 'Draft' | 'Completed';

export interface ExamCard {
  code: string;
  title: string;
  status: Status;
  date: string; // YYYY-MM-DD, empty if not set
  time: string;
  minutes: number;
  questions: number;
  students: number;
  venue: string; // empty means students write from anywhere
}
