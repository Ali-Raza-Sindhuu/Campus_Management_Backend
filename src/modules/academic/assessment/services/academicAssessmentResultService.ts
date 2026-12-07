import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { withTransaction } from '../../../../lib/concurrency.js';
import { assertTeacherOwnsSection } from '../../registration/services/registrationService.js';
import { gradeForPercentage, resolveGradingScheme } from './gradingSchemeService.js';
import { effectiveProgramMinimumCgpa } from '../../structure/services/programMinimumCgpa.js';
import { audit } from '../../../../services/admission/auditLog.js';
import type { MarksIdentifierType, ParsedAssessmentMarksRow } from './assessmentMarksCsv.js';
import { evaluateProgrammeCompletion, resolvePassedCourses, type AcademicRecordEntry, type CurriculumCourseSpec, type ElectiveGroupSpec } from '../../registration/services/completionEngine.js';
import { isPrerequisiteSatisfied, type EquivalencyItem, type PrerequisiteItem } from '../../registration/services/prerequisiteEngine.js';

// SQL rows are intentionally loosely typed because this service spans legacy and new academic tables.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const error = (message: string, status = 400): Error & { status: number } => Object.assign(new Error(message), { status });
class ResultApprovalSeparationError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
    this.name = 'ResultApprovalSeparationError';
  }
}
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

export async function listAssessmentRoster(sectionId: number, actorId: number, isAdmin: boolean): Promise<Row[]> {
  if (!isAdmin) await assertTeacherOwnsSection(actorId, sectionId);
  const registrations = await rows<Row>(`SELECT r.id registrationId, r.student_user_id studentUserId,
      u.name studentName,
      COALESCE(sar.student_number, su.student_number) studentNumber,
      COALESCE(sar.roll_number, su.roll_number) rollNumber,
      ar.status resultStatus
    FROM student_course_registrations r
    JOIN users u ON u.id = r.student_user_id
    LEFT JOIN student_admission_records sar ON sar.student_user_id = r.student_user_id
    LEFT JOIN students_user su ON su.user_id = r.student_user_id
    LEFT JOIN academic_result_records ar ON ar.registration_id = r.id
    WHERE r.section_id = :sectionId AND r.status IN ('REGISTERED', 'COMPLETED', 'FAILED')
    ORDER BY u.name, r.id`, { sectionId });
  if (!registrations.length) return [];
  const marks = await rows<Row>('SELECT registration_id registrationId, component_id componentId, marks_obtained marks FROM student_assessment_marks WHERE registration_id IN (:registrationIds)', {
    registrationIds: registrations.map((registration) => Number(registration.registrationId)),
  });
  const marksByRegistration = new Map<number, Row[]>();
  for (const mark of marks) {
    const key = Number(mark.registrationId);
    marksByRegistration.set(key, [...(marksByRegistration.get(key) ?? []), mark]);
  }
  return registrations.map((registration) => ({
    ...registration,
    resultStatus: registration.resultStatus ?? null,
    marks: marksByRegistration.get(Number(registration.registrationId)) ?? [],
  }));
}

export async function listResultsBySection(sectionId: number): Promise<Row[]> {
  return rows<Row>(`SELECT r.*, r.id resultId, r.registration_id registrationId,
      r.student_user_id studentUserId, r.total_marks totalMarks, r.grade_points gradePoints,
      r.letter_grade letterGrade, r.compiled_by compiledBy, r.submitted_by submittedBy,
      r.approved_by approvedBy, r.published_at publishedAt,
      u.name studentName
    FROM academic_result_records r
    JOIN student_course_registrations reg ON reg.id = r.registration_id
    JOIN users u ON u.id = r.student_user_id
    WHERE reg.section_id = :sectionId
    ORDER BY r.id`, { sectionId });
}

export async function listResultApprovalQueue(): Promise<Row[]> {
  return rows<Row>(`SELECT r.id resultId, r.registration_id registrationId,
      r.student_user_id studentUserId, r.total_marks totalMarks,
      r.letter_grade letterGrade, r.grade_points gradePoints,
      r.status, r.submitted_at submittedAt,
      CONCAT(c.code, ' · ', cos.section_code) section,
      CONCAT(c.name, ' — Section ', cos.section_code) sectionName,
      c.code courseCode, c.name courseTitle,
      sem.name termName,
      u.name studentName
    FROM academic_result_records r
    JOIN student_course_registrations reg ON reg.id = r.registration_id
    JOIN course_offering_sections cos ON cos.id = reg.section_id
    JOIN course_offerings co ON co.id = cos.offering_id
    JOIN courses c ON c.id = co.course_id
    JOIN semesters sem ON sem.id = r.semester_id
    JOIN users u ON u.id = r.student_user_id
    WHERE r.status IN ('SUBMITTED', 'APPROVED')
    ORDER BY r.submitted_at ASC, r.id ASC`);
}

export async function searchAcademicStudents(search: string): Promise<Row[]> {
  const query = search.trim();
  return rows<Row>(`SELECT u.id, u.name, u.email,
      su.student_number studentNumber, su.roll_number rollNumber
    FROM users u
    JOIN students_user su ON su.user_id = u.id
    WHERE u.name LIKE :likeSearch OR u.email LIKE :likeSearch
      OR su.student_number LIKE :likeSearch OR su.roll_number LIKE :likeSearch
    ORDER BY u.name, u.id
    LIMIT 20`, { likeSearch: `%${query}%` });
}

