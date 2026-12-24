import { audit } from '../identity/index.js';
import { raiseStudentFine } from '../finance/index.js';
import { assertOk, evaluate, loadStudent } from './rules.service.js';
import { nextWindow, openWindow } from './windows.service.js';
import { resultsHeld } from '../students/shared.js';
import { addDays, exec, fail, insertRow, mustTerm, notFound, one, regulations, rows, studentByUser, today, transaction } from './shared.js';

/** Enrolments — docs/13 RG1, RG5–RG10, RG12, RG15–RG17. All writes go through the rule engine (rules.service.js). */

const ENROLLMENT_SELECT = `SELECT e.id, e.id AS enrollment_id, e.status AS enrollment_status, e.student_id, s.registration_no, s.full_name, s.photo_file_id IS NOT NULL AS has_photo, s.photo_file_id AS photo_version, b.code AS batch_code,
    e.term_id, t.code AS term_code, e.class_section_id, cs.code AS section_code, c.id AS course_id, c.code AS course_code, c.title AS course_title,
    c.credit_hours_theory + c.credit_hours_lab AS credits, c.credit_hours_theory + c.credit_hours_lab AS credit_hours, emp.full_name AS instructor_name, e.enrollment_type, e.status, e.registered_at, e.override_reason, e.provisional_prerequisite,
    e.status_reason, e.status_changed_at, ou.username AS override_by_username
  FROM student_enrollments e JOIN students s ON s.id = e.student_id JOIN batches b ON b.id = s.batch_id JOIN terms t ON t.id = e.term_id
  JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
  LEFT JOIN users ou ON ou.id = e.override_by LEFT JOIN employees emp ON emp.id = cs.instructor_employee_id`;

/**
 * Registers sections for one student, all or nothing (RG10). `channel` student → needs a regular or late window (RG1);
 * registrar / bulk → any time, still every rule. `override` (Registrar only, RG16) = { prerequisite, creditLoad, reason }.
 */
export async function register({ studentId, termId, sectionIds, override = null, actor, channel = 'registrar' }) {
  const result = await transaction(async (t) => {
    const student = await loadStudent(studentId, termId, t);
    let window = null;
    if (channel === 'student') {
      window = await openWindow(termId, ['regular', 'late'], student, t);
      if (!window) throw fail(423, 'WINDOW_CLOSED', 'Course registration is closed for this term.');
    }
    const evaluation = await evaluate({ studentId, termId, sectionIds, override: override ?? {}, transaction: t, lock: true });
    assertOk(evaluation);
    const added = [];
    for (const section of evaluation.sections.filter((row) => !row.alreadyRegistered)) {
      const seat = await exec('UPDATE class_sections SET enrolled_count = enrolled_count + 1 WHERE id = :id AND enrolled_count < max_seats', { id: section.sectionId }, t);
      if (!seat) throw fail(409, 'CAPACITY_EXCEEDED', `${section.courseCode}: no seats left.`);
      const waived = section.checks.some((item) => item.waived) || Boolean(override?.creditLoad && evaluation.load.overLimit);
      const values = { type: section.type, provisional: section.provisional ? 1 : 0, reason: waived ? override.reason : null, by: waived ? actor.userId : null };
      const existing = await one('SELECT id FROM student_enrollments WHERE student_id = :studentId AND class_section_id = :sectionId FOR UPDATE', { studentId, sectionId: section.sectionId }, t);
      if (existing) {
        await exec(`UPDATE student_enrollments SET term_id = :termId, status = 'registered', enrollment_type = :type, registered_at = NOW(), provisional_prerequisite = :provisional,
          override_reason = :reason, override_by = :by, status_reason = NULL, status_changed_at = NULL WHERE id = :id`, { ...values, termId, id: existing.id }, t);
      } else {
        await insertRow('student_enrollments', { studentId, classSectionId: section.sectionId, termId, enrollmentType: values.type, status: 'registered', registeredAt: new Date(),
          provisionalPrerequisite: values.provisional, overrideReason: values.reason, overrideBy: values.by }, t);
      }
      added.push({ sectionId: section.sectionId, courseCode: section.courseCode, type: section.type, provisional: section.provisional });
    }
    // RG1 — one late registration fine per student per term
    let lateFine = null;
    if (window?.windowType === 'late' && added.length) {
      const already = await one("SELECT id FROM fines WHERE student_id = :studentId AND fine_type = 'late_registration' AND source_type = 'term' AND source_id = :termId", { studentId, termId }, t);
      if (!already) {
        const rules = await regulations(t);
        lateFine = await raiseStudentFine({ studentId, type: 'late_registration', amount: rules.lateRegistrationFee, reason: `Late course registration — ${evaluation.term.code}`, sourceType: 'term', sourceId: termId }, actor, t);
        lateFine.amount = rules.lateRegistrationFee;
      }
    }
    return { registered: added, load: evaluation.load, lateFine, warning: evaluation.load.warning };
  });
  if (result.registered.length) {
    await audit({ userId: actor.userId, action: override ? 'register_override' : 'register', entityType: 'student', entityId: studentId,
      after: { termId, sections: result.registered, override: override ?? undefined, channel }, context: actor.context });
  }
  return result;
}

