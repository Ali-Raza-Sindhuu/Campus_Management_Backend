import { CODE_STATUS, fail, mustTerm, one, parseBlocks, regulations, rows } from './shared.js';

/**
 * The single registration rule engine — docs/13 RG2–RG9, RG16. Used by the student portal, Check (preview), the Registrar,
 * bulk registration and add/drop approval, so every path gives the same answer.
 *
 * evaluate() never writes. It returns student-level checks, per-section checks and the credit load. `independent` checks each
 * section on its own (offer list: no clash or load between candidates). `excludeSectionIds` treats those registered sections as
 * already dropped (swap). `override` = { prerequisite, creditLoad } waives RG4 / RG7 only (RG16).
 */

const SECTION_SQL = `SELECT cs.id AS section_id, cs.code AS section_code, cs.max_seats, cs.enrolled_count, cs.status AS section_status, cs.batch_section_id,
    o.id AS offering_id, o.term_id, o.status AS offering_status, o.offered_for_batch_id, c.id AS course_id, c.code AS course_code, c.title AS course_title,
    c.credit_hours_theory + c.credit_hours_lab AS credits, e.full_name AS instructor_name,
    (SELECT GROUP_CONCAT(CONCAT(ts.day_of_week, ':', TIME_FORMAT(ts.start_time, '%H:%i'), '-', TIME_FORMAT(ts.end_time, '%H:%i')) ORDER BY ts.day_of_week, ts.start_time SEPARATOR ',')
       FROM timetable_slots ts WHERE ts.class_section_id = cs.id) AS schedule
  FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  LEFT JOIN employees e ON e.id = cs.instructor_employee_id`;

const parseSchedule = (schedule) => (schedule ? String(schedule).split(',').map((part) => {
  const [day, range] = part.split(':').length > 2 ? [part.slice(0, part.indexOf(':')), part.slice(part.indexOf(':') + 1)] : part.split(':');
  const [start, end] = range.split('-');
  return { day: Number(day), start, end };
}) : []);
const overlaps = (a, b) => a.some((x) => b.some((y) => x.day === y.day && x.start < y.end && y.start < x.end));
const check = (rule, code, ok, message, extra = {}) => ({ rule, code, ok, message, ...extra });

export async function loadStudent(studentId, termId, transaction) {
  const student = await one(`SELECT s.id, s.user_id, s.registration_no, s.full_name, s.status, s.academic_standing, s.cgpa, s.program_id, s.batch_id, s.batch_section_id,
      b.curriculum_id, b.code AS batch_code, st.status AS term_status, st.semester_no
    FROM students s JOIN batches b ON b.id = s.batch_id LEFT JOIN student_terms st ON st.student_id = s.id AND st.term_id = :termId WHERE s.id = :studentId`, { studentId, termId }, transaction);
  if (!student) throw fail(404, 'NOT_FOUND', 'Student not found.');
  return student;
}

/** RG2 — who may register. */
async function studentChecks(student, transaction) {
  const holds = (await rows('SELECT hold_type, reason, blocks FROM student_holds WHERE student_id = :id AND released_at IS NULL', { id: student.id }, transaction))
    .filter((hold) => parseBlocks(hold.blocks).includes('registration'));
  return [
    check('RG2', 'NOT_ACTIVE', student.status === 'active', student.status === 'active' ? 'Student is active' : `Student status is ${student.status.replace('_', ' ')}`),
    check('RG2', 'NOT_ACTIVATED', student.termStatus === 'activated', student.termStatus === 'activated' ? `Term activated (semester ${student.semesterNo})` : 'The term is not activated for this student (Students → Term activation)'),
    check('RG2', 'HOLD_BLOCKS', !holds.length, holds.length ? `Hold: ${holds.map((hold) => `${hold.holdType} — ${hold.reason}`).join('; ')}` : 'No registration hold', { holds }),
    check('RG2', 'STANDING_BLOCK', student.academicStanding !== 'dismissal_recommended', student.academicStanding === 'dismissal_recommended' ? 'Dismissal recommended: the Registrar must decide before registration' : 'Academic standing allows registration'),
  ];
}