export async function listResultAmendments(): Promise<Row[]> {
  return rows<Row>(`SELECT a.*, a.id amendmentId, a.result_id resultId,
      a.proposed_total_marks proposedTotalMarks, a.requested_by requestedBy,
      a.decided_by decidedBy, a.decision_note decisionNote,
      r.total_marks originalTotalMarks, r.letter_grade originalGrade,
      r.grade_points originalGradePoints
    FROM academic_result_amendments a
    JOIN academic_result_records r ON r.id = a.result_id
    ORDER BY CASE WHEN a.status = 'REQUESTED' THEN 0 ELSE 1 END, a.created_at DESC`);
}

export async function enterMarks(componentId: number, registrationId: number, marks: number | null, actorId: number, isAdmin: boolean): Promise<Row> {
  return withTransaction(async (transaction) => {
    const context = (await rows<Row>(`SELECT c.id component_id, c.max_marks, s.section_id, sem.status term_status, r.student_user_id, ar.status result_status
      FROM assessment_scheme_components c JOIN assessment_schemes s ON s.id = c.scheme_id
      JOIN student_course_registrations r ON r.section_id = s.section_id
      JOIN semesters sem ON sem.id = r.semester_id
      LEFT JOIN academic_result_records ar ON ar.registration_id = r.id
      WHERE c.id = :componentId AND r.id = :registrationId
        AND r.status IN ('REGISTERED', 'COMPLETED', 'FAILED') FOR UPDATE`, { componentId, registrationId }, transaction))[0];
    if (!context) throw error('Assessment component or registration not found', 404); if (context.term_status !== 'GRADING') throw error('Marks can only be entered while the term is in GRADING status', 409);
    if (context.result_status && context.result_status !== 'DRAFT') throw error('Marks are locked after result submission', 409);
    if (!isAdmin) await assertTeacherOwnsSection(actorId, Number(context.section_id));
    if (marks != null && (Number(marks) < 0 || Number(marks) > Number(context.max_marks))) throw error('Marks are outside the component range');
    await sequelize.query(`INSERT INTO student_assessment_marks (component_id, student_user_id, registration_id, marks_obtained, status, version, entered_by, entered_at, created_at, updated_at)
      VALUES (:componentId, :studentUserId, :registrationId, :marks, 'ENTERED', 0, :actorId, NOW(), NOW(), NOW())
      ON DUPLICATE KEY UPDATE marks_obtained = VALUES(marks_obtained), entered_by = VALUES(entered_by), entered_at = NOW(), updated_at = NOW(), version = version + 1`, { replacements: { componentId, registrationId, studentUserId: context.student_user_id, marks, actorId }, type: QueryTypes.INSERT, transaction });
    return (await rows<Row>('SELECT * FROM student_assessment_marks WHERE component_id = :componentId AND registration_id = :registrationId', { componentId, registrationId }, transaction))[0];
  });
}

export interface AssessmentMarksImportReport {
  componentId: number;
  totalRows: number;
  validRows: number;
  savedRows: number;
  dryRun: boolean;
  partial: boolean;
  errors: Array<{ rowNumber: number; identifier: string; message: string }>;
}

interface ImportRegistrationRow extends Row {
  registration_id: number;
  student_user_id: number;
  student_number?: string | null;
  roll_number?: string | null;
  profile_student_number?: string | null;
  profile_roll_number?: string | null;
  result_status?: string | null;
}

function normalizedIdentifier(value: unknown, identifierType: MarksIdentifierType): string {
  const normalized = String(value ?? '').trim().toUpperCase();
  if ((identifierType === 'student_user_id' || identifierType === 'registration_id') && /^\d+$/.test(normalized)) {
    return String(Number(normalized));
  }
  return normalized;
}

function registrationIdentifiers(
  registration: ImportRegistrationRow,
  identifierType: MarksIdentifierType,
): string[] {
  if (identifierType === 'registration_id') return [normalizedIdentifier(registration.registration_id, identifierType)];
  if (identifierType === 'student_user_id') return [normalizedIdentifier(registration.student_user_id, identifierType)];
  let values: Array<string | null | undefined>;
  if (identifierType === 'student_number') {
    values = [registration.student_number, registration.profile_student_number];
  } else if (identifierType === 'roll_number') {
    values = [registration.roll_number, registration.profile_roll_number];
  } else {
    values = [
      String(registration.registration_id),
      String(registration.student_user_id),
      registration.student_number,
      registration.roll_number,
      registration.profile_student_number,
      registration.profile_roll_number,
    ];
  }
  return [...new Set(values
    .filter((value): value is string => value !== null && value !== undefined && value.trim() !== '')
    .map((value) => normalizedIdentifier(value, identifierType)))];
}

