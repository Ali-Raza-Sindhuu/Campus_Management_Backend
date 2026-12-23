import { audit, inScope } from '../identity/index.js';
import { examEligibility, recheckProvisional } from '../registration/index.js';
import { applyTermStanding } from '../students/index.js';
import { exec, fail, holdsBlocking, insertRow, invalid, json, notFound, one, regulations, rows, studentByUser, transaction } from './shared.js';

/** Assessment schemes, marks, result approval, grading and GPA, grade changes — docs/13 §9.0 EX5–EX12. */

const round2 = (value) => Math.round(Number(value) * 100) / 100;

// ── EX5 scheme and marks ────────────────────────────────────────────────────

export async function getAssessmentScheme(sectionId) {
  const scheme = await one('SELECT id, class_section_id, status, version FROM assessment_schemes WHERE class_section_id = :sectionId', { sectionId });
  if (!scheme) return null;
  scheme.components = await rows(`SELECT c.id, c.name, c.component_type, c.total_marks, c.weight_percent, c.clo_id, c.due_on, c.is_published, c.sort_order,
      (SELECT COUNT(*) FROM assessment_marks m WHERE m.component_id = c.id) AS marked_count
    FROM assessment_components c WHERE c.scheme_id = :schemeId ORDER BY c.sort_order, c.id`, { schemeId: scheme.id });
  return scheme;
}

export async function saveAssessmentScheme(sectionId, input, actor) {
  const section = await one('SELECT id FROM class_sections WHERE id = :sectionId', { sectionId });
  if (!section) throw notFound('Class section');
  if (input.components.reduce((sum, item) => sum + Number(item.weightPercent), 0) > 100.001) throw invalid('components', 'Assessment weights cannot exceed 100%.');
  const before = await one('SELECT * FROM assessment_schemes WHERE class_section_id = :sectionId', { sectionId });
  if (before?.status === 'locked') throw fail(409, 'INVALID_STATE', 'The assessment scheme is locked.');
  if (before) {
    const marked = await one('SELECT COUNT(*) AS total FROM assessment_marks m JOIN assessment_components c ON c.id = m.component_id WHERE c.scheme_id = :id', { id: before.id }, undefined, ['total']);
    if (marked.total > 0) throw fail(409, 'INVALID_STATE', 'Marks are already entered: the scheme can no longer change.');
  }
  const schemeId = await transaction(async (t) => {
    let id = before?.id;
    if (!id) id = await insertRow('assessment_schemes', { classSectionId: sectionId, status: 'draft' }, t);
    else if (!(await exec('UPDATE assessment_schemes SET version = version + 1 WHERE id = :id AND version = :version', { id, version: input.version ?? before.version }, t))) throw fail(409, 'VERSION_CONFLICT', 'This assessment scheme changed. Reload and try again.');
    await exec('DELETE FROM assessment_components WHERE scheme_id = :id', { id }, t);
    for (const [index, item] of input.components.entries()) {
      const { id: _ignored, ...component } = item;
      await insertRow('assessment_components', { schemeId: id, ...component, sortOrder: index }, t);
    }
    return id;
  });
  await audit({ userId: actor.userId, action: before ? 'update' : 'create', entityType: 'assessment_scheme', entityId: schemeId, before, after: input, context: actor.context });
  return getAssessmentScheme(sectionId);
}

export async function lockAssessmentScheme(sectionId, actor) {
  const scheme = await getAssessmentScheme(sectionId);
  if (!scheme) throw notFound('Assessment scheme');
  const weight = scheme.components.reduce((sum, item) => sum + Number(item.weightPercent), 0);
  if (!scheme.components.length || Math.abs(weight - 100) > 0.01) throw invalid('components', `Component weights must total exactly 100% before locking (now ${round2(weight)}%).`);
  if (scheme.status === 'locked') return scheme;
  await exec("UPDATE assessment_schemes SET status = 'locked', version = version + 1 WHERE id = :id AND status = 'draft'", { id: scheme.id });
  await audit({ userId: actor.userId, action: 'lock', entityType: 'assessment_scheme', entityId: scheme.id, after: { weightPercent: weight }, context: actor.context });
  return getAssessmentScheme(sectionId);
}

export const assessmentRoster = (sectionId) => rows(`SELECT e.id AS student_enrollment_id, s.registration_no, s.full_name FROM student_enrollments e JOIN students s ON s.id = e.student_id
  WHERE e.class_section_id = :sectionId AND e.status IN ('registered', 'completed') ORDER BY s.registration_no`, { sectionId });

