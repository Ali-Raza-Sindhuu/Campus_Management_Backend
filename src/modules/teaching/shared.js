import { dateInWords } from '../registration/shared.js';
import { exec, fail, insertRow, invalid, notFound, one, rows, today, transaction, utc, asDate, fromLocal, regulations } from '../exams/shared.js';

/** Shared Teacher-portal helpers — docs/14 §Teacher rules TR1–TR10. */
export { exec, fail, insertRow, invalid, notFound, one, rows, today, transaction, utc, asDate, fromLocal, regulations };

export { dateInWords };
export const dateOnly = (value) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10);
/** 1 = Monday … 7 = Sunday, like timetable_slots.day_of_week. */
export const weekday = (date) => ((new Date(`${dateOnly(date)}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
export const addDays = (date, days) => new Date(new Date(`${dateOnly(date)}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
export const hhmm = (value) => (value ? String(value).slice(0, 5) : null);
const num = (value) => (value === null || value === undefined ? null : Number(value));
export const number = num;

/** The signed-in faculty member. Identity always comes from the session. */
export async function me(userId) {
  const row = await one(`SELECT e.id, e.employee_no, e.full_name, e.department_id, d.name AS department_name, g.title AS designation_title
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN designations g ON g.id = e.designation_id
    WHERE e.user_id = :userId AND e.is_faculty = 1 AND e.status IN ('active', 'on_leave')`, { userId });
  if (!row) throw fail(403, 'PORTAL_FORBIDDEN', 'No active faculty record is linked to this account.');
  return row;
}

/** TR1 — a teacher works only with sections where they are the instructor or co-instructor. */
export async function mySection(employeeId, sectionId) {
  const section = await one(`SELECT cs.id, cs.code AS section_code, cs.status, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credits,
      o.term_id, t.code AS term_code, t.name AS term_name, t.status AS term_status, t.starts_on, t.ends_on, COALESCE(t.classes_start_on, t.starts_on) AS classes_start_on, COALESCE(t.classes_end_on, t.ends_on) AS classes_end_on,
      b.code AS batch_code, COALESCE(r.status, 'draft') AS result_status, r.return_note
    FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id
    LEFT JOIN batches b ON b.id = o.offered_for_batch_id LEFT JOIN section_results r ON r.class_section_id = cs.id
    WHERE cs.id = :sectionId AND (cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId)`, { sectionId, employeeId });
  if (!section) throw fail(403, 'FORBIDDEN', 'This section is not assigned to you.');
  return section;
}

export const myTerms = (employeeId) => rows(`SELECT DISTINCT t.id, t.code, t.name, t.status, t.starts_on, t.ends_on FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id
  JOIN terms t ON t.id = o.term_id WHERE cs.instructor_employee_id = :employeeId OR cs.co_instructor_employee_id = :employeeId ORDER BY t.starts_on DESC`, { employeeId });

/** The term that contains today; otherwise the latest one that has started; otherwise the first. */
export async function currentTerm(employeeId, termId) {
  const terms = await myTerms(employeeId);
  if (termId) return terms.find((term) => Number(term.id) === Number(termId)) ?? null;
  const now = today();
  return terms.find((term) => dateOnly(term.startsOn) <= now && dateOnly(term.endsOn) >= now) ?? terms.find((term) => dateOnly(term.startsOn) <= now) ?? terms[0] ?? null;
}
