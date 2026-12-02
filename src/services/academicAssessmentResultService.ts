import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { withTransaction } from '../lib/concurrency.js';
import { assertTeacherOwnsSection } from './courseRegistration/registrationService.js';

// SQL rows are intentionally loosely typed because this service spans legacy and new academic tables.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const error = (message: string, status = 400): Error & { status: number } => Object.assign(new Error(message), { status });
const rows = async <T extends Row>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });

export async function createAssessmentComponent(sectionId: number, input: { type: string; title: string; weightPercent: number; maxMarks: number }, actorId: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const scheme = (await rows<Row>('SELECT id, status FROM assessment_schemes WHERE section_id = :sectionId FOR UPDATE', { sectionId }, transaction))[0];
    const schemeId = scheme?.id ?? (await sequelize.query('INSERT INTO assessment_schemes (section_id, status, version, created_by, created_at, updated_at) VALUES (:sectionId, \'DRAFT\', 0, :actorId, NOW(), NOW())', { replacements: { sectionId, actorId }, type: QueryTypes.INSERT, transaction }))[0];
    if (scheme?.status === 'LOCKED') throw error('The assessment scheme is locked', 409);
    if (Number(input.weightPercent) <= 0 || Number(input.maxMarks) <= 0) throw error('Weight and maximum marks must be positive');
    const result = await sequelize.query('INSERT INTO assessment_scheme_components (scheme_id, component_type, title, weight_percent, max_marks, drop_lowest, version, created_at, updated_at) VALUES (:schemeId, :type, :title, :weightPercent, :maxMarks, 0, 0, NOW(), NOW())', { replacements: { schemeId, ...input }, type: QueryTypes.INSERT, transaction });
    return { id: result[0], schemeId, ...input, createdBy: actorId };
  });
}

export async function updateAssessmentComponent(componentId: number, input: Partial<{ type: string; title: string; weightPercent: number; maxMarks: number }>): Promise<Row> {
  return withTransaction(async (transaction) => {
    const component = (await rows<Row>('SELECT c.*, s.status FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id = c.scheme_id WHERE c.id = :componentId FOR UPDATE', { componentId }, transaction))[0];
    if (!component) throw error('Assessment component not found', 404); if (component.status === 'LOCKED') throw error('The assessment scheme is locked', 409);
    await sequelize.query('UPDATE assessment_scheme_components SET component_type = COALESCE(:type, component_type), title = COALESCE(:title, title), weight_percent = COALESCE(:weightPercent, weight_percent), max_marks = COALESCE(:maxMarks, max_marks), updated_at = NOW() WHERE id = :componentId', { replacements: { componentId, ...input }, type: QueryTypes.UPDATE, transaction });
    return (await rows<Row>('SELECT * FROM assessment_scheme_components WHERE id = :componentId', { componentId }, transaction))[0];
  });
}

export async function listAssessmentComponents(sectionId: number): Promise<Row[]> { return rows<Row>('SELECT c.* FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id = c.scheme_id WHERE s.section_id = :sectionId ORDER BY c.id', { sectionId }); }
export async function deleteAssessmentComponent(componentId: number): Promise<void> { await sequelize.query('DELETE c FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id = c.scheme_id WHERE c.id = :componentId AND s.status <> \'LOCKED\'', { replacements: { componentId }, type: QueryTypes.DELETE }); }

export async function enterMarks(componentId: number, registrationId: number, marks: number | null, actorId: number, isAdmin: boolean): Promise<Row> {
  return withTransaction(async (transaction) => {
    const context = (await rows<Row>(`SELECT c.id component_id, c.max_marks, s.section_id, sem.status term_status, r.student_user_id
      FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id = c.scheme_id
      JOIN student_course_registrations r ON r.section_id = s.section_id
      JOIN semesters sem ON sem.id = r.semester_id WHERE c.id = :componentId AND r.id = :registrationId FOR UPDATE`, { componentId, registrationId }, transaction))[0];
    if (!context) throw error('Assessment component or registration not found', 404); if (context.term_status !== 'GRADING') throw error('Marks can only be entered while the term is in GRADING status', 409);
    if (!isAdmin) await assertTeacherOwnsSection(actorId, Number(context.section_id));
    if (marks != null && (Number(marks) < 0 || Number(marks) > Number(context.max_marks))) throw error('Marks are outside the component range');
    await sequelize.query(`INSERT INTO student_assessment_marks (component_id, student_user_id, registration_id, marks_obtained, status, version, entered_by, entered_at, created_at, updated_at)
      VALUES (:componentId, :studentUserId, :registrationId, :marks, 'ENTERED', 0, :actorId, NOW(), NOW(), NOW())
      ON DUPLICATE KEY UPDATE marks_obtained = VALUES(marks_obtained), entered_by = VALUES(entered_by), entered_at = NOW(), updated_at = NOW(), version = version + 1`, { replacements: { componentId, registrationId, studentUserId: context.student_user_id, marks, actorId }, type: QueryTypes.INSERT, transaction });
    return (await rows<Row>('SELECT * FROM student_assessment_marks WHERE component_id = :componentId AND registration_id = :registrationId', { componentId, registrationId }, transaction))[0];
  });
}