export async function importAssessmentMarks(
  componentId: number,
  identifierType: MarksIdentifierType,
  inputRows: ParsedAssessmentMarksRow[],
  actorId: number,
  isAdmin: boolean,
  options: { dryRun: boolean; partial: boolean },
): Promise<AssessmentMarksImportReport> {
  return withTransaction(async (transaction) => {
    const component = (await rows<Row>(`SELECT c.id component_id, c.max_marks, s.section_id, sem.status term_status
      FROM assessment_scheme_components c
      JOIN assessment_schemes s ON s.id = c.scheme_id
      JOIN course_offering_sections sec ON sec.id = s.section_id
      JOIN course_offerings co ON co.id = sec.offering_id
      JOIN semesters sem ON sem.id = co.semester_id
      WHERE c.id = :componentId FOR UPDATE`, { componentId }, transaction))[0];
    if (!component) throw error('Assessment component not found', 404);
    if (component.term_status !== 'GRADING') throw error('Marks can only be imported while the term is in GRADING status', 409);
    if (!isAdmin) await assertTeacherOwnsSection(actorId, Number(component.section_id));

    const registrations = await rows<ImportRegistrationRow>(`SELECT r.id registration_id, r.student_user_id, ar.status result_status
      FROM student_course_registrations r
      LEFT JOIN academic_result_records ar ON ar.registration_id = r.id
      WHERE r.section_id = :sectionId AND r.status IN ('REGISTERED', 'COMPLETED', 'FAILED')
      FOR UPDATE`, { sectionId: component.section_id }, transaction);
    const rosterStudentIds = [...new Set(registrations.map((registration) => Number(registration.student_user_id)))];
    const studentIdentifiers = rosterStudentIds.length
      ? await rows<ImportRegistrationRow>(`SELECT u.id student_user_id, sar.student_number, sar.roll_number,
          su.student_number profile_student_number, su.roll_number profile_roll_number
        FROM users u
        LEFT JOIN student_admission_records sar ON sar.student_user_id = u.id
        LEFT JOIN students_user su ON su.user_id = u.id
        WHERE u.id IN (:studentIds)`, { studentIds: rosterStudentIds }, transaction)
      : [];
    const identifiersByUser = new Map(studentIdentifiers.map((student) => [Number(student.student_user_id), student]));
    const roster = registrations.map((registration) => ({
      ...registration,
      ...(identifiersByUser.get(Number(registration.student_user_id)) ?? {}),
    }));

    const requestedIdentifiers = [...new Set(inputRows
      .map(({ identifier }) => identifier.trim())
      .filter(Boolean))];
    const numericIdentifiers = [...new Set(requestedIdentifiers
      .filter((value) => /^\d+$/.test(value))
      .map(Number)
      .filter(Number.isSafeInteger))];
    let knownStudents: ImportRegistrationRow[] = [];
    if (requestedIdentifiers.length && identifierType !== 'registration_id') {
      const predicates: Record<MarksIdentifierType, string> = {
        student_number: '(sar.student_number IN (:identifiers) OR su.student_number IN (:identifiers))',
        roll_number: '(sar.roll_number IN (:identifiers) OR su.roll_number IN (:identifiers))',
        student_user_id: 'u.id IN (:numericIdentifiers)',
        registration_id: '0 = 1',
        any: '(u.id IN (:numericIdentifiers) OR sar.student_number IN (:identifiers) OR sar.roll_number IN (:identifiers) OR su.student_number IN (:identifiers) OR su.roll_number IN (:identifiers))',
      };
      knownStudents = await rows<ImportRegistrationRow>(`SELECT DISTINCT u.id student_user_id, sar.student_number, sar.roll_number,
          su.student_number profile_student_number, su.roll_number profile_roll_number
        FROM users u
        LEFT JOIN student_admission_records sar ON sar.student_user_id = u.id
        LEFT JOIN students_user su ON su.user_id = u.id
        WHERE (${predicates[identifierType]})
          AND (sar.student_user_id IS NOT NULL OR su.user_id IS NOT NULL)`, {
        identifiers: requestedIdentifiers,
        numericIdentifiers: numericIdentifiers.length ? numericIdentifiers : [0],
      }, transaction);
    }
    const knownRegistrationIds = identifierType === 'registration_id' || identifierType === 'any'
      ? numericIdentifiers.length
        ? await rows<{ id: number }>('SELECT id FROM student_course_registrations WHERE id IN (:registrationIds)', { registrationIds: numericIdentifiers }, transaction)
        : []
      : [];
    const knownStudentKeys = new Set(knownStudents.flatMap((student) =>
      registrationIdentifiers({
        registration_id: Number.NaN,
        student_user_id: student.student_user_id,
        student_number: student.student_number,
        roll_number: student.roll_number,
        profile_student_number: student.profile_student_number,
        profile_roll_number: student.profile_roll_number,
      }, identifierType)));
    const knownRegistrationKeySet = new Set(knownRegistrationIds.map(({ id }) => String(id)));
    const rosterByIdentifier = new Map<string, ImportRegistrationRow[]>();
    for (const registration of roster) {
      for (const identifier of registrationIdentifiers(registration, identifierType)) {
        const matched = rosterByIdentifier.get(identifier) ?? [];
        matched.push(registration);
        rosterByIdentifier.set(identifier, matched);
      }
    }

    const errors: AssessmentMarksImportReport['errors'] = [];
    const valid: Array<{ row: ParsedAssessmentMarksRow; registration: ImportRegistrationRow; marks: number }> = [];
    const seenIdentifiers = new Set<string>();
    const seenRegistrationIds = new Set<number>();
    for (const row of inputRows) {
      const identifier = row.identifier.trim();
      const normalized = normalizedIdentifier(identifier, identifierType);
      if (row.parseError) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: row.parseError });
        continue;
      }
      if (!identifier) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: 'Student identifier is required' });
        continue;
      }
      if (seenIdentifiers.has(normalized)) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: 'Duplicate student identifier in this file' });
        continue;
      }
      seenIdentifiers.add(normalized);

      const matches = rosterByIdentifier.get(normalized) ?? [];
      if (matches.length > 1) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: 'Student identifier matches multiple registrations in this section' });
        continue;
      }
      if (!matches.length) {
        const knownStudent = knownStudentKeys.has(normalized);
        const knownRegistration = knownRegistrationKeySet.has(normalized);
        errors.push({
          rowNumber: row.rowNumber,
          identifier,
          message: knownStudent || knownRegistration
            ? 'Student is not registered in this section'
            : 'Unknown student identifier',
        });
        continue;
      }

      const registration = matches[0];
      if (seenRegistrationIds.has(Number(registration.registration_id))) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: 'Duplicate student row in this file' });
        continue;
      }
      seenRegistrationIds.add(Number(registration.registration_id));
      if (registration.result_status && registration.result_status !== 'DRAFT') {
        errors.push({ rowNumber: row.rowNumber, identifier, message: 'Marks are locked after result submission' });
        continue;
      }
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(row.marks.trim())) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: 'Marks must be numeric' });
        continue;
      }
      const mark = Number(row.marks);
      if (!Number.isFinite(mark) || mark < 0 || mark > Number(component.max_marks)) {
        errors.push({ rowNumber: row.rowNumber, identifier, message: `Marks must be between 0 and ${component.max_marks}` });
        continue;
      }
      valid.push({ row, registration, marks: mark });
    }

    const shouldSave = !options.dryRun && (errors.length === 0 || options.partial);
    if (shouldSave) {
      for (const item of valid) {
        await sequelize.query(`INSERT INTO student_assessment_marks
            (component_id, student_user_id, registration_id, marks_obtained, status, version, entered_by, entered_at, created_at, updated_at)
          VALUES (:componentId, :studentUserId, :registrationId, :marks, 'ENTERED', 0, :actorId, NOW(), NOW(), NOW())
          ON DUPLICATE KEY UPDATE marks_obtained = VALUES(marks_obtained), entered_by = VALUES(entered_by),
            entered_at = NOW(), updated_at = NOW(), version = version + 1`, {
          replacements: {
            componentId,
            studentUserId: item.registration.student_user_id,
            registrationId: item.registration.registration_id,
            marks: item.marks,
            actorId,
          },
          type: QueryTypes.INSERT,
          transaction,
        });
      }
      if (valid.length) {
        await audit(actorId, 'ACADEMIC_ASSESSMENT_MARKS_IMPORTED', 'AssessmentSchemeComponent', componentId, {
          rowCount: inputRows.length,
          savedRows: valid.length,
          partial: options.partial,
        }, transaction);
      }
    }

    return {
      componentId,
      totalRows: inputRows.length,
      validRows: valid.length,
      savedRows: shouldSave ? valid.length : 0,
      dryRun: options.dryRun,
      partial: options.partial,
      errors,
    };
  });
}