/** Enrolment ids of a section barred from the final by short attendance (RG14 short or not condoned). */
async function shortAttendance(sectionId) {
  const section = await one('SELECT o.term_id FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE s.id = :sectionId', { sectionId });
  if (!section) return new Set();
  const list = await examEligibility({ termId: section.termId, sectionId });
  return new Set(list.rows.filter((row) => ['short', 'condonable'].includes(row.eligibility)).map((row) => Number(row.enrollmentId)));
}

async function componentOf(componentId) {
  const component = await one(`SELECT c.id, c.name, c.component_type, c.total_marks, c.is_published, sc.class_section_id, sc.status AS scheme_status
    FROM assessment_components c JOIN assessment_schemes sc ON sc.id = c.scheme_id WHERE c.id = :componentId`, { componentId });
  if (!component) throw notFound('Assessment component');
  return component;
}

export async function getComponentMarks(componentId) {
  const component = await componentOf(componentId);
  const barred = component.componentType === 'final' ? await shortAttendance(component.classSectionId) : new Set();
  const marks = (await rows(`SELECT e.id AS student_enrollment_id, m.obtained_marks, COALESCE(m.is_absent, 0) AS is_absent, m.remarks, s.registration_no, s.full_name
      FROM student_enrollments e JOIN students s ON s.id = e.student_id LEFT JOIN assessment_marks m ON m.component_id = :componentId AND m.student_enrollment_id = e.id
      WHERE e.class_section_id = :sectionId AND e.status IN ('registered', 'completed') ORDER BY s.registration_no`, { componentId, sectionId: component.classSectionId }))
    .map((row) => ({ ...row, isAbsent: Boolean(Number(row.isAbsent)), isBarred: barred.has(Number(row.studentEnrollmentId)) }));
  return { ...component, componentId: component.id, marks };
}

/** EX5 — marks between 0 and the total; a student barred by short attendance is absent in the final. */
export async function saveComponentMarks(componentId, marks, actor) {
  const component = await componentOf(componentId);
  if (component.isPublished) throw fail(409, 'INVALID_STATE', 'Published marks are read-only.');
  if (new Set(marks.map((row) => String(row.studentEnrollmentId))).size !== marks.length) throw invalid('marks', 'A student may appear only once.');
  const roster = new Set((await assessmentRoster(component.classSectionId)).map((row) => Number(row.studentEnrollmentId)));
  if (marks.some((row) => !roster.has(Number(row.studentEnrollmentId)))) throw invalid('marks', 'Every mark must belong to a student enrolled in this section.');
  const barred = component.componentType === 'final' ? await shortAttendance(component.classSectionId) : new Set();
  for (const row of marks) {
    if (barred.has(Number(row.studentEnrollmentId))) continue;
    if (!row.isAbsent && (row.obtainedMarks === null || row.obtainedMarks === undefined || Number(row.obtainedMarks) < 0 || Number(row.obtainedMarks) > Number(component.totalMarks))) {
      throw invalid('marks', `Marks must be between 0 and ${component.totalMarks}.`);
    }
  }
  await transaction(async (t) => {
    for (const row of marks) {
      const isBarred = barred.has(Number(row.studentEnrollmentId));
      const absent = isBarred || Boolean(row.isAbsent);
      await exec(`INSERT INTO assessment_marks (component_id, student_enrollment_id, obtained_marks, is_absent, remarks) VALUES (:componentId, :enrollmentId, :marks, :absent, :remarks)
        ON DUPLICATE KEY UPDATE obtained_marks = VALUES(obtained_marks), is_absent = VALUES(is_absent), remarks = VALUES(remarks)`,
      { componentId, enrollmentId: row.studentEnrollmentId, marks: absent ? 0 : row.obtainedMarks, absent: Number(absent), remarks: isBarred ? 'Barred: short attendance' : row.remarks ?? null }, t);
    }
  });
  await audit({ userId: actor.userId, action: 'marks_update', entityType: 'assessment_component', entityId: componentId, after: { count: marks.length }, context: actor.context });
  return getComponentMarks(componentId);
}