async function scaleFor(total: number, transaction: Transaction): Promise<Row> {
  const scale = (await rows<Row>(`SELECT gs.grade, gs.grade_points, gs.is_passing FROM grade_scales gs JOIN grading_system_versions gv ON gv.id = gs.grading_system_version_id
    WHERE gv.status = 'PUBLISHED' AND gs.minimum_percentage <= :total AND gs.maximum_percentage >= :total ORDER BY gv.is_default DESC, gv.effective_from DESC, gs.display_order LIMIT 1`, { total }, transaction))[0];
  if (!scale) throw error('No published grade scale covers the computed percentage', 409); return scale;
}

export async function computeResults(sectionId: number, actorId: number): Promise<Row[]> {
  return withTransaction(async (transaction) => {
    const components = await rows<Row>('SELECT c.id, c.weight_percent, c.max_marks FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id = c.scheme_id WHERE s.section_id = :sectionId', { sectionId }, transaction);
    if (!components.length || Math.abs(components.reduce((sum, c) => sum + Number(c.weight_percent), 0) - 100) > 0.001) throw error('Assessment component weights must total exactly 100', 409);
    const registrations = await rows<Row>("SELECT id, student_user_id, semester_id, credits FROM student_course_registrations WHERE section_id = :sectionId AND status IN ('REGISTERED','COMPLETED','FAILED') FOR UPDATE", { sectionId }, transaction);
    const output: Row[] = [];
    for (const registration of registrations) {
      const marks = await rows<Row>('SELECT component_id, marks_obtained FROM student_assessment_marks WHERE registration_id = :registrationId', { registrationId: registration.id }, transaction);
      if (marks.length !== components.length) continue;
      const total = Number((components.reduce((sum, c) => sum + (Number(marks.find((m) => Number(m.component_id) === Number(c.id))?.marks_obtained ?? 0) / Number(c.max_marks)) * Number(c.weight_percent), 0)).toFixed(2));
      const scale = await scaleFor(total, transaction);
      await sequelize.query(`INSERT INTO academic_result_records (registration_id, semester_id, student_user_id, total_marks, letter_grade, grade_points, is_passing, status, version, created_at, updated_at)
        VALUES (:registrationId, :semesterId, :studentUserId, :total, :grade, :gradePoints, :passing, 'DRAFT', 0, NOW(), NOW()) ON DUPLICATE KEY UPDATE total_marks = VALUES(total_marks), letter_grade = VALUES(letter_grade), grade_points = VALUES(grade_points), is_passing = VALUES(is_passing), updated_at = NOW()`, { replacements: { registrationId: registration.id, semesterId: registration.semester_id, studentUserId: registration.student_user_id, total, grade: scale.grade, gradePoints: scale.grade_points, passing: Boolean(scale.is_passing) }, type: QueryTypes.INSERT, transaction });
      output.push({ registrationId: registration.id, totalMarks: total, grade: scale.grade, gradePoints: Number(scale.grade_points), isPassing: Boolean(scale.is_passing), computedBy: actorId });
    }
    return output;
  });
}