/** Best attempt per course and attempt counts (published results), plus courses still in progress in earlier terms. */
async function history(studentId, term, transaction) {
  const results = await rows(`SELECT o.course_id, r.letter_grade, r.grade_point, r.is_passed FROM student_enrollments e
      JOIN student_course_results r ON r.student_enrollment_id = e.id AND r.result_status = 'published'
      JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id
    WHERE e.student_id = :studentId AND e.status = 'completed'`, { studentId }, transaction);
  const best = new Map();
  const attempts = new Map();
  for (const row of results) {
    attempts.set(row.courseId, (attempts.get(row.courseId) ?? 0) + 1);
    const prior = best.get(row.courseId);
    if (!prior || Number(row.gradePoint) > prior.gradePoint) best.set(row.courseId, { letter: row.letterGrade, gradePoint: Number(row.gradePoint), passed: Boolean(Number(row.isPassed)) });
  }
  const inProgress = new Set((await rows(`SELECT o.course_id FROM student_enrollments e JOIN terms t ON t.id = e.term_id
      JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id
    WHERE e.student_id = :studentId AND e.status = 'registered' AND t.starts_on < :startsOn`, { studentId, startsOn: term.startsOn }, transaction)).map((row) => row.courseId));
  return { best, attempts, inProgress };
}

async function gradeScale(transaction) {
  const bands = await rows('SELECT letter, grade_point, is_passing FROM grading_scheme_bands WHERE grading_scheme_id = (SELECT MIN(id) FROM grading_schemes) ORDER BY grade_point DESC', {}, transaction);
  return new Map(bands.map((band) => [band.letter, Number(band.gradePoint)]));
}

/** RG7 — allowed maximum for this student and term. */
function creditLimit(student, schemeLoad, rules) {
  const load = rules.creditLoad;
  const normal = Math.max(load.normalMax, schemeLoad);
  if (student.academicStanding === 'probation') return { max: rules.probationMaxCredits, basis: 'probation' };
  if (Number(student.cgpa) >= load.overloadMinCgpa) return { max: Math.max(load.overloadMax, normal), basis: 'overload', normal };
  return { max: normal, basis: 'normal' };
}