export const registerOwn = async (userId, termId, sectionIds, actor) => register({ studentId: await studentByUser(userId), termId, sectionIds, actor, channel: 'student' });

/** RG11a — the student removes an own course while the own regular/late window is open and classes have not started. */
export async function dropOwn(userId, enrollmentId, actor) {
  const studentId = await studentByUser(userId);
  return transaction(async (t) => {
    const enrollment = await one('SELECT id, term_id, status FROM student_enrollments WHERE id = :enrollmentId AND student_id = :studentId FOR UPDATE', { enrollmentId, studentId }, t);
    if (!enrollment) throw notFound('Registered course');
    const student = await loadStudent(studentId, enrollment.termId, t);
    const { mode, classesStart } = await changeMode(enrollment.termId, t);
    const started = classesStart && today() >= classesStart;
    if (started || mode !== 'drop' || !(await openWindow(enrollment.termId, ['regular', 'late'], student, t))) {
      throw fail(409, 'INVALID_STATE', 'Registration is closed: ask for a change through Course registration (add/drop or withdrawal).');
    }
    return closeEnrollment(enrollment.id, 'drop', 'Removed by the student during registration (RG11a)', actor, t);
  });
}

/** Check (preview) — same rules, nothing saved (RG10). */
export async function check({ studentId, termId, sectionIds, override }) {
  const result = await evaluate({ studentId, termId, sectionIds, override: override ?? {} });
  const student = await loadStudent(studentId, termId);
  const window = await openWindow(termId, ['regular', 'late', 'add_drop'], student);
  return { ...result, window };
}

/** RG15 — bulk register a batch section: each student fully registered or skipped with reasons. */
export async function bulk({ termId, batchSectionId, sectionIds, dryRun, actor }) {
  const students = await rows("SELECT id, registration_no, full_name FROM students WHERE batch_section_id = :batchSectionId AND status = 'active' ORDER BY registration_no", { batchSectionId });
  const results = [];
  for (const student of students) {
    try {
      if (dryRun) {
        const evaluation = await evaluate({ studentId: student.id, termId, sectionIds });
        const fresh = evaluation.sections.filter((row) => !row.alreadyRegistered).length;
        results.push({ studentId: student.id, registrationNo: student.registrationNo, fullName: student.fullName, outcome: evaluation.ok ? (fresh ? 'ready' : 'already') : 'skipped', reasons: evaluation.failures.map((item) => (item.courseCode ? `${item.courseCode}: ${item.message}` : item.message)), credits: evaluation.load.total });
      } else {
        const done = await register({ studentId: student.id, termId, sectionIds, actor, channel: 'bulk' });
        results.push({ studentId: student.id, registrationNo: student.registrationNo, fullName: student.fullName, outcome: done.registered.length ? 'registered' : 'already', reasons: [], credits: done.load.total });
      }
    } catch (error) {
      results.push({ studentId: student.id, registrationNo: student.registrationNo, fullName: student.fullName, outcome: 'skipped', reasons: (error.errors?.length ? error.errors.map((item) => item.message) : [error.message]) });
    }
  }
  const count = (outcome) => results.filter((row) => row.outcome === outcome).length;
  return { total: students.length, ready: count('ready'), registered: count('registered'), already: count('already'), skipped: count('skipped'), results };
}

