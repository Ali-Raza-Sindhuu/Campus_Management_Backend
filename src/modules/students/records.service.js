import { randomBytes } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { encryptField, hashField, maskCnic } from '../../shared/lib/secureField.js';
import { hashPassword } from '../identity/crypto.js';
import { audit, inScope } from '../identity/index.js';
import { studentFinanceAccount } from '../finance/index.js';
import { exec, fail, insertRow, json, mustStudent, notFound, one, publicId, resultsHeld, rows, studentForUser, termCounts, today } from './shared.js';

/** Student records — docs/13 ST1–ST3, ST16–ST18. */

const addressJson = (value) => {
  if (value === null || value === undefined || value === '') return null;
  return typeof value === 'object' ? value : { current: String(value) };
};
const termSlug = (code) => String(code).replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase();

/** ST3 — encrypted CNIC with a keyed hash; refuses a CNIC that belongs to another student. */
export async function cnicColumns(cnic, selfId, transaction) {
  if (!cnic) return {};
  const hash = hashField(cnic);
  const clash = await one('SELECT registration_no FROM students WHERE cnic_hash = :hash AND (:selfId IS NULL OR id <> :selfId)', { hash, selfId: selfId ?? null }, transaction);
  if (clash) throw fail(409, 'DUPLICATE_CNIC', `This CNIC / B-form already belongs to student ${clash.registrationNo}.`);
  return { cnicCiphertext: encryptField(cnic), cnicHash: hash, cnicMasked: maskCnic(cnic) };
}

/** ST2 — numbers for imported / manual students start at 500001 per intake term, clear of Admissions numbers. */
export async function nextRegistrationNo(termCode, transaction) {
  const prefix = `NBU-${termSlug(termCode)}-`;
  const row = await one("SELECT MAX(CAST(SUBSTRING(registration_no, :start) AS UNSIGNED)) AS last FROM students WHERE registration_no LIKE :like AND SUBSTRING(registration_no, :start) >= '500000'",
    { start: prefix.length + 1, like: `${prefix}%` }, transaction, ['last']);
  return `${prefix}${String(Math.max(500000, Number(row?.last ?? 0)) + 1).padStart(6, '0')}`;
}

/** Creates the member account for a student. Returns { userId, initialPassword? }. */
export async function createStudentAccount({ registrationNo, email, phone, fullName, passwordHash, mustChange = !passwordHash }, transaction) {
  const clash = await one('SELECT id FROM users WHERE email = :email OR username = :username', { email, username: registrationNo }, transaction);
  if (clash) throw fail(409, 'IDENTITY_CONFLICT', `The email ${email} or registration number ${registrationNo} already belongs to another member account.`);
  const initialPassword = passwordHash ? null : `S${randomBytes(9).toString('base64url')}7a`;
  const [userId] = await sequelize.query(`INSERT INTO users (public_id, username, email, personal_email, phone, full_name, password_hash, must_change_password, status)
    VALUES (:publicId, :username, :email, :email, :phone, :fullName, :hash, :mustChange, 'active')`,
  { replacements: { publicId: publicId(), username: registrationNo, email, phone: phone ?? null, fullName, hash: passwordHash ?? await hashPassword(initialPassword), mustChange: mustChange ? 1 : 0 }, transaction });
  return { userId, initialPassword };
}

