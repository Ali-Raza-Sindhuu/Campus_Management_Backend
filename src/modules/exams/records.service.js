import { audit } from '../identity/index.js';
import { assertNoHold } from './results.service.js';
import { exec, fail, holdsBlocking, insertRow, invalid, json, notFound, one, regulations, rows, studentByUser, transaction } from './shared.js';

/** Transcripts, degree audit and convocation — docs/13 §9.0 EX13–EX15. */

// ── EX13 transcripts ─────────────────────────────────────────────────────────

/** The transcript content of a student: every term and attempt, with SGPA/CGPA and W, SA, R marks. */
export async function transcriptData(studentId) {
  const student = await one(`SELECT s.id, s.registration_no, s.full_name, s.father_name, s.status, s.cgpa, s.earned_credits, s.academic_standing, (SELECT code FROM terms WHERE id = s.admission_term_id) AS admission_term,
      p.name AS program_name, p.code AS program_code, b.code AS batch_code, cu.total_credit_hours, d.degree_no, d.conferred_on
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN curricula cu ON cu.id = b.curriculum_id
    LEFT JOIN degree_conferrals d ON d.student_id = s.id WHERE s.id = :studentId`, { studentId });
  if (!student) throw notFound('Student');
  const results = await rows(`SELECT e.term_id, t.code AS term_code, t.name AS term_name, c.code AS course_code, c.title AS course_title, r.credit_hours, r.letter_grade, r.grade_point, r.remark, r.in_gpa, r.result_status
    FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN terms t ON t.id = e.term_id
    JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE e.student_id = :studentId ORDER BY t.starts_on, c.code`, { studentId });
  const termRows = await rows(`SELECT tr.term_id, tr.attempted_credits, tr.earned_credits, tr.sgpa, tr.cgpa,
      (SELECT h.standing FROM academic_standing_history h WHERE h.student_id = tr.student_id AND h.term_id = tr.term_id ORDER BY h.id DESC LIMIT 1) AS standing
    FROM term_results tr JOIN terms t ON t.id = tr.term_id WHERE tr.student_id = :studentId ORDER BY t.starts_on`, { studentId });
  const terms = termRows.map((term) => ({
    ...term,
    termCode: results.find((row) => Number(row.termId) === Number(term.termId))?.termCode,
    termName: results.find((row) => Number(row.termId) === Number(term.termId))?.termName,
    courses: results.filter((row) => Number(row.termId) === Number(term.termId)).map((row) => ({
      courseCode: row.courseCode, courseTitle: row.courseTitle, credits: row.creditHours, grade: row.letterGrade, gradePoint: row.gradePoint,
      mark: row.remark ?? (Number(row.inGpa) ? null : 'R'), changed: row.resultStatus === 'changed',
    })),
  })).filter((term) => term.courses.length);
  return { student, terms, totals: { cgpa: student.cgpa, earnedCredits: student.earnedCredits, requiredCredits: student.totalCreditHours }, generatedAt: new Date().toISOString() };
}

export const previewTranscript = (studentId) => transcriptData(studentId);

export const listTranscripts = (search) => rows(`SELECT t.id, t.student_id, t.transcript_no, t.transcript_type, t.issued_on, s.registration_no, s.full_name, u.full_name AS issued_by_name
  FROM transcripts t JOIN students s ON s.id = t.student_id LEFT JOIN users u ON u.id = t.issued_by
  WHERE (:search IS NULL OR s.registration_no LIKE :pattern OR s.full_name LIKE :pattern OR t.transcript_no LIKE :pattern) ORDER BY t.issued_on DESC, t.id DESC LIMIT 100`,
{ search: search || null, pattern: `%${search ?? ''}%` });

/** EX13 — blocked by a transcript hold; final only after the degree is conferred; numbered with a stored snapshot. */
export async function issueTranscript(studentId, type, actor) {
  const data = await transcriptData(studentId);
  const holds = await holdsBlocking([Number(studentId)], 'transcript');
  if (holds.size) throw fail(423, 'HOLD_BLOCKS', `A ${holds.get(Number(studentId)).toLowerCase()} hold blocks transcripts for this student.`);
  if (!data.terms.length) throw fail(409, 'INVALID_STATE', 'The student has no published results yet.');
  if (type === 'final' && !data.student.degreeNo) throw fail(409, 'INVALID_STATE', 'A final transcript is issued only after the degree is conferred. Issue a provisional one.');
  const id = await transaction(async (t) => {
    const rowId = await insertRow('transcripts', { studentId, transcriptNo: `PENDING-${Date.now()}-${studentId}`, transcriptType: type, issuedBy: actor.userId }, t);
    const number = `TR-${new Date().getFullYear()}-${String(rowId).padStart(8, '0')}`;
    await exec('UPDATE transcripts SET transcript_no = :number, snapshot = :snapshot WHERE id = :id', { number, id: rowId, snapshot: JSON.stringify({ ...data, transcriptNo: number, transcriptType: type }) }, t);
    return rowId;
  });
  await audit({ userId: actor.userId, action: 'issue', entityType: 'transcript', entityId: id, after: { studentId, type }, context: actor.context });
  return getTranscript(id);
}