export async function publishComponent(componentId, actor) {
  const component = await componentOf(componentId);
  if (component.schemeStatus !== 'locked') throw fail(409, 'INVALID_STATE', 'Lock the assessment scheme before publishing marks.');
  if (component.isPublished) return getComponentMarks(componentId);
  if (component.componentType === 'final') {
    for (const enrollmentId of await shortAttendance(component.classSectionId)) {
      await exec(`INSERT INTO assessment_marks (component_id, student_enrollment_id, obtained_marks, is_absent, remarks) VALUES (:componentId, :enrollmentId, 0, 1, 'Barred: short attendance')
        ON DUPLICATE KEY UPDATE obtained_marks = 0, is_absent = 1, remarks = 'Barred: short attendance'`, { componentId, enrollmentId });
    }
  }
  const marked = new Set((await rows('SELECT student_enrollment_id FROM assessment_marks WHERE component_id = :componentId', { componentId })).map((row) => Number(row.studentEnrollmentId)));
  const missing = (await assessmentRoster(component.classSectionId)).filter((row) => !marked.has(Number(row.studentEnrollmentId)));
  if (missing.length) throw invalid('marks', `Enter marks for every student before publishing (${missing.length} missing, e.g. ${missing[0].registrationNo}).`);
  await exec('UPDATE assessment_components SET is_published = 1 WHERE id = :componentId', { componentId });
  await audit({ userId: actor.userId, action: 'publish', entityType: 'assessment_component', entityId: componentId, context: actor.context });
  return getComponentMarks(componentId);
}

export async function studentAssessments(userId, sectionId) {
  const studentId = await studentByUser(userId);
  const enrollment = await one('SELECT id FROM student_enrollments WHERE student_id = :studentId AND class_section_id = :sectionId', { studentId, sectionId });
  if (!enrollment) throw notFound('Course enrolment');
  const list = await rows(`SELECT c.id, c.name, c.component_type, c.total_marks, c.weight_percent, c.due_on, c.is_published, m.obtained_marks, m.is_absent, m.remarks
    FROM assessment_components c JOIN assessment_schemes sc ON sc.id = c.scheme_id LEFT JOIN assessment_marks m ON m.component_id = c.id AND m.student_enrollment_id = :enrollmentId
    WHERE sc.class_section_id = :sectionId ORDER BY c.sort_order, c.id`, { sectionId, enrollmentId: enrollment.id });
  return list.map((row) => (row.isPublished ? { ...row, isAbsent: Boolean(Number(row.isAbsent)) } : { ...row, obtainedMarks: null, isAbsent: false, remarks: null }));
}

// ── EX6 / EX7 submission and approval ────────────────────────────────────────

export async function listSectionResults(termId, scope = null) {
  return rows(`SELECT sr.id AS section_result_id, s.id AS class_section_id, COALESCE(sr.status, 'draft') AS status, sr.submitted_by, su.full_name AS submitted_by_name, sr.return_note, sr.version, sr.published_at,
      s.code AS section_code, c.code AS course_code, c.title AS course_title, b.code AS batch_code, emp.full_name AS instructor_name, o.term_id,
      (SELECT COUNT(*) FROM student_enrollments e WHERE e.class_section_id = s.id AND e.status IN ('registered', 'completed')) AS enrollment_count,
      (SELECT COUNT(*) FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id WHERE e.class_section_id = s.id) AS published_count,
      (SELECT sc.status FROM assessment_schemes sc WHERE sc.class_section_id = s.id) AS scheme_status,
      (SELECT COUNT(*) FROM assessment_components ac JOIN assessment_schemes sc ON sc.id = ac.scheme_id WHERE sc.class_section_id = s.id) AS component_count,
      (SELECT COUNT(*) FROM assessment_components ac JOIN assessment_schemes sc ON sc.id = ac.scheme_id WHERE sc.class_section_id = s.id AND ac.is_published = 1) AS published_components
    FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id LEFT JOIN batches b ON b.id = o.offered_for_batch_id
    LEFT JOIN employees emp ON emp.id = s.instructor_employee_id LEFT JOIN section_results sr ON sr.class_section_id = s.id LEFT JOIN users su ON su.id = sr.submitted_by
    WHERE o.term_id = :termId AND s.status = 'active' AND ${inScope(scope, 'o.department_id')} ORDER BY FIELD(COALESCE(sr.status, 'draft'), 'submitted', 'hod_approved', 'controller_approved', 'draft', 'published', 'locked'), c.code, s.code`, { termId });
}

async function bandsFor(sectionId, t) {
  const scheme = await one(`SELECT COALESCE(cs.grading_scheme_id, (SELECT id FROM grading_schemes WHERE is_default = 1 LIMIT 1)) AS id FROM class_sections cs WHERE cs.id = :sectionId`, { sectionId }, t, []);
  if (!scheme?.id) throw fail(409, 'INVALID_STATE', 'Set a default grading scheme before grading.');
  return rows('SELECT letter, min_percent, grade_point, is_passing FROM grading_scheme_bands WHERE grading_scheme_id = :id ORDER BY min_percent DESC', { id: scheme.id }, t, ['minPercent', 'gradePoint']);
}