/** Called by Admissions inside its enrolment transaction; safe to retry by handoff id (ST1). */
export async function provisionEnrollment(handoffId, transaction) {
  const handoff = await one(`SELECT h.*, a.email AS applicant_email, a.phone AS applicant_phone, a.password_hash AS applicant_password, a.must_change_password AS applicant_must_change, c.code AS term_code
    FROM admission_enrollment_handoffs h JOIN applicant_accounts a ON a.id = h.applicant_account_id JOIN terms c ON c.id = h.admission_term_id WHERE h.id = :handoffId`, { handoffId }, transaction);
  if (!handoff) throw notFound('Enrollment handoff');
  if (handoff.provisionedStudentId) return Number(handoff.provisionedStudentId);
  const existing = await one('SELECT id FROM students WHERE application_id = :applicationId', { applicationId: handoff.applicationId }, transaction);
  if (existing) return Number(existing.id);
  const registrationNo = `NBU-${termSlug(handoff.termCode)}-${String(handoff.applicationId).padStart(6, '0')}`;
  // docs/01 §6.1: enrolment allocates batch and section — the section with the most free seats.
  const section = handoff.batchId ? await one(`SELECT bs.id, bs.capacity, (SELECT COUNT(*) FROM students st WHERE st.batch_section_id = bs.id) AS taken
    FROM batch_sections bs WHERE bs.batch_id = :batchId ORDER BY (bs.capacity - (SELECT COUNT(*) FROM students st WHERE st.batch_section_id = bs.id)) DESC, bs.code LIMIT 1`, { batchId: handoff.batchId }, transaction, ['capacity', 'taken']) : null;
  const { userId } = await createStudentAccount({ registrationNo, email: handoff.applicantEmail, phone: handoff.applicantPhone, fullName: handoff.fullName, passwordHash: handoff.applicantPassword, mustChange: Boolean(Number(handoff.applicantMustChange)) }, transaction);
  const snapshot = json(handoff.personalSnapshot, {});
  const cnic = /^\d{5}-\d{7}-\d$/.test(snapshot.cnic ?? '') ? await cnicColumns(snapshot.cnic, null, transaction).catch(() => ({})) : {};
  const studentId = await insertRow('students', {
    publicId: publicId(), userId, registrationNo, rollNo: registrationNo, applicationId: handoff.applicationId, admissionSource: 'admissions',
    programId: handoff.programId, batchId: handoff.batchId, batchSectionId: section && section.capacity > section.taken ? section.id : null,
    admissionTermId: handoff.admissionTermId, fullName: handoff.fullName, fatherName: handoff.fatherName, ...cnic, dob: snapshot.dateOfBirth ?? snapshot.dob ?? null,
    gender: snapshot.gender ?? null, nationality: snapshot.nationality ?? null, domicile: snapshot.domicile ?? null, religion: snapshot.religion ?? null,
    phone: handoff.applicantPhone, personalEmail: handoff.applicantEmail, address: addressJson(snapshot.address), status: 'active',
  }, transaction);
  const guardian = snapshot.guardian ?? {};
  const guardianName = guardian.fullName ?? guardian.name ?? handoff.fatherName;
  if (guardianName) await addGuardian(studentId, { fullName: guardianName, relation: guardian.relation ?? 'father', phone: guardian.phone ?? null, email: guardian.email ?? null, occupation: guardian.occupation ?? null, isPrimary: true, isEmergencyContact: true }, transaction);
  await insertRow('student_status_history', { studentId, fromStatus: null, toStatus: 'active', reason: 'Enrolled through Admissions', effectiveOn: today() }, transaction);
  await insertRow('student_terms', { studentId, termId: handoff.admissionTermId, semesterNo: 1, status: 'activated', note: 'Activated at enrolment' }, transaction);
  await exec("UPDATE admission_enrollment_handoffs SET status = 'provisioned', provisioned_student_id = :studentId WHERE id = :handoffId", { studentId, handoffId }, transaction);
  return Number(studentId);
}

export async function addGuardian(studentId, guardian, transaction) {
  const guardianId = await insertRow('guardians', { publicId: publicId(), fullName: guardian.fullName, relation: guardian.relation, phone: guardian.phone ?? null, email: guardian.email ?? null, occupation: guardian.occupation ?? null, address: addressJson(guardian.address) }, transaction);
  await exec('INSERT INTO student_guardians (student_id, guardian_id, is_primary, is_emergency_contact) VALUES (:studentId, :guardianId, :primary, :emergency)',
    { studentId, guardianId, primary: guardian.isPrimary ? 1 : 0, emergency: guardian.isEmergencyContact ? 1 : 0 }, transaction);
  return guardianId;
}