export async function getTranscript(id) {
  const row = await one('SELECT t.id, t.transcript_no, t.transcript_type, t.issued_on, t.snapshot, u.full_name AS issued_by_name FROM transcripts t LEFT JOIN users u ON u.id = t.issued_by WHERE t.id = :id', { id });
  if (!row) throw notFound('Transcript');
  return { ...row, snapshot: json(row.snapshot, null) };
}

/** Student view (S-07): blocked by a transcript hold (EX11/EX13). */
export async function studentTranscript(userId) {
  const studentId = await studentByUser(userId);
  await assertNoHold(studentId, 'transcript');
  const data = await transcriptData(studentId);
  return { ...data, issued: await rows('SELECT transcript_no, transcript_type, issued_on FROM transcripts WHERE student_id = :studentId ORDER BY issued_on DESC', { studentId }) };
}

// ── EX14 degree audit ────────────────────────────────────────────────────────

export async function runDegreeAudit(studentId, actor) {
  const rules = await regulations();
  const student = await one(`SELECT s.id, s.registration_no, s.full_name, s.cgpa, s.earned_credits, b.curriculum_id, cu.total_credit_hours, p.min_cgpa_graduation AS min_cgpa
    FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id LEFT JOIN curricula cu ON cu.id = b.curriculum_id WHERE s.id = :studentId`, { studentId });
  if (!student) throw notFound('Student');
  if (!student.curriculumId) throw fail(409, 'INVALID_STATE', 'Assign the student to a batch with a curriculum before running a degree audit.');
  const courses = await rows(`SELECT cc.course_id, cc.semester_number, cc.elective_group_id, c.code, c.title, c.credit_hours_theory + c.credit_hours_lab AS credit_hours, eg.name AS elective_group, eg.min_credits AS group_min_credits
    FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id LEFT JOIN curriculum_elective_groups eg ON eg.id = cc.elective_group_id WHERE cc.curriculum_id = :curriculumId ORDER BY cc.semester_number, cc.sort_order`, { curriculumId: student.curriculumId }, undefined, ['creditHours', 'groupMinCredits']);
  const passed = new Set((await rows(`SELECT DISTINCT o.course_id FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections s ON s.id = e.class_section_id
    JOIN course_offerings o ON o.id = s.course_offering_id WHERE e.student_id = :studentId AND r.is_passed = 1`, { studentId })).map((row) => Number(row.courseId)));
  const required = courses.filter((row) => !row.electiveGroupId);
  const outstanding = required.filter((row) => !passed.has(Number(row.courseId))).map((row) => ({ type: 'course', courseId: row.courseId, code: row.code, title: row.title, semester: row.semesterNumber, reason: 'Required course not passed' }));
  const groups = new Map();
  for (const row of courses.filter((item) => item.electiveGroupId)) {
    const group = groups.get(row.electiveGroupId) ?? { name: row.electiveGroup, minCredits: Number(row.groupMinCredits ?? 0), earnedCredits: 0 };
    if (passed.has(Number(row.courseId))) group.earnedCredits += Number(row.creditHours);
    groups.set(row.electiveGroupId, group);
  }
  for (const group of groups.values()) if (group.earnedCredits < group.minCredits) outstanding.push({ type: 'electives', reason: `${group.name}: ${group.earnedCredits} of ${group.minCredits} elective credits` });
  const minCgpa = Number(student.minCgpa ?? rules.minGraduationCgpa);
  const requiredCredits = Number(student.totalCreditHours ?? 0);
  if (requiredCredits && Number(student.earnedCredits) < requiredCredits) outstanding.push({ type: 'credits', reason: `${student.earnedCredits} of ${requiredCredits} credit hours earned` });
  if (Number(student.cgpa) < minCgpa) outstanding.push({ type: 'cgpa', reason: `CGPA ${Number(student.cgpa).toFixed(2)} is below ${minCgpa.toFixed(2)}` });
  const degreeHold = (await holdsBlocking([Number(studentId)], 'degree')).get(Number(studentId));
  if (degreeHold) outstanding.push({ type: 'hold', reason: `${degreeHold[0]}${degreeHold.slice(1).toLowerCase()} hold blocks the degree` });
  const result = { curriculumId: student.curriculumId, requiredCount: required.length, passedRequired: required.filter((row) => passed.has(Number(row.courseId))).length,
    electiveGroups: [...groups.values()], earnedCredits: Number(student.earnedCredits), requiredCredits, cgpa: Number(student.cgpa), minCgpa, outstanding, eligible: outstanding.length === 0 };
  const id = await insertRow('degree_audits', { studentId, curriculumId: student.curriculumId, result, eligible: result.eligible });
  await audit({ userId: actor.userId, action: 'run', entityType: 'degree_audit', entityId: id, after: { eligible: result.eligible, outstanding: outstanding.length }, context: actor.context });
  return { id, student: { id: student.id, registrationNo: student.registrationNo, fullName: student.fullName }, ...result };
}