/** RG11 / RG12 — whether a registered course is dropped (no record) or withdrawn (W) today, and until when. */
export async function changeMode(termId, transaction) {
  const term = await mustTerm(termId, transaction);
  const rules = await regulations(transaction);
  const start = term.classesStartOn ? String(term.classesStartOn).slice(0, 10) : null;
  const withdrawUntil = start ? addDays(start, rules.withdrawWeeks * 7) : null;
  const addDrop = await one(`SELECT closes_at FROM registration_windows WHERE term_id = :termId AND window_type = 'add_drop' AND status <> 'closed' AND opens_at <= NOW() AND closes_at >= NOW() LIMIT 1`, { termId }, transaction);
  const now = today();
  const mode = !start || now < start || addDrop ? 'drop' : now <= withdrawUntil ? 'withdraw' : 'closed';
  return { mode, classesStart: start, withdrawUntil, addDropOpen: Boolean(addDrop) };
}

/** Drop (before classes / add-drop period) or withdraw (W, until week `withdrawWeeks`). Frees the seat. */
export async function closeEnrollment(id, action, reason, actor, transactionArg) {
  const work = async (t) => {
    const enrollment = await one('SELECT id, student_id, class_section_id, term_id, status FROM student_enrollments WHERE id = :id FOR UPDATE', { id }, t);
    if (!enrollment) throw notFound('Enrollment');
    if (enrollment.status !== 'registered') throw fail(409, 'INVALID_STATE', 'Only a registered course can be dropped or withdrawn.');
    const { mode, withdrawUntil } = await changeMode(enrollment.termId, t);
    if (action === 'withdraw' && mode === 'closed') throw fail(423, 'WITHDRAW_CLOSED', `The withdrawal deadline (${withdrawUntil}) has passed.`);
    if (action === 'withdraw' && mode === 'drop') throw fail(409, 'INVALID_STATE', 'Classes have not started or add/drop is open: drop the course instead.');
    if (action === 'drop' && mode !== 'drop') throw fail(409, 'INVALID_STATE', mode === 'withdraw' ? 'Add/drop is over: the course can only be withdrawn (W).' : `The withdrawal deadline (${withdrawUntil}) has passed.`);
    const status = action === 'withdraw' ? 'withdrawn' : 'dropped';
    await exec('UPDATE student_enrollments SET status = :status, status_reason = :reason, status_changed_at = NOW() WHERE id = :id', { status, reason, id }, t);
    await exec('UPDATE class_sections SET enrolled_count = GREATEST(0, enrolled_count - 1) WHERE id = :sectionId', { sectionId: enrollment.classSectionId }, t);
    return { enrollment, status };
  };
  const { enrollment, status } = transactionArg ? await work(transactionArg) : await transaction(work);
  await audit({ userId: actor.userId, action, entityType: 'student_enrollment', entityId: id, before: { status: enrollment.status }, after: { status, reason }, context: actor.context });
  return { id, status };
}

export async function listEnrollments({ termId, batchId, status, type, search, flag, page = 1, pageSize = 25 }) {
  const where = ['1 = 1'];
  if (termId) where.push('e.term_id = :termId');
  if (batchId) where.push('s.batch_id = :batchId');
  if (status) where.push('e.status = :status');
  if (type) where.push('e.enrollment_type = :type');
  if (flag === 'override') where.push('e.override_reason IS NOT NULL');
  if (flag === 'provisional') where.push("e.provisional_prerequisite = 1 AND e.status = 'registered'");
  if (search) where.push('(s.registration_no LIKE :like OR s.full_name LIKE :like OR c.code LIKE :like OR c.title LIKE :like)');
  const params = { termId, batchId, status, type, like: `%${search ?? ''}%`, limit: pageSize, offset: (page - 1) * pageSize };
  const list = await rows(`${ENROLLMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.registration_no, c.code LIMIT :limit OFFSET :offset`, params);
  const [{ total }] = await rows(`SELECT COUNT(*) AS total FROM student_enrollments e JOIN students s ON s.id = e.student_id JOIN class_sections cs ON cs.id = e.class_section_id
    JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id WHERE ${where.join(' AND ')}`, params, undefined, ['total']);
  return { rows: list, count: Number(total) };
}