const listSelect = `SELECT s.id, s.public_id, s.registration_no, s.full_name, s.father_name, s.status, s.academic_standing, s.cgpa, s.earned_credits, s.admission_source, s.photo_file_id IS NOT NULL AS has_photo,
  s.program_id, s.batch_id, s.batch_section_id, s.personal_email, s.phone, p.code AS program_code, p.name AS program_name, b.code AS batch_code, bs.code AS section_code,
  (SELECT MAX(st.semester_no) FROM student_terms st WHERE st.student_id = s.id AND st.status <> 'frozen') AS current_semester,
  (SELECT COUNT(*) FROM student_holds h WHERE h.student_id = s.id AND h.released_at IS NULL) AS active_holds
  FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id`;

export async function listStudents({ search, status, standing, programId, batchId, holds, page = 1, pageSize = 25 } = {}, scope = null) {
  const where = scope ? [`s.program_id IN (SELECT id FROM programs WHERE ${inScope(scope, 'department_id')})`] : [];
  const replacements = { search: `%${search ?? ''}%`, status, standing, programId, batchId };
  if (search) where.push('(s.registration_no LIKE :search OR s.full_name LIKE :search OR s.personal_email LIKE :search OR s.father_name LIKE :search)');
  if (status) where.push('s.status = :status');
  if (standing) where.push('s.academic_standing = :standing');
  if (programId) where.push('s.program_id = :programId');
  if (batchId) where.push('s.batch_id = :batchId');
  if (holds) where.push('EXISTS (SELECT 1 FROM student_holds h WHERE h.student_id = s.id AND h.released_at IS NULL)');
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const list = await rows(`${listSelect} ${filter} ORDER BY s.registration_no LIMIT :limit OFFSET :offset`, { ...replacements, limit: pageSize, offset: (page - 1) * pageSize });
  const total = await one(`SELECT COUNT(*) AS n FROM students s ${filter}`, replacements, undefined, ['n']);
  return { rows: list, count: Number(total.n) };
}

export async function studentKpis(scope = null) {
  const mine = scope ? `student_id IN (SELECT s.id FROM students s JOIN programs p ON p.id = s.program_id WHERE ${inScope(scope, 'p.department_id')})` : '1 = 1';
  const [kpis] = await rows(`SELECT SUM(status = 'active') AS active, SUM(status = 'on_leave') AS on_leave, SUM(academic_standing IN ('probation', 'dismissal_recommended')) AS probation,
    (SELECT COUNT(DISTINCT student_id) FROM student_holds WHERE released_at IS NULL AND ${mine}) AS with_holds, COUNT(*) AS total FROM students WHERE ${mine.replace('student_id', 'id')}`, {}, undefined, ['active', 'onLeave', 'probation', 'withHolds', 'total']);
  return kpis;
}