/** EX8 — totals and grades of a section (used by the preview and by publishing). */
async function gradeSection(sectionId, t) {
  const components = await rows(`SELECT ac.id, ac.name, ac.component_type, ac.total_marks, ac.weight_percent, ac.is_published FROM assessment_components ac
    JOIN assessment_schemes sc ON sc.id = ac.scheme_id WHERE sc.class_section_id = :sectionId ORDER BY ac.sort_order, ac.id`, { sectionId }, t);
  const roster = await rows(`SELECT e.id AS enrollment_id, e.student_id, s.registration_no, s.full_name FROM student_enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.class_section_id = :sectionId AND e.status IN ('registered', 'completed') ORDER BY s.registration_no`, { sectionId }, t);
  const marks = components.length ? await rows('SELECT component_id, student_enrollment_id, obtained_marks, is_absent FROM assessment_marks WHERE component_id IN (:ids)', { ids: components.map((c) => c.id) }, t) : [];
  const bands = await bandsFor(sectionId, t);
  const barred = await shortAttendance(sectionId);
  const students = roster.map((student) => {
    let total = 0; let missing = 0;
    const byComponent = components.map((component) => {
      const mark = marks.find((m) => Number(m.componentId) === Number(component.id) && Number(m.studentEnrollmentId) === Number(student.enrollmentId));
      if (!mark) { missing += 1; return { componentId: component.id, obtained: null, absent: false }; }
      const absent = Boolean(Number(mark.isAbsent));
      if (!absent) total += (Number(mark.obtainedMarks) / Number(component.totalMarks)) * Number(component.weightPercent);
      return { componentId: component.id, obtained: absent ? null : Number(mark.obtainedMarks), absent };
    });
    total = round2(total);
    const sa = barred.has(Number(student.enrollmentId));
    const failBand = bands.find((band) => !Number(band.isPassing)) ?? bands[bands.length - 1];
    const band = sa ? failBand : bands.find((item) => total >= Number(item.minPercent)) ?? failBand;
    return { ...student, marks: byComponent, missing, totalPercent: total, letter: band.letter, gradePoint: Number(band.gradePoint), passed: !sa && Boolean(Number(band.isPassing)), remark: sa ? 'SA' : null };
  });
  const withdrawn = await rows(`SELECT e.id AS enrollment_id, e.student_id, s.registration_no, s.full_name FROM student_enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.class_section_id = :sectionId AND e.status = 'withdrawn' ORDER BY s.registration_no`, { sectionId }, t);
  return { components, students, withdrawn, bands };
}

/** A-503 detail: marks matrix, grades, distribution and anomalies. */
export async function sectionResultDetail(sectionId) {
  const section = await one(`SELECT s.id, s.code AS section_code, c.code AS course_code, c.title AS course_title, c.credit_hours_theory + c.credit_hours_lab AS credits, o.term_id, t.code AS term_code,
      emp.full_name AS instructor_name, COALESCE(sr.status, 'draft') AS status, sr.version, sr.return_note, sr.approvals, sr.published_at, su.full_name AS submitted_by_name
    FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = o.term_id
    LEFT JOIN employees emp ON emp.id = s.instructor_employee_id LEFT JOIN section_results sr ON sr.class_section_id = s.id LEFT JOIN users su ON su.id = sr.submitted_by WHERE s.id = :sectionId`, { sectionId });
  if (!section) throw notFound('Class section');
  const graded = await gradeSection(sectionId);
  const distribution = graded.bands.map((band) => ({ letter: band.letter, count: graded.students.filter((row) => row.letter === band.letter).length }));
  const anomalies = [];
  const missing = graded.students.filter((row) => row.missing > 0 && row.remark !== 'SA').length;
  if (missing) anomalies.push(`${missing} student${missing === 1 ? '' : 's'} with missing marks`);
  const sa = graded.students.filter((row) => row.remark === 'SA').length;
  if (sa) anomalies.push(`${sa} barred by short attendance (graded F, SA)`);
  if (!missing && graded.students.length >= 5 && distribution.some((row) => row.count === graded.students.length)) anomalies.push('Every student has the same grade');
  const failing = graded.students.filter((row) => !row.passed).length;
  if (!missing && graded.students.length >= 5 && failing / graded.students.length > 0.4) anomalies.push(`${Math.round((100 * failing) / graded.students.length)}% of the class fails`);
  return { ...section, schemeStatus: (await getAssessmentScheme(sectionId))?.status ?? null, approvals: json(section.approvals, {}), ...graded, distribution, anomalies };
}