/** A-242 counters for a term. */
export async function summary(termId) {
  const rules = await regulations();
  const perStudent = await rows(`SELECT e.student_id, SUM(c.credit_hours_theory + c.credit_hours_lab) AS credits FROM student_enrollments e
      JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
    WHERE e.term_id = :termId AND e.status = 'registered' GROUP BY e.student_id`, { termId });
  const [flags] = await rows(`SELECT SUM(override_reason IS NOT NULL) AS overrides, SUM(provisional_prerequisite = 1) AS provisional, SUM(enrollment_type IN ('repeat','improvement')) AS repeats
    FROM student_enrollments WHERE term_id = :termId AND status = 'registered'`, { termId }, undefined, ['overrides', 'provisional', 'repeats']);
  const [activated] = await rows("SELECT COUNT(*) AS activated FROM student_terms WHERE term_id = :termId AND status = 'activated'", { termId }, undefined, ['activated']);
  const registeredIds = new Set(perStudent.map((row) => String(row.studentId)));
  const [notRegistered] = await rows("SELECT COUNT(*) AS n FROM student_terms st WHERE st.term_id = :termId AND st.status = 'activated'", { termId }, undefined, ['n']);
  return {
    activated: Number(activated.activated), registeredStudents: perStudent.length, notYetRegistered: Math.max(0, Number(notRegistered.n) - registeredIds.size),
    underLoad: perStudent.filter((row) => Number(row.credits) < rules.minCreditsWarning).length,
    overrides: Number(flags.overrides ?? 0), provisional: Number(flags.provisional ?? 0), repeats: Number(flags.repeats ?? 0), ...(await changeMode(termId)),
  };
}

/** Sections of a term for the Registrar's pickers, optionally for one batch section. */
export async function termSections({ termId, batchSectionId }) {
  const batch = batchSectionId ? await one('SELECT batch_id FROM batch_sections WHERE id = :batchSectionId', { batchSectionId }) : null;
  return rows(`SELECT cs.id AS section_id, cs.code AS section_code, cs.max_seats, cs.enrolled_count, c.code AS course_code, c.title AS course_title,
      c.credit_hours_theory + c.credit_hours_lab AS credits, b.code AS batch_code, o.offered_for_batch_id, emp.full_name AS instructor_name,
      (SELECT GROUP_CONCAT(CONCAT(ts.day_of_week, ':', TIME_FORMAT(ts.start_time, '%H:%i'), '-', TIME_FORMAT(ts.end_time, '%H:%i')) ORDER BY ts.day_of_week, ts.start_time SEPARATOR ',') FROM timetable_slots ts WHERE ts.class_section_id = cs.id) AS schedule
    FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id LEFT JOIN batches b ON b.id = o.offered_for_batch_id
    LEFT JOIN employees emp ON emp.id = cs.instructor_employee_id
    WHERE o.term_id = :termId AND o.status = 'open' AND cs.status = 'active' ${batch ? 'AND (o.offered_for_batch_id = :batchId OR o.offered_for_batch_id IS NULL) AND (cs.batch_section_id IS NULL OR cs.batch_section_id = :batchSectionId)' : ''}
    ORDER BY b.code, c.code, cs.code`, { termId, batchId: batch?.batchId, batchSectionId });
}

/** S-04 — what this student may take: own batch sections first, then repeat / improvement / backlog courses offered elsewhere. */
export async function myOffer(userId, termId) {
  const studentId = await studentByUser(userId);
  const student = await loadStudent(studentId, termId);
  const curriculum = await rows(`SELECT DISTINCT cs.id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id
      WHERE o.term_id = :termId AND o.status = 'open' AND cs.status = 'active' AND (
        (o.offered_for_batch_id = :batchId AND (cs.batch_section_id IS NULL OR cs.batch_section_id = :batchSectionId)) OR o.offered_for_batch_id IS NULL
        OR o.course_id IN (SELECT course_id FROM curriculum_courses WHERE curriculum_id = :curriculumId))`, { termId, batchId: student.batchId, batchSectionId: student.batchSectionId, curriculumId: student.curriculumId });
  const evaluation = await evaluate({ studentId, termId, sectionIds: curriculum.map((row) => row.id), independent: true });
  const semesterOf = new Map((await rows('SELECT course_id, semester_number FROM curriculum_courses WHERE curriculum_id = :id', { id: student.curriculumId })).map((row) => [row.courseId, Number(row.semesterNumber)]));
  const offered = evaluation.sections.filter((row) => !row.alreadyRegistered && !row.checks.some((item) => item.code === 'ALREADY_PASSED' && !item.ok)
    && !row.checks.some((item) => item.code === 'NOT_OFFERED' && !item.ok));
  const window = await openWindow(termId, ['regular', 'late'], student);
  const held = resultsHeld(await rows('SELECT blocks, released_at FROM student_holds WHERE student_id = :studentId AND released_at IS NULL', { studentId }));
  return {
    term: evaluation.term, student: held ? { ...evaluation.student, cgpa: null, standing: null } : evaluation.student, eligibility: evaluation.eligibility, load: evaluation.load, window, nextWindow: window ? null : await nextWindow(termId, ['regular', 'late'], student), change: await changeMode(termId),
    registrationOpen: Boolean(window) && evaluation.eligibility.every((item) => item.ok),
    offered: offered.map((row) => ({ ...row, forMyBatch: Number(row.offeredForBatchId) === Number(student.batchId) }))
      // Other batches' sections only when they are a repeat, an improvement or a backlog course from an earlier semester (S-04).
      .filter((row) => row.forMyBatch || row.type !== 'regular' || (semesterOf.get(row.courseId) ?? 99) < (student.semesterNo ?? 0)),
    registered: await rows(`${ENROLLMENT_SELECT} WHERE e.student_id = :studentId AND e.term_id = :termId ORDER BY e.status, c.code`, { studentId, termId }),
  };
}