async function scaleFor(total: number, registrationId: number, transaction: Transaction, gradingSystemVersionId?: number): Promise<Row> {
  const scheme = await resolveGradingScheme({ registrationId, gradingSystemVersionId }, transaction);
  const scale = gradeForPercentage(scheme, total);
  return {
    grade: scale.grade,
    grade_points: scale.gradePoints,
    is_passing: scale.isPassing,
    grading_system_version_id: scheme.version.id,
  };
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
      const existing = (await rows<Row>('SELECT id, status FROM academic_result_records WHERE registration_id = :registrationId FOR UPDATE', { registrationId: registration.id }, transaction))[0];
      if (existing && existing.status !== 'DRAFT') throw error(`Result ${existing.id} is ${existing.status} and cannot be recomputed`, 409);
      const scale = await scaleFor(total, Number(registration.id), transaction);
      await sequelize.query(`INSERT INTO academic_result_records (registration_id, semester_id, student_user_id, total_marks, letter_grade, grade_points, is_passing, grading_system_version_id, status, version, compiled_by, created_at, updated_at)
        VALUES (:registrationId, :semesterId, :studentUserId, :total, :grade, :gradePoints, :passing, :gradingSystemVersionId, 'DRAFT', 0, :actorId, NOW(), NOW())
        ON DUPLICATE KEY UPDATE total_marks = VALUES(total_marks), letter_grade = VALUES(letter_grade), grade_points = VALUES(grade_points), is_passing = VALUES(is_passing), grading_system_version_id = VALUES(grading_system_version_id), compiled_by = VALUES(compiled_by), updated_at = NOW()`, { replacements: { registrationId: registration.id, semesterId: registration.semester_id, studentUserId: registration.student_user_id, total, grade: scale.grade, gradePoints: scale.grade_points, passing: Boolean(scale.is_passing), gradingSystemVersionId: scale.grading_system_version_id, actorId }, type: QueryTypes.INSERT, transaction });
      output.push({ registrationId: registration.id, totalMarks: total, grade: scale.grade, gradePoints: Number(scale.grade_points), isPassing: Boolean(scale.is_passing), gradingSystemVersionId: scale.grading_system_version_id, computedBy: actorId });
    }
    return output;
  });
}