export async function submitSectionResults(sectionId, actor) {
  const scheme = await getAssessmentScheme(sectionId);
  if (!scheme || scheme.status !== 'locked') throw fail(409, 'INVALID_STATE', 'Lock the assessment scheme before submitting results.');
  const roster = await assessmentRoster(sectionId);
  if (!roster.length) throw invalid('sectionId', 'There are no enrolled students in this section.');
  const unpublished = scheme.components.find((component) => !component.isPublished);
  if (unpublished) throw fail(409, 'INVALID_STATE', `Publish the ${unpublished.name} marks before submitting results (EX6).`);
  const existing = await one('SELECT * FROM section_results WHERE class_section_id = :sectionId', { sectionId });
  if (existing && existing.status !== 'draft') throw fail(409, 'INVALID_STATE', 'This result is already submitted.');
  if (existing) await exec("UPDATE section_results SET status = 'submitted', submitted_by = :userId, return_note = NULL, version = version + 1 WHERE id = :id", { id: existing.id, userId: actor.userId });
  else await insertRow('section_results', { classSectionId: sectionId, status: 'submitted', submittedBy: actor.userId, approvals: {} });
  await audit({ userId: actor.userId, action: 'submit', entityType: 'section_result', entityId: existing?.id ?? sectionId, context: actor.context });
  return one('SELECT * FROM section_results WHERE class_section_id = :sectionId', { sectionId });
}

const TRANSITIONS = { return: ['submitted', 'hod_approved', 'controller_approved'], approve: ['submitted'], controller_approve: ['hod_approved'], publish: ['controller_approved'] };
const NEXT = { return: 'draft', approve: 'hod_approved', controller_approve: 'controller_approved', publish: 'published' };

/** EX7 — HOD approve → Controller approve → publish; return with a note; no self-approval. */
export async function transitionSectionResult(sectionId, action, note, actor) {
  const record = await one('SELECT * FROM section_results WHERE class_section_id = :sectionId', { sectionId });
  if (!record) throw notFound('Section result');
  if (!TRANSITIONS[action]?.includes(record.status)) throw fail(409, 'INVALID_STATE', `This step is not possible while the result is ${record.status.replaceAll('_', ' ')}.`);
  if (action !== 'return' && Number(record.submittedBy) === Number(actor.userId)) throw fail(403, 'SELF_APPROVAL', 'You submitted this result, so someone else must approve it (EX7).');
  if (action === 'return' && String(note ?? '').trim().length < 5) throw invalid('note', 'Say what must be corrected (at least 5 characters).');
  let studentIds = [];
  await transaction(async (t) => {
    const current = await one('SELECT id, status, version, approvals FROM section_results WHERE id = :id FOR UPDATE', { id: record.id }, t);
    if (Number(current.version) !== Number(record.version)) throw fail(409, 'VERSION_CONFLICT', 'This result changed while you were reviewing it. Reload and try again.');
    if (action === 'publish') studentIds = await publishGrades(sectionId, t);
    if (action === 'return') await exec('UPDATE assessment_components SET is_published = 0 WHERE scheme_id = (SELECT id FROM assessment_schemes WHERE class_section_id = :sectionId)', { sectionId }, t);
    const approvals = json(current.approvals, {}) ?? {};
    approvals[action] = { userId: actor.userId, at: new Date().toISOString(), note: note ?? null };
    await exec(`UPDATE section_results SET status = :status, return_note = :returnNote, approvals = :approvals, version = version + 1 ${action === 'publish' ? ', published_at = NOW()' : ''} WHERE id = :id`,
      { status: NEXT[action], returnNote: action === 'return' ? note : null, approvals: JSON.stringify(approvals), id: record.id }, t);
  });
  await audit({ userId: actor.userId, action, entityType: 'section_result', entityId: record.id, before: { status: record.status }, after: { status: NEXT[action], note }, context: actor.context });
  let standing = null;
  if (action === 'publish') standing = await afterPublish(studentIds, (await one('SELECT o.term_id FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id WHERE s.id = :sectionId', { sectionId })).termId);
  return { ...(await one('SELECT * FROM section_results WHERE id = :id', { id: record.id })), standing };
}

// ── EX8 – EX10 grades, GPA and standing ──────────────────────────────────────