/** ST17 — Student 360: reads each owning module, copies nothing. */
export async function getStudent(id) {
  const base = await one(`SELECT s.*, p.code AS program_code, p.name AS program_name, p.total_semesters, b.code AS batch_code, bs.code AS section_code,
    t.code AS admission_term_code, t.name AS admission_term_name, u.username, u.email AS login_email, u.last_login_at
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN batch_sections bs ON bs.id = s.batch_section_id
    JOIN terms t ON t.id = s.admission_term_id JOIN users u ON u.id = s.user_id WHERE s.id = :id OR s.public_id = :id`, { id });
  if (!base) throw notFound('Student');
  const studentId = base.id;
  const { cnicCiphertext, cnicHash, userId, photoFileId, ...student } = base;
  student.hasPhoto = Boolean(photoFileId);
  student.photoVersion = photoFileId ?? null;
  student.address = json(student.address, null);
  student.legacySummary = json(student.legacySummary, null);
  const [guardians, holds, statusHistory, standingHistory, terms, requests, transfers, discipline, cards, clearance] = await Promise.all([
    rows(`SELECT g.id, g.full_name, g.relation, g.phone, g.email, g.occupation, sg.is_primary, sg.is_emergency_contact FROM student_guardians sg
      JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = :studentId ORDER BY sg.is_primary DESC, g.id`, { studentId }),
    rows(`SELECT h.id, h.hold_type, h.blocks, h.reason, h.placed_at, h.released_at, pu.full_name AS placed_by_name FROM student_holds h
      LEFT JOIN users pu ON pu.id = h.placed_by WHERE h.student_id = :studentId ORDER BY h.released_at IS NULL DESC, h.placed_at DESC`, { studentId }),
    rows(`SELECT h.from_status, h.to_status, h.reason, h.effective_on, h.created_at, u.full_name AS approved_by_name FROM student_status_history h
      LEFT JOIN users u ON u.id = h.approved_by WHERE h.student_id = :studentId ORDER BY h.id DESC`, { studentId }),
    rows(`SELECT a.standing, a.sgpa, a.cgpa, a.source, a.note, a.created_at, t.code AS term_code, u.full_name AS decided_by_name FROM academic_standing_history a
      LEFT JOIN terms t ON t.id = a.term_id LEFT JOIN users u ON u.id = a.decided_by WHERE a.student_id = :studentId ORDER BY a.id DESC`, { studentId }),
    rows(`SELECT st.id, st.term_id, st.semester_no, st.status, st.note, t.code AS term_code, t.name AS term_name, t.starts_on,
      tr.sgpa, tr.cgpa, tr.attempted_credits, tr.earned_credits FROM student_terms st JOIN terms t ON t.id = st.term_id
      LEFT JOIN term_results tr ON tr.student_id = st.student_id AND tr.term_id = st.term_id WHERE st.student_id = :studentId ORDER BY t.starts_on`, { studentId }, undefined, ['sgpa', 'cgpa', 'attemptedCredits', 'earnedCredits', 'semesterNo']),
    rows(`SELECT r.id, r.request_type, r.reason, r.status, r.review_note, r.created_at, t.code AS term_code FROM student_status_requests r
      LEFT JOIN terms t ON t.id = r.term_id WHERE r.student_id = :studentId ORDER BY r.id DESC`, { studentId }),
    rows(`SELECT tr.id, tr.status, tr.reason, tr.credits_transferred, tr.created_at, p1.code AS from_program_code, p2.code AS to_program_code
      FROM student_program_transfers tr JOIN programs p1 ON p1.id = tr.from_program_id JOIN programs p2 ON p2.id = tr.to_program_id WHERE tr.student_id = :studentId ORDER BY tr.id DESC`, { studentId }),
    rows('SELECT id, case_no, incident_date, status, penalty_type, decision FROM disciplinary_cases WHERE student_id = :studentId ORDER BY id DESC', { studentId }),
    rows('SELECT id, card_no, issued_on, expires_on, status, reprint_reason FROM id_cards WHERE student_id = :studentId ORDER BY id DESC', { studentId }),
    rows('SELECT id, purpose, status, created_at, completed_at FROM clearance_requests WHERE student_id = :studentId ORDER BY id DESC', { studentId }),
  ]);
  for (const hold of holds) hold.blocks = json(hold.blocks, []);
  const courses = await rows(`SELECT e.id, e.term_id, e.status, e.enrollment_type, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credits,
    cs.code AS section_code, r.letter_grade, r.grade_point, r.total_percent,
    (SELECT ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(COUNT(*), 0), 1) FROM attendance_marks m WHERE m.student_enrollment_id = e.id) AS attendance_percent
    FROM student_enrollments e JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
    LEFT JOIN student_course_results r ON r.student_enrollment_id = e.id WHERE e.student_id = :studentId ORDER BY e.term_id, c.code`, { studentId }, undefined, ['credits', 'gradePoint', 'totalPercent', 'attendancePercent']);
  for (const term of terms) term.courses = courses.filter((course) => Number(course.termId) === Number(term.termId));
  const application = base.applicationId ? await one('SELECT id, application_no, status FROM admission_applications WHERE id = :id', { id: base.applicationId }) : null;
  let finance = null;
  try {
    const account = await studentFinanceAccount(studentId);
    finance = { billed: account.billed, received: account.received, outstanding: account.outstanding, overdue: account.overdue, openVouchers: account.vouchers.length };
  } catch { finance = null; }
  const { lastSemester, frozen } = await termCounts(studentId);
  return { ...student, id: studentId, currentSemester: lastSemester, frozenTerms: frozen, guardians, holds, statusHistory, standingHistory, terms, requests, transfers, discipline, cards, clearance, application, finance };
}