export async function transitionResult(resultId: number, next: 'SUBMITTED' | 'APPROVED' | 'PUBLISHED', actorId: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const result = (await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId FOR UPDATE', { resultId }, transaction))[0]; if (!result) throw error('Result not found', 404);
    const allowed: Record<string, string> = { DRAFT: 'SUBMITTED', SUBMITTED: 'APPROVED', APPROVED: 'PUBLISHED' }; if (allowed[result.status] !== next) throw error(`Result cannot transition from ${result.status} to ${next}`, 409);
    await sequelize.query('UPDATE academic_result_records SET status = :next, submitted_at = IF(:next = \'SUBMITTED\', NOW(), submitted_at), approved_by = IF(:next = \'APPROVED\', :actorId, approved_by), approved_at = IF(:next = \'APPROVED\', NOW(), approved_at), published_at = IF(:next = \'PUBLISHED\', NOW(), published_at), updated_at = NOW(), version = version + 1 WHERE id = :resultId', { replacements: { resultId, next, actorId }, type: QueryTypes.UPDATE, transaction });
    if (next === 'PUBLISHED') await recomputeTerm(Number(result.student_user_id), Number(result.semester_id), transaction);
    return (await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId', { resultId }, transaction))[0];
  });
}

async function recomputeTerm(studentUserId: number, semesterId: number, transaction: Transaction): Promise<void> {
  const records = await rows<Row>("SELECT r.grade_points, r.is_passing, reg.credits FROM academic_result_records r JOIN student_course_registrations reg ON reg.id = r.registration_id WHERE r.student_user_id = :studentUserId AND r.semester_id = :semesterId AND r.status = 'PUBLISHED'", { studentUserId, semesterId }, transaction);
  const attempted = records.reduce((n, r) => n + Number(r.credits), 0); const earned = records.filter((r) => r.is_passing).reduce((n, r) => n + Number(r.credits), 0); const quality = records.reduce((n, r) => n + Number(r.credits) * Number(r.grade_points), 0); const gpa = attempted ? Number((quality / attempted).toFixed(2)) : 0;
  const prior = await rows<Row>("SELECT credit_hours_attempted, term_gpa FROM academic_student_term_records WHERE student_user_id = :studentUserId AND semester_id <> :semesterId ORDER BY semester_id", { studentUserId, semesterId }, transaction); const priorAttempted = prior.reduce((n, r) => n + Number(r.credit_hours_attempted), 0); const cgpa = priorAttempted + attempted ? Number(((prior.reduce((n, r) => n + Number(r.term_gpa) * Number(r.credit_hours_attempted), 0) + quality) / (priorAttempted + attempted)).toFixed(2)) : 0;
  const standing = gpa < 2 ? 'PROBATION' : 'GOOD';
  await sequelize.query(`INSERT INTO academic_student_term_records (student_user_id, semester_id, term_gpa, credit_hours_attempted, credit_hours_earned, cgpa, academic_standing, calculation_snapshot, calculated_at, created_at, updated_at)
    VALUES (:studentUserId, :semesterId, :gpa, :attempted, :earned, :cgpa, :standing, :snapshot, NOW(), NOW(), NOW()) ON DUPLICATE KEY UPDATE term_gpa = VALUES(term_gpa), credit_hours_attempted = VALUES(credit_hours_attempted), credit_hours_earned = VALUES(credit_hours_earned), cgpa = VALUES(cgpa), academic_standing = VALUES(academic_standing), calculation_snapshot = VALUES(calculation_snapshot), calculated_at = NOW(), updated_at = NOW()`, { replacements: { studentUserId, semesterId, gpa, attempted, earned, cgpa, standing, snapshot: JSON.stringify({ resultCount: records.length }) }, type: QueryTypes.INSERT, transaction });
}