async function publishGrades(sectionId, t) {
  const graded = await gradeSection(sectionId, t);
  if (graded.students.some((row) => row.missing > 0)) throw invalid('marks', 'Some marks are missing: the result cannot be published.');
  const course = await one('SELECT c.credit_hours_theory + c.credit_hours_lab AS credits FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id WHERE s.id = :sectionId', { sectionId }, t);
  const upsert = (enrollmentId, values) => exec(`INSERT INTO student_course_results (student_enrollment_id, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status, remark, in_gpa)
      VALUES (:enrollmentId, :total, :letter, :gradePoint, :quality, :credits, :passed, 'published', :remark, :inGpa)
      ON DUPLICATE KEY UPDATE total_percent = VALUES(total_percent), letter_grade = VALUES(letter_grade), grade_point = VALUES(grade_point), quality_points = VALUES(quality_points),
      credit_hours = VALUES(credit_hours), is_passed = VALUES(is_passed), result_status = 'published', remark = VALUES(remark), in_gpa = VALUES(in_gpa)`, { enrollmentId, ...values }, t);
  for (const row of graded.students) {
    await upsert(row.enrollmentId, { total: row.totalPercent, letter: row.letter, gradePoint: row.gradePoint, quality: round2(row.gradePoint * course.credits), credits: course.credits, passed: Number(row.passed), remark: row.remark, inGpa: 1 });
    await exec("UPDATE student_enrollments SET status = 'completed' WHERE id = :id AND status = 'registered'", { id: row.enrollmentId }, t);
  }
  for (const row of graded.withdrawn) await upsert(row.enrollmentId, { total: 0, letter: 'W', gradePoint: 0, quality: 0, credits: course.credits, passed: 0, remark: 'W', inGpa: 0 });
  const ids = [...new Set([...graded.students, ...graded.withdrawn].map((row) => Number(row.studentId)))];
  for (const studentId of ids) await recomputeStudent(studentId, t);
  return ids;
}

/**
 * EX9 — recomputes a student's GPA from every published result: SGPA per term from that term's attempts,
 * CGPA from the best attempt of each course up to that term, superseded attempts flagged `in_gpa` 0.
 */