export async function runBatchAudit(batchId, actor) {
  const students = await rows("SELECT id FROM students WHERE batch_id = :batchId AND status IN ('active', 'graduated') ORDER BY registration_no", { batchId });
  if (!students.length) throw invalid('batchId', 'This batch has no active students.');
  const audits = [];
  for (const row of students) audits.push(await runDegreeAudit(row.id, actor));
  return { audits, eligible: audits.filter((row) => row.eligible).length };
}

export const listDegreeAudits = () => rows(`SELECT a.id, a.student_id, a.result, a.eligible, a.run_at, s.registration_no, s.full_name, b.code AS batch_code
  FROM degree_audits a JOIN students s ON s.id = a.student_id LEFT JOIN batches b ON b.id = s.batch_id
  WHERE a.id = (SELECT latest.id FROM degree_audits latest WHERE latest.student_id = a.student_id ORDER BY latest.run_at DESC, latest.id DESC LIMIT 1)
  ORDER BY a.run_at DESC LIMIT 200`).then((list) => list.map((row) => ({ ...row, result: json(row.result, {}) })));

// ── EX15 convocation ─────────────────────────────────────────────────────────

export const listConvocations = () => rows(`SELECT c.id, c.title, c.held_on, c.venue_room_id, c.status, r.code AS room_code, COUNT(d.student_id) AS conferral_count
  FROM convocations c JOIN rooms r ON r.id = c.venue_room_id LEFT JOIN degree_conferrals d ON d.convocation_id = c.id GROUP BY c.id, r.code ORDER BY c.held_on DESC`);

export async function createConvocation(input, actor) {
  const id = await insertRow('convocations', input);
  await audit({ userId: actor.userId, action: 'create', entityType: 'convocation', entityId: id, after: input, context: actor.context });
  return one('SELECT * FROM convocations WHERE id = :id', { id });
}

const LATEST_ELIGIBLE = `a.id = (SELECT latest.id FROM degree_audits latest WHERE latest.student_id = s.id ORDER BY latest.run_at DESC, latest.id DESC LIMIT 1) AND a.eligible = 1`;

/** Students with a current eligible audit; `cleared` says whether the graduation clearance is complete. */
export const eligibleGraduates = () => rows(`SELECT s.id, s.registration_no, s.full_name, s.cgpa, p.code AS program_code, b.code AS batch_code, a.run_at AS audited_at,
    EXISTS (SELECT 1 FROM clearance_requests q WHERE q.student_id = s.id AND q.purpose = 'graduation' AND q.status = 'completed') AS is_cleared
  FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id JOIN degree_audits a ON a.student_id = s.id AND ${LATEST_ELIGIBLE}
  WHERE s.status = 'active' AND NOT EXISTS (SELECT 1 FROM degree_conferrals d WHERE d.student_id = s.id) ORDER BY s.registration_no`);

export const listConferrals = (convocationId) => rows(`SELECT d.id, d.degree_no, d.conferred_on, s.registration_no, s.full_name, s.cgpa, p.name AS program_name
  FROM degree_conferrals d JOIN students s ON s.id = d.student_id JOIN programs p ON p.id = s.program_id WHERE (:convocationId IS NULL OR d.convocation_id = :convocationId) ORDER BY d.degree_no`, { convocationId: convocationId ?? null });