export async function transitionResult(resultId: number, next: 'SUBMITTED' | 'APPROVED' | 'PUBLISHED', actorId: number): Promise<Row> {
  try {
    return await withTransaction(async (transaction) => {
      const result = (await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId FOR UPDATE', { resultId }, transaction))[0]; if (!result) throw error('Result not found', 404);
      const allowed: Record<string, string> = { DRAFT: 'SUBMITTED', SUBMITTED: 'APPROVED', APPROVED: 'PUBLISHED' }; if (allowed[result.status] !== next) throw error(`Result cannot transition from ${result.status} to ${next}`, 409);
      if (next === 'SUBMITTED' && result.compiled_by == null) throw error('Recompile this draft result to record its compiler before submission', 409);
      if (next === 'APPROVED') {
        const submittedBy = result.submitted_by == null ? null : Number(result.submitted_by);
        const compiledBy = result.compiled_by == null ? null : Number(result.compiled_by);
        if (submittedBy == null || compiledBy == null) {
          throw new ResultApprovalSeparationError('MISSING_ATTRIBUTION', 'Result approval requires recorded submitter and compiler attribution');
        }
        if (actorId === submittedBy) {
          throw new ResultApprovalSeparationError('APPROVER_IS_SUBMITTER', 'The result approver must differ from the submitter');
        }
        if (actorId === compiledBy) {
          throw new ResultApprovalSeparationError('APPROVER_IS_COMPILER', 'The result approver must differ from the compiler');
        }
      }
      await rows<Row>('SELECT id FROM student_course_registrations WHERE id = :registrationId FOR UPDATE', { registrationId: result.registration_id }, transaction);
      await sequelize.query('UPDATE academic_result_records SET status = :next, submitted_at = IF(:next = \'SUBMITTED\', NOW(), submitted_at), submitted_by = IF(:next = \'SUBMITTED\', :actorId, submitted_by), approved_by = IF(:next = \'APPROVED\', :actorId, approved_by), approved_at = IF(:next = \'APPROVED\', NOW(), approved_at), published_at = IF(:next = \'PUBLISHED\', NOW(), published_at), updated_at = NOW(), version = version + 1 WHERE id = :resultId', { replacements: { resultId, next, actorId }, type: QueryTypes.UPDATE, transaction });
      if (next === 'PUBLISHED') {
        await recomputeTerm(Number(result.student_user_id), Number(result.semester_id), transaction);
        const published = await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId', { resultId }, transaction);
        const termRecord = await rows<Row>('SELECT term_gpa termGpa, cgpa, academic_standing academicStanding FROM academic_student_term_records WHERE student_user_id = :studentUserId AND semester_id = :semesterId', {
          studentUserId: Number(result.student_user_id), semesterId: Number(result.semester_id),
        }, transaction);
        return { ...published[0], ...(termRecord[0] ?? {}) };
      }
      return (await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId', { resultId }, transaction))[0];
    });
  } catch (caught) {
    if (caught instanceof ResultApprovalSeparationError) {
      await audit(actorId, 'ACADEMIC_RESULT_APPROVAL_REJECTED', 'AcademicResultRecord', resultId, {
        reason: caught.reason,
        message: caught.message,
      });
      throw error(caught.message, 409);
    }
    throw caught;
  }
}

async function recomputeTerm(studentUserId: number, semesterId: number, transaction: Transaction): Promise<void> {
  const records = await rows<Row>("SELECT r.grade_points, r.is_passing, reg.credits FROM academic_result_records r JOIN student_course_registrations reg ON reg.id = r.registration_id WHERE r.student_user_id = :studentUserId AND r.semester_id = :semesterId AND r.status = 'PUBLISHED'", { studentUserId, semesterId }, transaction);
  const attempted = records.reduce((n, r) => n + Number(r.credits), 0); const earned = records.filter((r) => r.is_passing).reduce((n, r) => n + Number(r.credits), 0); const quality = records.reduce((n, r) => n + Number(r.credits) * Number(r.grade_points), 0); const gpa = attempted ? Number((quality / attempted).toFixed(2)) : 0;
  const prior = await rows<Row>("SELECT credit_hours_attempted, term_gpa FROM academic_student_term_records WHERE student_user_id = :studentUserId AND semester_id <> :semesterId ORDER BY semester_id", { studentUserId, semesterId }, transaction); const priorAttempted = prior.reduce((n, r) => n + Number(r.credit_hours_attempted), 0); const cgpa = priorAttempted + attempted ? Number(((prior.reduce((n, r) => n + Number(r.term_gpa) * Number(r.credit_hours_attempted), 0) + quality) / (priorAttempted + attempted)).toFixed(2)) : 0;
  const standing = gpa < 2 ? 'PROBATION' : 'GOOD';
  await sequelize.query(`INSERT INTO academic_student_term_records (student_user_id, semester_id, term_gpa, credit_hours_attempted, credit_hours_earned, cgpa, academic_standing, calculation_snapshot, calculated_at, created_at, updated_at)
    VALUES (:studentUserId, :semesterId, :gpa, :attempted, :earned, :cgpa, :standing, :snapshot, NOW(), NOW(), NOW()) ON DUPLICATE KEY UPDATE term_gpa = VALUES(term_gpa), credit_hours_attempted = VALUES(credit_hours_attempted), credit_hours_earned = VALUES(credit_hours_earned), cgpa = VALUES(cgpa), academic_standing = VALUES(academic_standing), calculation_snapshot = VALUES(calculation_snapshot), calculated_at = NOW(), updated_at = NOW()`, { replacements: { studentUserId, semesterId, gpa, attempted, earned, cgpa, standing, snapshot: JSON.stringify({ resultCount: records.length }) }, type: QueryTypes.INSERT, transaction });
  const standingService = await import('../../../admissions/student-records/services/standingService.js');
  const evaluated = await standingService.evaluateStandingForTerm(studentUserId, semesterId, false, null, transaction) as { standing: string };
  await sequelize.query('UPDATE academic_student_term_records SET academic_standing=:standing WHERE student_user_id=:studentUserId AND semester_id=:semesterId', { replacements: { standing: evaluated.standing, studentUserId, semesterId }, type: QueryTypes.UPDATE, transaction });
}

export async function transcript(studentUserId: number): Promise<Row> { const terms = await rows<Row>(`SELECT sem.id semester_id, sem.code, sem.name, tr.term_gpa, tr.cgpa, tr.academic_standing academicStanding, tr.credit_hours_earned, r.total_marks, r.letter_grade, r.grade_points, r.is_passing, c.code course_code, c.name course_name, reg.credits FROM academic_result_records r JOIN student_course_registrations reg ON reg.id = r.registration_id JOIN courses c ON c.id = reg.course_id JOIN semesters sem ON sem.id = r.semester_id LEFT JOIN academic_student_term_records tr ON tr.student_user_id = r.student_user_id AND tr.semester_id = r.semester_id WHERE r.student_user_id = :studentUserId AND r.status = 'PUBLISHED' ORDER BY sem.start_date, c.code`, { studentUserId }); return { studentUserId, terms }; }
export async function degreeAudit(studentUserId: number): Promise<Row> {
  const data = await transcript(studentUserId);
  const [admission] = await rows<Row>(`SELECT ar.program_id, ar.admission_session_id,
      p.code program_code, p.name program_name, p.credit_hours required_credits,
      p.min_graduation_cgpa program_min_graduation_cgpa,
      dl.code degree_level_code, dl.name degree_level_name,
      dl.min_graduation_cgpa degree_level_min_graduation_cgpa,
      CASE WHEN cu.id IS NULL THEN NULL ELSE cv.id END curriculum_version_id,
      cv.name curriculum_version_name, cv.status curriculum_version_status,
      pc.id cohort_id, pc.code cohort_code
    FROM student_admission_records ar
    JOIN programs p ON p.id = ar.program_id
    LEFT JOIN degree_levels dl ON dl.id = p.degree_level_id
    LEFT JOIN programme_cohorts pc ON pc.id = ar.cohort_id
    LEFT JOIN curriculum_versions cv ON cv.id = COALESCE(pc.curriculum_version_id, ar.curriculum_version_id)
    LEFT JOIN curricula cu ON cu.id = cv.curriculum_id AND cu.program_id = ar.program_id
    WHERE ar.student_user_id = :studentUserId
    ORDER BY ar.id DESC LIMIT 1`, { studentUserId });
  const curriculumVersionId = admission?.curriculum_version_id == null ? null : Number(admission.curriculum_version_id);
  const courseRows = curriculumVersionId == null
    ? []
    : await rows<Row>(`SELECT cc.course_id, c.code, c.name,
        COALESCE(cc.credits_override, c.credit_hours) credits,
        cc.is_mandatory, cc.classification, cc.elective_group_id
      FROM curriculum_courses cc
      JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
      JOIN curriculum_versions cv ON cv.id = cs.curriculum_version_id
      JOIN curricula cu ON cu.id = cv.curriculum_id AND cu.program_id = :programId
      JOIN courses c ON c.id = cc.course_id
      WHERE cv.id = :curriculumVersionId
        AND cv.status IN ('APPROVED', 'PUBLISHED', 'SUPERSEDED', 'ARCHIVED')
      ORDER BY cs.semester_number, cc.display_order, c.code`, {
      programId: Number(admission.program_id),
      curriculumVersionId,
    });
  const curriculumCourses: CurriculumCourseSpec[] = courseRows.map((course) => ({
    courseId: Number(course.course_id),
    code: String(course.code),
    name: String(course.name),
    credits: Number(course.credits),
    classification: String(course.classification),
    isMandatory: [1, true, '1'].includes(course.is_mandatory)
      || ['CORE', 'CAPSTONE', 'INTERNSHIP'].includes(String(course.classification).toUpperCase()),
    electiveGroupId: course.elective_group_id == null ? null : Number(course.elective_group_id),
  }));
  const electiveGroups = curriculumVersionId == null
    ? []
    : await rows<Row>(`SELECT eg.id, eg.code, eg.name, eg.required_credits, eg.minimum_courses
      FROM curriculum_elective_groups eg
      JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id
      WHERE cs.curriculum_version_id = :curriculumVersionId
      ORDER BY cs.semester_number, eg.code`, { curriculumVersionId });
  const electiveGroupSpecs: ElectiveGroupSpec[] = electiveGroups.map((group) => ({
    id: Number(group.id),
    code: String(group.code),
    name: String(group.name),
    requiredCredits: Number(group.required_credits),
    minimumCourses: Number(group.minimum_courses),
    courseIds: curriculumCourses
      .filter((course) => course.electiveGroupId === Number(group.id))
      .map((course) => course.courseId),
  }));
  const academicRows = await rows<Row>(`SELECT reg.course_id, reg.credits, reg.attempt_number,
      r.grade_points, r.letter_grade, r.is_passing, gsv.repeated_course_rule
    FROM academic_result_records r
    JOIN student_course_registrations reg ON reg.id = r.registration_id
    JOIN semesters sem ON sem.id = r.semester_id
    LEFT JOIN grading_system_versions gsv ON gsv.id = r.grading_system_version_id
    WHERE r.student_user_id = :studentUserId AND r.status = 'PUBLISHED'
    ORDER BY sem.start_date, reg.attempt_number, r.id`, { studentUserId });
  const academicRecord: AcademicRecordEntry[] = academicRows.map((record) => ({
    courseId: Number(record.course_id),
    credits: Number(record.credits),
    gradePoints: record.grade_points == null ? null : Number(record.grade_points),
    grade: record.letter_grade == null ? null : String(record.letter_grade),
    isPassing: [1, true, '1'].includes(record.is_passing),
    attemptNumber: Number(record.attempt_number),
    repeatedCourseRule: ['REPLACE', 'AVERAGE', 'COUNT_ALL'].includes(String(record.repeated_course_rule))
      ? record.repeated_course_rule as AcademicRecordEntry['repeatedCourseRule']
      : 'REPLACE',
  }));
  const transferCredits = await rows<Row>(
    `SELECT course_id, credits, requirement_type, elective_group_id, external_course_code,
            external_course_name, external_grade, source_line_id
       FROM academic_transfer_credits
      WHERE student_user_id=:studentUserId AND status='GRANTED'
      ORDER BY granted_at, id`,
    { studentUserId },
  );
  const transferredCourseRecords: AcademicRecordEntry[] = transferCredits
    .filter((credit) => credit.course_id != null)
    .map((credit) => ({
      courseId: Number(credit.course_id),
      credits: Number(credit.credits),
      grade: null,
      gradePoints: null,
      isPassing: true,
      attemptNumber: 0,
      repeatedCourseRule: 'REPLACE',
    }));
  academicRecord.push(...transferredCourseRecords);
  const transferredElectiveCredits = transferCredits
    .filter((credit) => credit.course_id == null)
    .map((credit) => ({
      credits: Number(credit.credits),
      electiveGroupId: credit.elective_group_id == null ? null : Number(credit.elective_group_id),
    }));
  const additionalCompletedCredits = transferredElectiveCredits.reduce((sum, credit) => sum + credit.credits, 0);
  const terms = data.terms as Row[];
  const currentCgpa = Number((terms.length ? terms[terms.length - 1]?.cgpa : 0) ?? 0);
  const repeatedCourseRule = academicRecord[academicRecord.length - 1]?.repeatedCourseRule ?? 'REPLACE';
  const minGraduationCgpa = admission
    ? effectiveProgramMinimumCgpa(
      admission.program_min_graduation_cgpa == null ? null : Number(admission.program_min_graduation_cgpa),
      admission.degree_level_min_graduation_cgpa == null ? null : Number(admission.degree_level_min_graduation_cgpa),
    )
    : null;
  const completion = evaluateProgrammeCompletion({
    requiredCredits: Number(admission?.required_credits ?? 0),
    minimumCgpa: minGraduationCgpa,
    curriculumCourses,
    electiveGroups: electiveGroupSpecs,
    academicRecord,
    currentCgpa,
    repeatedCourseRule,
    additionalCompletedCredits,
    transferredElectiveCredits,
  });
  const passedCourses = resolvePassedCourses(academicRecord, repeatedCourseRule);
  const passedCourseIds = new Set(passedCourses.keys());
  const passedCourseGrades = new Map(
    [...passedCourses].filter(([, course]) => course.grade).map(([courseId, course]) => [courseId, course.grade!]),
  );
  const remainingRequired = completion.missingMandatoryCourses;
  const prerequisiteRows = remainingRequired.length
    ? await rows<Row>(`SELECT cp.course_id, cp.prerequisite_course_id, cp.minimum_grade,
        cp.is_mandatory, required.code prerequisite_code, required.name prerequisite_name
      FROM course_prerequisites cp
      JOIN courses required ON required.id = cp.prerequisite_course_id
      WHERE cp.course_id IN (:courseIds)
        AND cp.relation_type = 'PREREQUISITE'
        AND cp.is_active = 1`, { courseIds: remainingRequired.map((course) => course.courseId) })
    : [];
  const prerequisiteCourseIds = [...new Set(prerequisiteRows.map((row) => Number(row.prerequisite_course_id)))];
  const equivalencyRows: EquivalencyItem[] = prerequisiteCourseIds.length
    ? await rows<Row>(`SELECT course_id, equivalent_course_id
      FROM course_equivalencies
      WHERE course_id IN (:courseIds) OR equivalent_course_id IN (:courseIds)`, { courseIds: prerequisiteCourseIds })
      .then((result) => result.map((row) => ({
        courseId: Number(row.course_id),
        equivalentCourseId: Number(row.equivalent_course_id),
      })))
    : [];
  const unmetPrerequisites: Row[] = [];
  for (const requiredCourse of remainingRequired) {
    const prerequisites: PrerequisiteItem[] = prerequisiteRows
      .filter((row) => Number(row.course_id) === requiredCourse.courseId)
      .map((row) => ({
        courseId: Number(row.course_id),
        prerequisiteCourseId: Number(row.prerequisite_course_id),
        minimumGrade: row.minimum_grade == null ? null : String(row.minimum_grade),
        isMandatory: [1, true, '1'].includes(row.is_mandatory),
        prereqCode: String(row.prerequisite_code),
        prereqName: String(row.prerequisite_name),
      }));
    for (const prerequisite of prerequisites) {
      if (!prerequisite.isMandatory || isPrerequisiteSatisfied(
        prerequisite,
        passedCourseIds,
        passedCourseGrades,
        equivalencyRows,
      )) continue;
      const prerequisiteWasPassed = passedCourseIds.has(prerequisite.prerequisiteCourseId)
        || equivalencyRows.some((equivalency) => (
          (equivalency.courseId === prerequisite.prerequisiteCourseId && passedCourseIds.has(equivalency.equivalentCourseId))
          || (equivalency.equivalentCourseId === prerequisite.prerequisiteCourseId && passedCourseIds.has(equivalency.courseId))
        ));
      unmetPrerequisites.push({
        courseId: requiredCourse.courseId,
        courseCode: requiredCourse.code,
        courseName: requiredCourse.name,
        prerequisiteCourseId: prerequisite.prerequisiteCourseId,
        prerequisiteCourseCode: prerequisite.prereqCode,
        prerequisiteCourseName: prerequisite.prereqName,
        minimumGrade: prerequisite.minimumGrade ?? null,
        reason: prerequisite.minimumGrade && prerequisiteWasPassed
          ? `Minimum grade ${prerequisite.minimumGrade} was not met`
          : 'Prerequisite course has not been passed',
      });
    }
  }
  const bucketTotals = new Map<string, number>();
  for (const course of curriculumCourses) {
    bucketTotals.set(course.classification, (bucketTotals.get(course.classification) ?? 0) + course.credits);
  }
  const buckets = [...bucketTotals].map(([classification, required_credits]) => ({ classification, required_credits }));
  const missingCoreCourses = completion.missingMandatoryCourses.map((course) => ({
    ...course,
    classification: curriculumCourses.find((item) => item.courseId === course.courseId)?.classification ?? null,
  }));
  return {
    ...data,
    buckets,
    program: admission ? { code: admission.program_code, name: admission.program_name } : null,
    curriculum: curriculumVersionId == null ? null : {
      versionId: curriculumVersionId,
      name: admission.curriculum_version_name,
      status: admission.curriculum_version_status,
      cohortId: admission.cohort_id == null ? null : Number(admission.cohort_id),
      cohortCode: admission.cohort_code ?? null,
    },
    requiredCredits: completion.totalCreditsRequired,
    totalCreditsEarned: completion.totalCreditsEarned,
    transferredCredits: transferCredits,
    degreeLevel: admission ? { code: admission.degree_level_code, name: admission.degree_level_name } : null,
    minGraduationCgpa,
    currentCgpa,
    academicStanding: terms.length ? terms[terms.length - 1]?.academicStanding ?? null : null,
    cgpaSatisfied: completion.cgpaSatisfied,
    missingCoreCourses,
    unmetPrerequisites,
    unmetElectiveGroups: completion.unfulfilledElectiveGroups,
    completion,
    isEligibleForGraduation: completion.isEligibleForGraduation,
    eligible: completion.isEligibleForGraduation,
  };
}

export async function requestAmendment(resultId: number, proposedTotalMarks: number, reason: string, actorId: number): Promise<Row> { const result = (await rows<Row>('SELECT id, status FROM academic_result_records WHERE id = :resultId', { resultId }))[0]; if (!result) throw error('Result not found', 404); if (result.status !== 'PUBLISHED') throw error('Only published results can be amended', 409); const insert = await sequelize.query('INSERT INTO academic_result_amendments (result_id, requested_by, reason, proposed_total_marks, status, created_at, updated_at) VALUES (:resultId, :actorId, :reason, :proposedTotalMarks, \'REQUESTED\', NOW(), NOW())', { replacements: { resultId, actorId, reason, proposedTotalMarks }, type: QueryTypes.INSERT }); return { id: insert[0], resultId, status: 'REQUESTED' }; }
export async function decideAmendment(amendmentId: number, approve: boolean, note: string, actorId: number): Promise<Row> { return withTransaction(async (transaction) => { const amendment = (await rows<Row>('SELECT * FROM academic_result_amendments WHERE id = :amendmentId FOR UPDATE', { amendmentId }, transaction))[0]; if (!amendment || amendment.status !== 'REQUESTED') throw error('Pending amendment not found', 404); if (!approve) { await sequelize.query('UPDATE academic_result_amendments SET status = \'REJECTED\', decided_by = :actorId, decision_note = :note, decided_at = NOW(), updated_at = NOW() WHERE id = :amendmentId', { replacements: { amendmentId, actorId, note }, type: QueryTypes.UPDATE, transaction }); return { ...amendment, status: 'REJECTED' }; } const result = (await rows<Row>('SELECT * FROM academic_result_records WHERE id = :resultId FOR UPDATE', { resultId: amendment.result_id }, transaction))[0]; const scale = await scaleFor(Number(amendment.proposed_total_marks), Number(result.registration_id), transaction, result.grading_system_version_id == null ? undefined : Number(result.grading_system_version_id)); await sequelize.query('UPDATE academic_result_records SET total_marks = :total, letter_grade = :grade, grade_points = :points, is_passing = :passing, version = version + 1, updated_at = NOW() WHERE id = :resultId', { replacements: { resultId: result.id, total: amendment.proposed_total_marks, grade: scale.grade, points: scale.grade_points, passing: Boolean(scale.is_passing) }, type: QueryTypes.UPDATE, transaction }); await sequelize.query('UPDATE academic_result_amendments SET status = \'APPROVED\', decided_by = :actorId, decision_note = :note, decided_at = NOW(), updated_at = NOW() WHERE id = :amendmentId', { replacements: { amendmentId, actorId, note }, type: QueryTypes.UPDATE, transaction }); await recomputeTerm(Number(result.student_user_id), Number(result.semester_id), transaction); return { amendmentId, status: 'APPROVED', resultId: result.id }; }); }