/** ST1 — manual entry (transfer-in and special cases). */
export async function createStudent(input, actor) {
  const transaction = await sequelize.transaction();
  try {
    const term = await one('SELECT id, code FROM terms WHERE id = :id', { id: input.admissionTermId }, transaction);
    if (!term) throw notFound('Intake term');
    const batch = input.batchId ? await one('SELECT id, program_id FROM batches WHERE id = :id', { id: input.batchId }, transaction) : null;
    if (input.batchId && (!batch || Number(batch.programId) !== Number(input.programId))) throw fail(422, 'VALIDATION_FAILED', 'The batch must belong to the chosen programme.', [{ path: 'batchId', message: 'Choose a batch of this programme' }]);
    const registrationNo = input.registrationNo ?? await nextRegistrationNo(term.code, transaction);
    if (await one('SELECT id FROM students WHERE registration_no = :registrationNo', { registrationNo }, transaction)) throw fail(409, 'DUPLICATE', `Registration number ${registrationNo} is already in use.`);
    const { userId, initialPassword } = await createStudentAccount({ registrationNo, email: input.email, phone: input.phone, fullName: input.fullName }, transaction);
    const studentId = await insertRow('students', {
      publicId: publicId(), userId, registrationNo, rollNo: registrationNo, applicationId: null, admissionSource: 'manual', programId: input.programId,
      batchId: input.batchId ?? null, batchSectionId: input.batchSectionId ?? null, admissionTermId: term.id, fullName: input.fullName, fatherName: input.fatherName,
      ...await cnicColumns(input.cnic, null, transaction), dob: input.dob ?? null, gender: input.gender ?? null, nationality: input.nationality ?? 'Pakistani',
      domicile: input.domicile ?? null, phone: input.phone ?? null, personalEmail: input.email, address: addressJson(input.address), status: 'active',
    }, transaction);
    if (input.guardianName) await addGuardian(studentId, { fullName: input.guardianName, relation: input.guardianRelation ?? 'father', phone: input.guardianPhone, isPrimary: true, isEmergencyContact: true }, transaction);
    await insertRow('student_status_history', { studentId, fromStatus: null, toStatus: 'active', reason: input.reason ?? 'Added by the Registrar', effectiveOn: today(), approvedBy: actor.userId }, transaction);
    await insertRow('student_terms', { studentId, termId: term.id, semesterNo: 1, status: 'activated', activatedBy: actor.userId, note: 'Activated when added' }, transaction);
    await transaction.commit();
    await audit({ userId: actor.userId, action: 'create', entityType: 'student', entityId: studentId, after: { registrationNo, source: 'manual' }, context: actor.context });
    return { id: Number(studentId), registrationNo, username: registrationNo, initialPassword };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

const EDITABLE = ['fullName', 'fatherName', 'dob', 'gender', 'nationality', 'domicile', 'bloodGroup', 'religion', 'phone', 'personalEmail', 'batchSectionId'];
const column = (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** ST16 — personal, contact and guardian edits with a version check. Programme / batch only through transfers. */
export async function updateStudent(id, input, actor) {
  const transaction = await sequelize.transaction();
  try {
    const before = await mustStudent(id, transaction, true);
    if (Number(before.version) !== Number(input.version)) throw fail(409, 'VERSION_CONFLICT', 'This student record changed. Reload and try again.');
    if (input.batchSectionId && !await one('SELECT id FROM batch_sections WHERE id = :sectionId AND batch_id = :batchId', { sectionId: input.batchSectionId, batchId: before.batchId }, transaction)) {
      throw fail(422, 'VALIDATION_FAILED', 'The section must belong to the student\'s batch.', [{ path: 'batchSectionId', message: 'Choose a section of this batch' }]);
    }
    const sets = EDITABLE.filter((key) => input[key] !== undefined).map((key) => `${column(key)} = :${key}`);
    const cnic = input.cnic ? await cnicColumns(input.cnic, before.id, transaction) : {};
    if (input.cnic) sets.push('cnic_ciphertext = :cnicCiphertext', 'cnic_hash = :cnicHash', 'cnic_masked = :cnicMasked');
    if (input.address !== undefined) sets.push('address = :address');
    await exec(`UPDATE students SET ${[...sets, 'version = version + 1'].join(', ')} WHERE id = :id`, { ...input, ...cnic, address: input.address ? JSON.stringify(addressJson(input.address)) : null, id: before.id }, transaction);
    if (input.fullName || input.phone) await exec('UPDATE users SET full_name = COALESCE(:fullName, full_name), phone = COALESCE(:phone, phone) WHERE id = :userId', { fullName: input.fullName ?? null, phone: input.phone ?? null, userId: before.userId }, transaction);
    if (Array.isArray(input.guardians)) await saveGuardians(before.id, input.guardians, transaction);
    await transaction.commit();
    const changed = Object.fromEntries(EDITABLE.filter((key) => input[key] !== undefined && String(input[key]) !== String(before[key] ?? '')).map((key) => [key, input[key]]));
    await audit({ userId: actor.userId, action: 'update', entityType: 'student', entityId: before.id, before: Object.fromEntries(Object.keys(changed).map((key) => [key, before[key]])), after: { ...changed, cnicChanged: Boolean(input.cnic), guardians: Array.isArray(input.guardians) }, context: actor.context });
    return getStudent(before.id);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function saveGuardians(studentId, guardians, transaction) {
  if (guardians.length && !guardians.some((guardian) => guardian.isPrimary)) guardians[0].isPrimary = true;
  const current = await rows('SELECT guardian_id FROM student_guardians WHERE student_id = :studentId', { studentId }, transaction);
  const keep = guardians.filter((guardian) => guardian.id).map((guardian) => Number(guardian.id));
  for (const { guardianId } of current) if (!keep.includes(Number(guardianId))) await exec('DELETE FROM student_guardians WHERE student_id = :studentId AND guardian_id = :guardianId', { studentId, guardianId }, transaction);
  for (const guardian of guardians) {
    if (guardian.id && current.some((row) => Number(row.guardianId) === Number(guardian.id))) {
      await exec('UPDATE guardians SET full_name = :fullName, relation = :relation, phone = :phone, email = :email, occupation = :occupation WHERE id = :id',
        { id: guardian.id, fullName: guardian.fullName, relation: guardian.relation, phone: guardian.phone ?? null, email: guardian.email ?? null, occupation: guardian.occupation ?? null }, transaction);
      await exec('UPDATE student_guardians SET is_primary = :primary, is_emergency_contact = :emergency WHERE student_id = :studentId AND guardian_id = :id',
        { primary: guardian.isPrimary ? 1 : 0, emergency: guardian.isEmergencyContact ? 1 : 0, studentId, id: guardian.id }, transaction);
    } else {
      await addGuardian(studentId, guardian, transaction);
    }
  }
}

/** Student portal (ST18). */
export async function portalProfile(userId) {
  const student = await studentForUser(userId);
  const record = await getStudent(student.id);
  // Grades and semester results are read at /student/results, which checks the results hold; they are not sent here.
  const { finance, discipline, terms, standingHistory, ...rest } = record;
  return resultsHeld(record.holds) ? { ...rest, cgpa: null, academicStanding: null, resultsHeld: true } : { ...rest, resultsHeld: false };
}

export async function updateOwnContact(userId, input) {
  const student = await studentForUser(userId);
  const transaction = await sequelize.transaction();
  try {
    await exec('UPDATE students SET phone = :phone, personal_email = :personalEmail, address = :address, version = version + 1 WHERE id = :id',
      { phone: input.phone, personalEmail: input.personalEmail, address: JSON.stringify(addressJson(input.address)), id: student.id }, transaction);
    await exec('UPDATE users SET phone = :phone WHERE id = :userId', { phone: input.phone, userId }, transaction);
    if (input.emergencyContact) {
      const emergency = await one('SELECT g.id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = :id AND sg.is_emergency_contact = 1 ORDER BY sg.is_primary DESC LIMIT 1', { id: student.id }, transaction);
      if (emergency) await exec('UPDATE guardians SET full_name = :fullName, relation = :relation, phone = :phone WHERE id = :id', { ...input.emergencyContact, id: emergency.id }, transaction);
      else await addGuardian(student.id, { ...input.emergencyContact, isEmergencyContact: true }, transaction);
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  await audit({ userId, action: 'update_contact', entityType: 'student', entityId: student.id, after: { phone: input.phone, personalEmail: input.personalEmail }, context: {} });
  return portalProfile(userId);
}

export async function portalDashboard(userId) {
  const student = await studentForUser(userId);
  const record = await getStudent(student.id);
  const current = record.terms.filter((term) => term.status !== 'frozen').at(-1) ?? null;
  const held = resultsHeld(record.holds);
  const curriculum = await one('SELECT cu.total_credit_hours AS required FROM batches b JOIN curricula cu ON cu.id = b.curriculum_id WHERE b.id = :batchId', { batchId: record.batchId ?? 0 });
  return {
    student: { id: record.id, registrationNo: record.registrationNo, fullName: record.fullName, programId: record.programId, programCode: record.programCode, programName: record.programName,
      batchCode: record.batchCode, admissionTermCode: record.admissionTermCode, status: record.status, academicStanding: held ? null : record.academicStanding, currentSemester: record.currentSemester, hasPhoto: record.hasPhoto, photoVersion: record.photoVersion, holds: record.holds.filter((hold) => !hold.releasedAt) },
    term: current ? { id: current.termId, code: current.termCode, name: current.termName, semesterNo: current.semesterNo } : null,
    kpis: { cgpa: held ? null : Number(record.cgpa), resultsHeld: held, earnedCredits: Number(record.earnedCredits), requiredCredits: curriculum ? Number(curriculum.required) : null, activeHolds: record.holds.filter((hold) => !hold.releasedAt).length, registeredCourses: current?.courses.filter((course) => course.status === 'registered').length ?? 0, outstanding: record.finance?.outstanding ?? 0 },
    todayClasses: [], deadlines: [], announcements: [],
  };
}

export async function lookups(scope = null) {
  const [programs, batches, sections, terms] = await Promise.all([
    rows(`SELECT id, code, name, total_semesters FROM programs WHERE deleted_at IS NULL AND status = 'active' AND ${inScope(scope, 'department_id')} ORDER BY code`),
    rows(`SELECT b.id, b.code, b.program_id, b.intake_term_id, t.code AS intake_term_code FROM batches b JOIN terms t ON t.id = b.intake_term_id JOIN programs p ON p.id = b.program_id WHERE ${inScope(scope, 'p.department_id')} ORDER BY b.code`),
    rows('SELECT id, batch_id, code FROM batch_sections ORDER BY code'),
    rows('SELECT id, code, name, status, starts_on, classes_start_on FROM terms ORDER BY starts_on DESC'),
  ]);
  return { programs, batches, sections, terms };
}
