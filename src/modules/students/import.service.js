import { plural } from '../../shared/lib/plural.js';
import { sequelize } from '../../db/connection.js';
import { audit } from '../identity/index.js';
import { hashField } from '../../shared/lib/secureField.js';
import { addGuardian, cnicColumns, createStudentAccount, nextRegistrationNo } from './records.service.js';
import { fail, insertRow, one, publicId, rows, today } from './shared.js';

/**
 * ST15 — bulk import of existing (senior) students. The browser parses the CSV and sends rows;
 * every row is validated first and nothing is created unless all rows pass (all-or-nothing). Cap 1,000 rows.
 */

export const IMPORT_COLUMNS = ['registrationNo', 'fullName', 'fatherName', 'cnic', 'dob', 'gender', 'email', 'phone', 'programCode', 'batchCode', 'currentTermCode', 'currentSemester', 'cgpa', 'earnedCredits', 'guardianName', 'guardianPhone'];
const REQUIRED = ['fullName', 'fatherName', 'email', 'programCode', 'batchCode', 'currentTermCode', 'currentSemester'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CNIC = /^\d{5}-\d{7}-\d$/;
const PHONE = /^(\+92|0)3\d{2}-?\d{7}$/;
const REG = /^NBU-[A-Z0-9]{2,6}-\d{6}$/;

async function referenceData() {
  const [programs, batches, terms, users, students] = await Promise.all([
    rows("SELECT id, code, total_semesters FROM programs WHERE deleted_at IS NULL AND status = 'active'"),
    rows('SELECT b.id, b.code, b.program_id, b.intake_term_id FROM batches b'),
    rows('SELECT id, code, starts_on FROM terms'),
    rows('SELECT LOWER(email) AS email, username FROM users'),
    rows('SELECT registration_no, cnic_hash FROM students'),
  ]);
  return {
    program: new Map(programs.map((row) => [row.code.toUpperCase(), row])),
    batch: new Map(batches.map((row) => [row.code.toUpperCase(), row])),
    term: new Map(terms.map((row) => [row.code.toUpperCase(), row])),
    emails: new Set(users.map((row) => row.email)),
    usernames: new Set(users.map((row) => String(row.username).toUpperCase())),
    regs: new Set(students.map((row) => row.registrationNo.toUpperCase())),
    cnics: new Set(students.map((row) => row.cnicHash).filter(Boolean)),
  };
}

const clean = (value) => (value === undefined || value === null ? '' : String(value).trim());

/** Returns { valid, errors: [{ row, column, message }], preview: [...] } — no writes. */
export async function validateImport(inputRows) {
  if (!Array.isArray(inputRows) || inputRows.length === 0) throw fail(422, 'VALIDATION_FAILED', 'The file has no student rows.');
  if (inputRows.length > 1000) throw fail(422, 'VALIDATION_FAILED', `The file has ${inputRows.length} rows; import at most 1,000 at a time.`);
  const ref = await referenceData();
  const errors = [];
  const seen = { email: new Set(), reg: new Set(), cnic: new Set() };
  const preview = inputRows.map((raw, index) => {
    const rowNo = index + 2; // header is line 1
    const row = Object.fromEntries(IMPORT_COLUMNS.map((column) => [column, clean(raw[column])]));
    const add = (column, message) => errors.push({ row: rowNo, column, message });
    for (const column of REQUIRED) if (!row[column]) add(column, 'Required');
    if (row.email && !EMAIL.test(row.email)) add('email', 'Not a valid email');
    const email = row.email.toLowerCase();
    if (email && (ref.emails.has(email) || seen.email.has(email))) add('email', 'Already used by another account or row');
    seen.email.add(email);
    if (row.registrationNo) {
      const reg = row.registrationNo.toUpperCase();
      if (!REG.test(reg)) add('registrationNo', 'Use the format NBU-FA23-000123');
      else if (ref.regs.has(reg) || ref.usernames.has(reg) || seen.reg.has(reg)) add('registrationNo', 'Already in use');
      seen.reg.add(reg);
      row.registrationNo = reg;
    }
    if (row.cnic) {
      if (!CNIC.test(row.cnic)) add('cnic', 'Use 12345-1234567-1');
      else {
        const hash = hashField(row.cnic);
        if (ref.cnics.has(hash) || seen.cnic.has(hash)) add('cnic', 'Already belongs to another student');
        seen.cnic.add(hash);
      }
    }
    if (row.phone && !PHONE.test(row.phone)) add('phone', 'Use 03XX-XXXXXXX');
    if (row.dob && (!/^\d{4}-\d{2}-\d{2}$/.test(row.dob) || Number.isNaN(Date.parse(row.dob)))) add('dob', 'Use YYYY-MM-DD');
    if (row.gender && !['male', 'female', 'other'].includes(row.gender.toLowerCase())) add('gender', 'male, female or other');
    const program = ref.program.get(row.programCode.toUpperCase());
    if (row.programCode && !program) add('programCode', 'Unknown programme');
    const batch = ref.batch.get(row.batchCode.toUpperCase());
    if (row.batchCode && !batch) add('batchCode', 'Unknown batch');
    if (program && batch && Number(batch.programId) !== Number(program.id)) add('batchCode', `Batch is not part of ${program.code}`);
    const term = ref.term.get(row.currentTermCode.toUpperCase());
    if (row.currentTermCode && !term) add('currentTermCode', 'Unknown term');
    const semester = Number(row.currentSemester);
    if (row.currentSemester && (!Number.isInteger(semester) || semester < 1 || (program && semester > Number(program.totalSemesters) + 6))) add('currentSemester', 'Whole number within the programme duration');
    const cgpa = row.cgpa === '' ? 0 : Number(row.cgpa);
    if (Number.isNaN(cgpa) || cgpa < 0 || cgpa > 4) add('cgpa', '0.00 – 4.00');
    const credits = row.earnedCredits === '' ? 0 : Number(row.earnedCredits);
    if (!Number.isInteger(credits) || credits < 0 || credits > 250) add('earnedCredits', 'Whole number 0 – 250');
    if (semester > 1 && row.cgpa === '') add('cgpa', 'Required for a student past semester 1');
    if (row.guardianPhone && !PHONE.test(row.guardianPhone)) add('guardianPhone', 'Use 03XX-XXXXXXX');
    return { ...row, gender: row.gender.toLowerCase() || null, programId: program?.id, batchId: batch?.id, intakeTermId: batch?.intakeTermId, termId: term?.id, semester, cgpa, credits };
  });
  return { valid: errors.length === 0, errors, preview, count: inputRows.length };
}

export async function runImport(inputRows, actor) {
  const check = await validateImport(inputRows);
  if (!check.valid) throw fail(422, 'IMPORT_INVALID', `${plural(check.errors.length, 'problem')} found; nothing was imported.`, check.errors.map((error) => ({ path: `row ${error.row}.${error.column}`, message: error.message })));
  const transaction = await sequelize.transaction();
  const created = [];
  try {
    for (const row of check.preview) {
      const termCode = (await one('SELECT code FROM terms WHERE id = :id', { id: row.intakeTermId }, transaction)).code;
      const registrationNo = row.registrationNo || await nextRegistrationNo(termCode, transaction);
      const { userId, initialPassword } = await createStudentAccount({ registrationNo, email: row.email, phone: row.phone || null, fullName: row.fullName }, transaction);
      const studentId = await insertRow('students', {
        publicId: publicId(), userId, registrationNo, rollNo: registrationNo, applicationId: null, admissionSource: 'import', programId: row.programId, batchId: row.batchId,
        admissionTermId: row.intakeTermId, fullName: row.fullName, fatherName: row.fatherName, ...await cnicColumns(row.cnic || null, null, transaction),
        dob: row.dob || null, gender: row.gender, nationality: 'Pakistani', phone: row.phone || null, personalEmail: row.email, status: 'active',
        cgpa: row.cgpa, earnedCredits: row.credits, legacySummary: { semestersCompleted: row.semester - 1, cgpa: row.cgpa, earnedCredits: row.credits, importedOn: today() },
      }, transaction);
      if (row.guardianName) await addGuardian(studentId, { fullName: row.guardianName, relation: 'father', phone: row.guardianPhone || null, isPrimary: true, isEmergencyContact: true }, transaction);
      await insertRow('student_status_history', { studentId, fromStatus: null, toStatus: 'active', reason: 'Imported from the previous records system', effectiveOn: today(), approvedBy: actor.userId }, transaction);
      await insertRow('student_terms', { studentId, termId: row.termId, semesterNo: row.semester, status: 'activated', activatedBy: actor.userId, note: 'Activated at import' }, transaction);
      created.push({ id: Number(studentId), registrationNo, fullName: row.fullName, email: row.email, initialPassword });
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  await audit({ userId: actor.userId, action: 'import', entityType: 'student', entityId: null, after: { count: created.length, registrationNos: created.map((row) => row.registrationNo) }, context: actor.context });
  return { imported: created.length, students: created };
}