export async function transcript(studentUserId: number): Promise<Row> { const terms = await rows<Row>(`SELECT sem.id semester_id, sem.code, sem.name, tr.term_gpa, tr.cgpa, tr.credit_hours_earned, r.total_marks, r.letter_grade, r.grade_points, r.is_passing, c.code course_code, c.name course_name, reg.credits FROM academic_result_records r JOIN student_course_registrations reg ON reg.id = r.registration_id JOIN courses c ON c.id = reg.course_id JOIN semesters sem ON sem.id = r.semester_id LEFT JOIN academic_student_term_records tr ON tr.student_user_id = r.student_user_id AND tr.semester_id = r.semester_id WHERE r.student_user_id = :studentUserId AND r.status = 'PUBLISHED' ORDER BY sem.start_date, c.code`, { studentUserId }); return { studentUserId, terms }; }
export async function degreeAudit(studentUserId: number): Promise<Row> {
  const data = await transcript(studentUserId);
  const buckets = await rows<Row>(`SELECT cc.classification, SUM(COALESCE(cc.credits_override, c.credit_hours)) required_credits FROM curriculum_courses cc JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id JOIN curriculum_versions cv ON cv.id = cs.curriculum_version_id JOIN curricula cu ON cu.id = cv.curriculum_id JOIN student_admission_records ar ON ar.program_id = cu.program_id JOIN courses c ON c.id = cc.course_id WHERE ar.student_user_id = :studentUserId AND cv.status IN ('APPROVED','PUBLISHED') GROUP BY cc.classification`, { studentUserId });
  const [programRule] = await rows<Row>(`SELECT dl.code degree_level_code, dl.name degree_level_name, dl.min_graduation_cgpa min_graduation_cgpa
    FROM student_admission_records ar
    JOIN programs p ON p.id = ar.program_id
    LEFT JOIN degree_levels dl ON dl.id = p.degree_level_id
    WHERE ar.student_user_id = :studentUserId LIMIT 1`, { studentUserId });
  const terms = data.terms as Row[];
  const currentCgpa = Number((terms.length ? terms[terms.length - 1]?.cgpa : 0) ?? 0);
  const minGraduationCgpa = programRule?.min_graduation_cgpa == null ? null : Number(programRule.min_graduation_cgpa);
  const cgpaSatisfied = minGraduationCgpa === null || currentCgpa >= minGraduationCgpa;
  return {
    ...data,
    buckets,
    degreeLevel: programRule ? { code: programRule.degree_level_code, name: programRule.degree_level_name } : null,
    minGraduationCgpa,
    currentCgpa,
    cgpaSatisfied,
    missingCoreCourses: [],
    unmetPrerequisites: [],
    eligible: buckets.length > 0 && terms.length > 0 && cgpaSatisfied,
  };
}

export async function requestAmendment(resultId: number, proposedTotalMarks: number, reason: string, actorId: number): Promise<Row> { const result = (await rows<Row>('SELECT id, status FROM academic_result_records WHERE id = :resultId', { resultId }))[0]; if (!result) throw error('Result not found', 404); if (result.status !== 'PUBLISHED') throw error('Only published results can be amended', 409); const insert = await sequelize.query('INSERT INTO academic_result_amendments (result_id, requested_by, reason, proposed_total_marks, status, created_at, updated_at) VALUES (:resultId, :actorId, :reason, :proposedTotalMarks, \'REQUESTED\', NOW(), NOW())', { replacements: { resultId, actorId, reason, proposedTotalMarks }, type: QueryTypes.INSERT }); return { id: insert[0], resultId, status: 'REQUESTED' }; }
export async function decideAmendment(amendmentId: number, approve: boolean, note: string, actorId: number): Promise<Row> { return withTransaction(async (transaction) => { const amendment = (await rows<Row>('SELECT * FROM academic_result_amendments WHERE id = :amendmentId FOR UPDATE', { amendmentId }, transaction))[0]; if (!amendment || amendment.status !== 'REQUESTED') throw error('Pending amendment not found', 404); if (!approve) { await sequelize.query('UPDATE academic_result_amendments SET status = \'REJECTED\', decided_by = :actorId, decision_note = :note, decided_at = NOW(), updated_at = NOW() WHERE id = :amendmentId', { replacements: { amendmentId, actorId, note }, type: QueryTypes.UPDATE, transaction }); return { ...amendment, status: 'REJECTED' }; } const result = (await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId FOR UPDATE', { resultId: amendment.result_id }, transaction))[0]; const scale = await scaleFor(Number(amendment.proposed_total_marks), transaction); await sequelize.query('UPDATE academic_result_records SET total_marks = :total, letter_grade = :grade, grade_points = :points, is_passing = :passing, version = version + 1, updated_at = NOW() WHERE id = :resultId', { replacements: { resultId: result.id, total: amendment.proposed_total_marks, grade: scale.grade, points: scale.grade_points, passing: Boolean(scale.is_passing) }, type: QueryTypes.UPDATE, transaction }); await sequelize.query('UPDATE academic_result_amendments SET status = \'APPROVED\', decided_by = :actorId, decision_note = :note, decided_at = NOW(), updated_at = NOW() WHERE id = :amendmentId', { replacements: { amendmentId, actorId, note }, type: QueryTypes.UPDATE, transaction }); await recomputeTerm(Number(result.student_user_id), Number(result.semester_id), transaction); return { amendmentId, status: 'APPROVED', resultId: result.id }; }); }