/** EX15 — current eligible audit + completed graduation clearance; degree number generated. */
export async function conferDegree(convocationId, studentId, degreeNo, actor) {
  const convocation = await one("SELECT id, status, held_on FROM convocations WHERE id = :id AND status IN ('planned', 'open')", { id: convocationId });
  if (!convocation) throw notFound('Open convocation');
  const student = await one(`SELECT s.id, s.status, p.code AS program_code FROM students s JOIN programs p ON p.id = s.program_id JOIN degree_audits a ON a.student_id = s.id AND ${LATEST_ELIGIBLE} WHERE s.id = :studentId`, { studentId });
  if (!student) throw fail(409, 'INVALID_STATE', 'The student has no current eligible degree audit (EX14). Run the audit first.');
  const cleared = await one("SELECT id FROM clearance_requests WHERE student_id = :studentId AND purpose = 'graduation' AND status = 'completed'", { studentId });
  if (!cleared) throw fail(409, 'INVALID_STATE', 'The graduation clearance is not complete (Students → Clearance).');
  if (await one('SELECT id FROM degree_conferrals WHERE student_id = :studentId', { studentId })) throw fail(409, 'INVALID_STATE', 'This degree is already conferred.');
  const year = String(convocation.heldOn instanceof Date ? convocation.heldOn.toISOString() : convocation.heldOn).slice(0, 4);
  const result = await transaction(async (t) => {
    let number = degreeNo;
    if (!number) {
      const prefix = `NBU-${student.programCode}-${year}-`;
      const last = await one('SELECT degree_no FROM degree_conferrals WHERE degree_no LIKE :pattern ORDER BY degree_no DESC LIMIT 1 FOR UPDATE', { pattern: `${prefix}%` }, t, []);
      number = `${prefix}${String(Number(last?.degreeNo?.slice(prefix.length) ?? 0) + 1).padStart(4, '0')}`;
    }
    const id = await insertRow('degree_conferrals', { studentId, convocationId, degreeNo: number, conferredOn: convocation.heldOn }, t);
    await exec("UPDATE students SET status = 'graduated', version = version + 1 WHERE id = :studentId", { studentId }, t);
    return { id, degreeNo: number };
  });
  await audit({ userId: actor.userId, action: 'confer', entityType: 'degree_conferral', entityId: result.id, after: { studentId, convocationId, degreeNo: result.degreeNo }, context: actor.context });
  return result;
}

// ── TR13 GPA by term ───────────────────────────────────────────────────

/** TR13 — the student's GPA per term beside the average of their batch, oldest first. The average needs at least this many results. */
const MIN_CLASS_RESULTS = 5;
export async function studentGpaTrend(userId) {
  const studentId = await studentByUser(userId);
  await assertNoHold(studentId, 'results');
  const list = await rows(`SELECT tr.term_id, t.code AS term_code, t.name AS term_name, tr.sgpa, tr.cgpa, tr.earned_credits, c.results AS class_results, c.class_sgpa, c.class_cgpa,
      (SELECT ROUND(100 * SUM(m.status IN ('present', 'late')) / NULLIF(SUM(m.status <> 'leave'), 0), 1) FROM student_enrollments e JOIN attendance_sessions a ON a.class_section_id = e.class_section_id AND a.status IN ('submitted', 'locked')
        JOIN attendance_marks m ON m.attendance_session_id = a.id AND m.student_enrollment_id = e.id WHERE e.student_id = tr.student_id AND e.term_id = tr.term_id) AS attendance_percent
    FROM term_results tr JOIN terms t ON t.id = tr.term_id JOIN students s ON s.id = tr.student_id
    LEFT JOIN (SELECT x.term_id, y.batch_id, COUNT(*) AS results, ROUND(AVG(x.sgpa), 2) AS class_sgpa, ROUND(AVG(x.cgpa), 2) AS class_cgpa FROM term_results x JOIN students y ON y.id = x.student_id GROUP BY x.term_id, y.batch_id) c
      ON c.term_id = tr.term_id AND c.batch_id = s.batch_id
    WHERE tr.student_id = :studentId ORDER BY t.starts_on`, { studentId }, undefined, ['sgpa', 'cgpa', 'earnedCredits', 'classResults', 'classSgpa', 'classCgpa', 'attendancePercent']);
  return list.map(({ classResults, ...row }) => (Number(classResults) >= MIN_CLASS_RESULTS ? row : { ...row, classSgpa: null, classCgpa: null }));
}