export async function myCheck(userId, termId, sectionIds) {
  return evaluate({ studentId: await studentByUser(userId), termId, sectionIds });
}

export async function myEnrollments(userId, termId) {
  const studentId = await studentByUser(userId);
  return rows(`${ENROLLMENT_SELECT} WHERE e.student_id = :studentId ${termId ? 'AND e.term_id = :termId' : ''} ORDER BY t.starts_on DESC, c.code`, { studentId, termId });
}

export async function myTerms(userId) {
  const studentId = await studentByUser(userId);
  return rows(`SELECT DISTINCT t.id, t.code, t.name, t.term_type, t.starts_on, t.ends_on, COALESCE(t.classes_start_on, t.starts_on) AS classes_start_on, COALESCE(t.classes_end_on, t.ends_on) AS classes_end_on, t.status, st.status AS activation, st.semester_no
    FROM terms t LEFT JOIN student_terms st ON st.term_id = t.id AND st.student_id = :studentId
    WHERE t.status IN ('planned', 'registration', 'in_progress', 'exams') OR st.id IS NOT NULL OR EXISTS (SELECT 1 FROM student_enrollments e WHERE e.student_id = :studentId AND e.term_id = t.id)
    ORDER BY t.starts_on DESC`, { studentId });
}

/**
 * For Exams (docs/13 RG4): after a term's results publish, provisional enrolments in later terms are re-checked.
 * A prerequisite that is now passed clears the flag; a failed one is noted on the enrolment for the Registrar.
 */
export async function recheckProvisional(studentIds = null) {
  const list = await rows(`SELECT e.id, e.student_id, e.term_id, e.class_section_id FROM student_enrollments e
    WHERE e.provisional_prerequisite = 1 AND e.status = 'registered' ${studentIds ? 'AND e.student_id IN (:studentIds)' : ''}`, { studentIds });
  let cleared = 0; let failed = 0;
  for (const row of list) {
    const result = await evaluate({ studentId: row.studentId, termId: row.termId, sectionIds: [row.classSectionId] });
    const prerequisite = result.sections[0]?.checks.find((item) => item.rule === 'RG4');
    if (!prerequisite || (prerequisite.ok && !prerequisite.provisional)) { await exec('UPDATE student_enrollments SET provisional_prerequisite = 0 WHERE id = :id', { id: row.id }); cleared += 1; }
    else if (!prerequisite.ok) { await exec('UPDATE student_enrollments SET status_reason = :reason WHERE id = :id', { id: row.id, reason: `Prerequisite failed: ${prerequisite.message}` }); failed += 1; }
  }
  return { checked: list.length, cleared, failed };
}

/** Students (docs/13 ST7, ST8, RG17): close a student's registered courses in a term inside the caller's transaction. */
export async function closeTermEnrollments(studentId, termId, status, t) {
  const open = await rows("SELECT id, class_section_id FROM student_enrollments WHERE student_id = :studentId AND term_id = :termId AND status = 'registered' FOR UPDATE", { studentId, termId }, t);
  for (const row of open) {
    await exec('UPDATE student_enrollments SET status = :status, status_changed_at = NOW(), status_reason = :reason WHERE id = :id', { status, id: row.id, reason: status === 'withdrawn' ? 'Student withdrew from the university' : 'Semester frozen' }, t);
    await exec('UPDATE class_sections SET enrolled_count = GREATEST(0, enrolled_count - 1) WHERE id = :sectionId', { sectionId: row.classSectionId }, t);
  }
  return open.length;
}