export async function evaluate({ studentId, termId, sectionIds = [], override = {}, independent = false, excludeSectionIds = [], transaction, lock = false }) {
  const rules = await regulations(transaction);
  const term = await mustTerm(termId, transaction);
  const student = await loadStudent(studentId, termId, transaction);
  const eligibility = await studentChecks(student, transaction);
  const { best, attempts, inProgress } = await history(studentId, term, transaction);
  const scale = await gradeScale(transaction);
  const curriculum = new Set((await rows('SELECT course_id FROM curriculum_courses WHERE curriculum_id = :id', { id: student.curriculumId }, transaction)).map((row) => row.courseId));
  const schemeLoad = student.semesterNo
    ? Number((await one('SELECT COALESCE(SUM(c.credit_hours_theory + c.credit_hours_lab), 0) AS credits FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id WHERE cc.curriculum_id = :id AND cc.semester_number = :semester AND cc.elective_group_id IS NULL',
      { id: student.curriculumId, semester: student.semesterNo }, transaction))?.credits ?? 0)
    : 0;

  const registered = (await rows(`${SECTION_SQL} JOIN student_enrollments se ON se.class_section_id = cs.id
      WHERE se.student_id = :studentId AND se.term_id = :termId AND se.status = 'registered'`, { studentId, termId }, transaction))
    .filter((row) => !excludeSectionIds.map(Number).includes(Number(row.sectionId)));
  const registeredSlots = registered.flatMap((row) => parseSchedule(row.schedule));
  const registeredCredits = registered.reduce((sum, row) => sum + Number(row.credits), 0);

  const sections = [];
  const pickedSlots = [];
  for (const sectionId of [...new Set(sectionIds.map(Number))]) {
    const section = await one(`${SECTION_SQL} WHERE cs.id = :sectionId${lock ? ' FOR UPDATE' : ''}`, { sectionId }, transaction);
    if (!section) { sections.push({ sectionId, ok: false, checks: [check('RG3', 'NOT_OFFERED', false, 'Section not found')] }); continue; }
    const slots = parseSchedule(section.schedule);
    const checks = [];
    const sameSection = registered.find((row) => Number(row.sectionId) === sectionId);
    const sameCourse = registered.find((row) => Number(row.courseId) === Number(section.courseId) && Number(row.sectionId) !== sectionId);

    // RG3 — offered to this student
    const forMyBatch = (!section.offeredForBatchId || Number(section.offeredForBatchId) === Number(student.batchId))
      && (!section.batchSectionId || Number(section.batchSectionId) === Number(student.batchSectionId) || !section.offeredForBatchId);
    const inCurriculum = curriculum.has(section.courseId);
    const open = Number(section.termId) === Number(termId) && section.offeringStatus === 'open' && section.sectionStatus === 'active';
    checks.push(check('RG3', 'NOT_OFFERED', open && (forMyBatch || inCurriculum),
      !open ? 'Section is not open in this term' : forMyBatch ? 'Offered for your batch' : inCurriculum ? 'In your curriculum (offered to another batch)' : 'Not offered for your batch or curriculum'));

    // RG5 / RG6 — once per course, repeat limits, enrolment type
    const prior = best.get(section.courseId);
    const tries = attempts.get(section.courseId) ?? 0;
    let type = 'regular';
    if (prior && !prior.passed) type = 'repeat';
    else if (prior && rules.repeatGrades.includes(prior.letter)) type = 'improvement';
    const passedFinal = prior?.passed && !rules.repeatGrades.includes(prior.letter);
    checks.push(check('RG5', sameCourse ? 'ALREADY_REGISTERED' : 'ALREADY_PASSED', !sameCourse && !passedFinal,
      sameCourse ? `Already registered in section ${sameCourse.sectionCode}` : passedFinal ? `Already passed with ${prior.letter}` : prior ? `Previous best ${prior.letter} — ${type}` : 'Not attempted before'));
    if (prior) checks.push(check('RG5', 'REPEAT_LIMIT', tries <= rules.maxRepeatsPerCourse, `${tries} attempt${tries === 1 ? '' : 's'} so far (at most ${rules.maxRepeatsPerCourse} repeats)`));

    // RG4 — prerequisites: every rule group needs one alternative
    const prerequisites = await rows(`SELECT cp.rule_group, cp.min_grade, p.id AS prerequisite_id, p.code FROM course_prerequisites cp JOIN courses p ON p.id = cp.prerequisite_course_id
      WHERE cp.course_id = :courseId ORDER BY cp.rule_group, p.code`, { courseId: section.courseId }, transaction);
    let provisional = false;
    if (prerequisites.length) {
      const groups = new Map();
      for (const row of prerequisites) groups.set(row.ruleGroup, [...(groups.get(row.ruleGroup) ?? []), row]);
      const missing = [];
      for (const alternatives of groups.values()) {
        const passed = alternatives.find((alt) => { const got = best.get(alt.prerequisiteId); return got?.passed && (!alt.minGrade || got.gradePoint >= (scale.get(alt.minGrade) ?? 0)); });
        if (passed) continue;
        const running = alternatives.find((alt) => inProgress.has(alt.prerequisiteId));
        if (running) { provisional = true; continue; }
        missing.push(alternatives.map((alt) => `${alt.code}${alt.minGrade ? ` (${alt.minGrade} or better)` : ''}`).join(' or '));
      }
      const waived = Boolean(override.prerequisite) && missing.length > 0;
      checks.push(check('RG4', 'PREREQUISITE_MISSING', !missing.length || waived,
        missing.length ? `${waived ? 'Waived by Registrar — missing' : 'Missing'}: ${missing.join('; ')}` : provisional ? 'Prerequisite in progress — accepted provisionally' : 'Prerequisites met',
        { provisional, waived }));
    }

    // RG8 — clashes
    if (!sameSection) {
      const clashRegistered = registered.find((row) => overlaps(parseSchedule(row.schedule), slots));
      const clashPicked = !independent && pickedSlots.find((item) => overlaps(item.slots, slots));
      checks.push(check('RG8', 'SCHEDULE_CONFLICT', !clashRegistered && !clashPicked,
        clashRegistered ? `Clashes with ${clashRegistered.courseCode} (registered)` : clashPicked ? `Clashes with ${clashPicked.courseCode} in this selection` : slots.length ? 'No timetable clash' : 'No timetable yet'));
      // RG9 — seats
      const left = Number(section.maxSeats) - Number(section.enrolledCount);
      checks.push(check('RG9', 'CAPACITY_EXCEEDED', left > 0, left > 0 ? `${left} seat${left === 1 ? '' : 's'} left` : 'No seats left'));
    }
    const ok = checks.every((item) => item.ok);
    if (ok && !sameSection) pickedSlots.push({ courseCode: section.courseCode, slots });
    sections.push({ ...section, seatsLeft: Number(section.maxSeats) - Number(section.enrolledCount), slots, type, provisional, alreadyRegistered: Boolean(sameSection), ok, checks });
  }

  // RG7 — credit load
  const newCredits = sections.filter((row) => !independent && !row.alreadyRegistered).reduce((sum, row) => sum + Number(row.credits ?? 0), 0);
  const total = registeredCredits + newCredits;
  const limit = creditLimit(student, schemeLoad, rules);
  const overLimit = total > limit.max;
  const load = {
    registered: registeredCredits, selected: newCredits, total, overLimit, min: rules.minCreditsWarning, max: limit.max, basis: limit.basis, schemeLoad,
    warning: total > 0 && total < rules.minCreditsWarning ? `Below the usual minimum of ${rules.minCreditsWarning} credits` : null,
    check: check('RG7', 'CREDIT_LIMIT', !overLimit || Boolean(override.creditLoad),
      overLimit ? `${total} credits is above your limit of ${limit.max} (${limit.basis})${override.creditLoad ? ' — waived by Registrar' : ''}` : `${total} of ${limit.max} credits (${limit.basis})`),
  };

  const failures = [...eligibility.filter((item) => !item.ok), ...sections.flatMap((row) => row.checks.filter((item) => !item.ok).map((item) => ({ ...item, sectionId: row.sectionId, courseCode: row.courseCode }))), ...(independent || load.check.ok ? [] : [load.check])];
  return {
    term: { id: term.id, code: term.code, name: term.name },
    student: { id: student.id, registrationNo: student.registrationNo, fullName: student.fullName, batchCode: student.batchCode, semesterNo: student.semesterNo, standing: student.academicStanding, cgpa: student.cgpa, userId: student.userId },
    eligibility, sections, registered, load, ok: failures.length === 0, failures,
  };
}

/** Throws the first failure as an API error, carrying every failure in `errors` (RG10). */
export function assertOk(result) {
  if (result.ok) return;
  const [first] = result.failures;
  throw fail(CODE_STATUS[first.code] ?? 422, first.code, first.courseCode ? `${first.courseCode}: ${first.message}` : first.message,
    result.failures.map((item) => ({ path: item.sectionId ? `sections.${item.sectionId}` : item.rule, code: item.code, message: item.courseCode ? `${item.courseCode}: ${item.message}` : item.message })));
}