export async function recomputeStudent(studentId, t) {
  const results = await rows(`SELECT r.id, r.grade_point, r.quality_points, r.credit_hours, r.is_passed, r.remark, r.in_gpa, o.course_id, e.term_id, tm.starts_on
    FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections cs ON cs.id = e.class_section_id
    JOIN course_offerings o ON o.id = cs.course_offering_id JOIN terms tm ON tm.id = e.term_id WHERE e.student_id = :studentId ORDER BY tm.starts_on, r.id`, { studentId }, t);
  const counted = results.filter((row) => row.remark !== 'W');
  const terms = [...new Map(results.map((row) => [Number(row.termId), row.startsOn])).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const best = (list) => {
    const map = new Map();
    for (const row of list) { const key = Number(row.courseId); const held = map.get(key); if (!held || Number(row.gradePoint) >= Number(held.gradePoint)) map.set(key, row); }
    return [...map.values()];
  };
  const summaries = [];
  for (const [termId, startsOn] of terms) {
    const mine = counted.filter((row) => Number(row.termId) === termId);
    const upTo = counted.filter((row) => String(row.startsOn) <= String(startsOn));
    const bestUpTo = best(upTo);
    const sum = (list, key) => list.reduce((total, row) => total + Number(row[key]), 0);
    const attempted = sum(mine, 'creditHours');
    const sgpa = attempted ? round2(sum(mine, 'qualityPoints') / attempted) : 0;
    const cumulative = sum(bestUpTo, 'creditHours');
    const cgpa = cumulative ? round2(sum(bestUpTo, 'qualityPoints') / cumulative) : 0;
    const earned = sum(mine.filter((row) => Number(row.isPassed)), 'creditHours');
    await exec(`INSERT INTO term_results (student_id, term_id, attempted_credits, earned_credits, sgpa, cgpa) VALUES (:studentId, :termId, :attempted, :earned, :sgpa, :cgpa)
      ON DUPLICATE KEY UPDATE attempted_credits = VALUES(attempted_credits), earned_credits = VALUES(earned_credits), sgpa = VALUES(sgpa), cgpa = VALUES(cgpa)`, { studentId, termId, attempted, earned, sgpa, cgpa }, t);
    summaries.push({ termId, sgpa, cgpa, credits: attempted, hasFail: mine.some((row) => !Number(row.isPassed)) });
  }
  const keep = new Set(best(counted).map((row) => Number(row.id)));
  for (const row of results) {
    const inGpa = keep.has(Number(row.id)) ? 1 : 0;
    if (Number(row.inGpa) !== inGpa) await exec('UPDATE student_course_results SET in_gpa = :inGpa WHERE id = :id', { inGpa, id: row.id }, t);
  }
  const passedCourses = best(counted.filter((row) => Number(row.isPassed)));
  const last = summaries[summaries.length - 1];
  await exec('UPDATE students SET cgpa = :cgpa, earned_credits = :earned, version = version + 1 WHERE id = :studentId',
    { cgpa: last?.cgpa ?? 0, earned: passedCourses.reduce((total, row) => total + Number(row.creditHours), 0), studentId }, t);
  return summaries;
}

/** EX10 — standing once all the student's courses of the term are published; then provisional re-check. */
async function afterPublish(studentIds, termId) {
  const applied = {};
  for (const studentId of studentIds) {
    const open = await one("SELECT COUNT(*) AS total FROM student_enrollments WHERE student_id = :studentId AND term_id = :termId AND status = 'registered'", { studentId, termId }, undefined, ['total']);
    if (open.total > 0) continue;
    await transaction(async (t) => {
      const summary = (await recomputeStudent(studentId, t)).find((row) => row.termId === Number(termId));
      if (summary) applied[studentId] = await applyTermStanding(studentId, termId, summary, t);
    });
  }
  const recheck = studentIds.length ? await recheckProvisional(studentIds) : null;
  return { applied, recheck };
}

// ── EX11 student results ─────────────────────────────────────────────────────

export async function assertNoHold(studentId, block) {
  const holds = await holdsBlocking([studentId], block);
  if (holds.size) throw fail(423, 'HOLD_BLOCKS', `A ${holds.get(studentId).toLowerCase()} hold blocks your ${block}. Clear it with the office that placed it.`);
}

export async function studentResults(userId, termId) {
  const studentId = await studentByUser(userId);
  await assertNoHold(studentId, 'results');
  return rows(`SELECT tr.term_id, t.code AS term_code, t.name AS term_name, tr.attempted_credits, tr.earned_credits, tr.sgpa, tr.cgpa,
      (SELECT h.standing FROM academic_standing_history h WHERE h.student_id = tr.student_id AND h.term_id = tr.term_id ORDER BY h.id DESC LIMIT 1) AS standing,
      r.id AS result_id, r.total_percent, r.letter_grade, r.grade_point, r.credit_hours, r.is_passed, r.result_status, r.remark, r.in_gpa,
      c.code AS course_code, c.title AS course_title, cs.code AS section_code
    FROM term_results tr JOIN terms t ON t.id = tr.term_id
    JOIN student_enrollments e ON e.student_id = tr.student_id AND e.term_id = tr.term_id JOIN student_course_results r ON r.student_enrollment_id = e.id
    JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE tr.student_id = :studentId ${termId ? 'AND tr.term_id = :termId' : ''} ORDER BY t.starts_on DESC, c.code`, { studentId, termId });
}

// ── EX12 grade changes ───────────────────────────────────────────────────────

export const listGradeChanges = (status, scope = null) => rows(`SELECT g.id, g.student_course_result_id, g.old_grade, g.new_grade, g.reason, g.status, g.version, g.approvals, g.created_at, g.requested_by,
    ru.full_name AS requested_by_name, s.registration_no, s.full_name, c.code AS course_code, c.title AS course_title, t.code AS term_code, sr.published_at
  FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id JOIN student_enrollments e ON e.id = r.student_enrollment_id
  JOIN students s ON s.id = e.student_id JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  JOIN terms t ON t.id = e.term_id LEFT JOIN section_results sr ON sr.class_section_id = cs.id LEFT JOIN users ru ON ru.id = g.requested_by
  WHERE (:status IS NULL OR g.status = :status) AND ${inScope(scope, 'o.department_id')} ORDER BY FIELD(g.status, 'pending', 'hod_approved', 'approved', 'rejected'), g.id DESC`, { status: status ?? null });

/** Published results for the grade-change picker. */
export const resultsLookup = (search) => rows(`SELECT r.id, r.letter_grade, r.total_percent, r.remark, cs.id AS class_section_id, s.registration_no, s.full_name, c.code AS course_code, c.title AS course_title, t.code AS term_code, sr.published_at
  FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN students s ON s.id = e.student_id JOIN class_sections cs ON cs.id = e.class_section_id
  JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN terms t ON t.id = e.term_id LEFT JOIN section_results sr ON sr.class_section_id = cs.id
  WHERE r.remark IS NULL OR r.remark <> 'W' HAVING :search IS NULL OR registration_no LIKE :pattern OR full_name LIKE :pattern OR course_code LIKE :pattern
  ORDER BY t.starts_on DESC, s.registration_no LIMIT 50`, { search: search || null, pattern: `%${search ?? ''}%` });

export async function createGradeChange(input, actor) {
  const result = await one(`SELECT r.id, r.letter_grade, r.remark, sr.status AS section_status, sr.published_at, cs.id AS section_id FROM student_course_results r
    JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections cs ON cs.id = e.class_section_id LEFT JOIN section_results sr ON sr.class_section_id = cs.id WHERE r.id = :id`, { id: input.studentCourseResultId });
  if (!result) throw notFound('Published result');
  if (result.remark === 'W') throw fail(409, 'INVALID_STATE', 'A withdrawal (W) has no grade to change.');
  if (result.letterGrade === input.newGrade) throw invalid('newGrade', 'Choose a different grade.');
  const bands = await bandsFor(result.sectionId);
  if (!bands.some((band) => band.letter === input.newGrade)) throw invalid('newGrade', `Choose a grade of the section's scheme (${bands.map((band) => band.letter).join(', ')}).`);
  const rules = await regulations();
  if (result.publishedAt) {
    const days = Math.floor((Date.now() - new Date(result.publishedAt).getTime()) / 86_400_000);
    if (days > Number(rules.gradeChangeDays)) throw fail(409, 'INVALID_STATE', `Grade changes close ${rules.gradeChangeDays} days after the result is published (this one ${days} days ago, EX12).`);
  }
  const pending = await one("SELECT id FROM grade_change_requests WHERE student_course_result_id = :id AND status IN ('pending', 'hod_approved')", { id: result.id });
  if (pending) throw fail(409, 'INVALID_STATE', 'A grade change for this result is already in progress.');
  const id = await insertRow('grade_change_requests', { studentCourseResultId: result.id, oldGrade: result.letterGrade, newGrade: input.newGrade, reason: input.reason, requestedBy: actor.userId, status: 'pending', approvals: {} });
  await audit({ userId: actor.userId, action: 'create', entityType: 'grade_change_request', entityId: id, after: input, context: actor.context });
  return { id };
}

export async function reviewGradeChange(id, decision, note, version, actor) {
  const request = await one(`SELECT g.*, r.student_enrollment_id, cs.id AS section_id, e.student_id, e.term_id FROM grade_change_requests g JOIN student_course_results r ON r.id = g.student_course_result_id
    JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections cs ON cs.id = e.class_section_id WHERE g.id = :id`, { id });
  if (!request) throw notFound('Grade change request');
  const allowed = { approve: ['pending'], controller_approve: ['hod_approved'], reject: ['pending', 'hod_approved'] };
  if (!allowed[decision]?.includes(request.status)) throw fail(409, 'INVALID_STATE', 'This grade change has already moved on. Reload and try again.');
  if (Number(request.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This grade change was updated. Reload and try again.');
  if (decision !== 'reject' && Number(request.requestedBy) === Number(actor.userId)) throw fail(403, 'SELF_APPROVAL', 'You asked for this change, so someone else must approve it (EX12).');
  await transaction(async (t) => {
    const locked = await one('SELECT status, version, approvals FROM grade_change_requests WHERE id = :id FOR UPDATE', { id }, t);
    if (locked.status !== request.status || Number(locked.version) !== Number(version)) throw fail(409, 'VERSION_CONFLICT', 'This grade change was reviewed by someone else.');
    if (decision === 'controller_approve') {
      const band = (await bandsFor(request.sectionId, t)).find((item) => item.letter === request.newGrade);
      const result = await one('SELECT credit_hours FROM student_course_results WHERE id = :id', { id: request.studentCourseResultId }, t);
      await exec("UPDATE student_course_results SET letter_grade = :letter, grade_point = :gradePoint, quality_points = :quality, is_passed = :passed, result_status = 'changed', remark = NULL WHERE id = :id",
        { letter: band.letter, gradePoint: band.gradePoint, quality: round2(Number(band.gradePoint) * Number(result.creditHours)), passed: Number(band.isPassing), id: request.studentCourseResultId }, t);
      const summary = (await recomputeStudent(request.studentId, t)).find((row) => row.termId === Number(request.termId));
      if (summary) await applyTermStanding(request.studentId, request.termId, summary, t);
    }
    const approvals = json(locked.approvals, {}) ?? {};
    approvals[decision] = { userId: actor.userId, at: new Date().toISOString(), note: note ?? null };
    await exec('UPDATE grade_change_requests SET status = :status, approvals = :approvals, version = version + 1 WHERE id = :id',
      { status: { approve: 'hod_approved', controller_approve: 'approved', reject: 'rejected' }[decision], approvals: JSON.stringify(approvals), id }, t);
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'grade_change_request', entityId: id, before: { status: request.status }, after: { decision, note }, context: actor.context });
  return one('SELECT * FROM grade_change_requests WHERE id = :id', { id });
}
