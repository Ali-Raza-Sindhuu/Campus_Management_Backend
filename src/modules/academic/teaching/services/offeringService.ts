import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { NotFoundError } from '../../../../lib/errors.js';
import { CourseOffering } from '../../structure/models/academicStructure.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { HrError } from '../../../hr/index.js';
import { isUsableCurriculumVersionStatus } from '../../curriculum/constants/curriculumLifecycle.js';

type Row = Record<string, unknown>;
export type OfferingStatus = 'draft' | 'open' | 'closed' | 'cancelled';

const databaseStatus: Record<OfferingStatus, string> = {
  draft: 'PLANNED',
  open: 'OPEN',
  closed: 'CLOSED',
  cancelled: 'CANCELLED',
};

const apiStatus = (status: unknown): OfferingStatus => {
  if (status === 'PLANNED') return 'draft';
  if (status === 'OPEN') return 'open';
  if (status === 'CANCELLED') return 'cancelled';
  return 'closed';
};

const numberValue = (value: unknown): number => Number(value ?? 0);
const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1';

const sectionStatsJoin = `
  LEFT JOIN (
    SELECT s.offering_id,
           COUNT(*) AS section_count,
           SUM(CASE WHEN s.status <> 'CANCELLED' THEN s.capacity ELSE 0 END) AS total_capacity,
           SUM(CASE WHEN s.status <> 'CANCELLED' THEN s.enrolled_count ELSE 0 END) AS total_enrolled,
           SUM(CASE WHEN s.status <> 'CANCELLED' AND NOT EXISTS (
             SELECT 1 FROM section_instructors si
             WHERE si.section_id = s.id
               AND si.is_primary = 1
               AND si.status IN ('PLANNED', 'CONFIRMED')
           ) THEN 1 ELSE 0 END) AS sections_without_instructor
    FROM course_offering_sections s
    GROUP BY s.offering_id
  ) section_stats ON section_stats.offering_id = o.id
`;

const offeringSelect = `
  SELECT o.id, o.status, o.notes, o.created_at AS createdAt, o.updated_at AS updatedAt,
         o.course_id AS courseId, c.code AS courseCode, c.name AS courseTitle,
         c.credit_hours AS creditHours, c.department_id AS departmentId, d.name AS departmentName,
         o.semester_id AS termId, sem.code AS termCode, sem.name AS termName,
         sem.status AS termStatus, sem.start_date AS termStartDate, sem.end_date AS termEndDate,
         o.curriculum_version_id AS curriculumVersionId,
         cv.version_number AS curriculumVersionNumber, cv.name AS curriculumVersionName,
         cv.status AS curriculumVersionStatus,
         COALESCE(section_stats.section_count, 0) AS sectionCount,
         COALESCE(section_stats.total_capacity, 0) AS totalCapacity,
         COALESCE(section_stats.total_enrolled, 0) AS totalEnrolled,
         COALESCE(section_stats.sections_without_instructor, 0) AS sectionsWithoutInstructor
  FROM course_offerings o
  JOIN courses c ON c.id = o.course_id
  JOIN semesters sem ON sem.id = o.semester_id
  LEFT JOIN departments d ON d.id = c.department_id
  LEFT JOIN curriculum_versions cv ON cv.id = o.curriculum_version_id
  ${sectionStatsJoin}
`;

function mapOffering(row: Row): Record<string, unknown> {
  const status = apiStatus(row.status);
  return {
    id: numberValue(row.id),
    status,
    ...(row.status === 'COMPLETED' ? { legacyStatus: 'COMPLETED' } : {}),
    notes: row.notes ?? null,
    course: {
      id: numberValue(row.courseId),
      code: row.courseCode,
      title: row.courseTitle,
      creditHours: numberValue(row.creditHours),
    },
    term: {
      id: numberValue(row.termId),
      code: row.termCode,
      name: row.termName,
      status: row.termStatus,
      startDate: row.termStartDate,
      endDate: row.termEndDate,
    },
    department: row.departmentId == null ? null : {
      id: numberValue(row.departmentId),
      name: row.departmentName,
    },
    curriculumVersion: row.curriculumVersionId == null ? null : {
      id: numberValue(row.curriculumVersionId),
      versionNumber: numberValue(row.curriculumVersionNumber),
      name: row.curriculumVersionName,
      status: row.curriculumVersionStatus,
    },
    sectionCount: numberValue(row.sectionCount),
    totalCapacity: numberValue(row.totalCapacity),
    totalEnrolled: numberValue(row.totalEnrolled),
    sectionsWithoutInstructor: numberValue(row.sectionsWithoutInstructor),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function statusFilterCondition(status: OfferingStatus): string {
  if (status === 'closed') return "o.status IN ('CLOSED', 'COMPLETED')";
  return 'o.status = :status';
}

export interface OfferingListInput {
  page: number;
  pageSize: number;
  offset: number;
  q: string;
  order: Array<[string, 'ASC' | 'DESC']>;
  filters: {
    termId?: number;
    departmentId?: number;
    courseId?: number;
    status?: OfferingStatus;
    hasSections?: boolean;
  };
}

export async function listOfferings(input: OfferingListInput): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const conditions = ['1 = 1'];
  const replacements: Record<string, number | string> = { limit: input.pageSize, offset: input.offset };
  const { termId, departmentId, courseId, status, hasSections } = input.filters;
  if (termId !== undefined) {
    conditions.push('o.semester_id = :termId');
    replacements.termId = termId;
  }
  if (departmentId !== undefined) {
    conditions.push('c.department_id = :departmentId');
    replacements.departmentId = departmentId;
  }
  if (courseId !== undefined) {
    conditions.push('o.course_id = :courseId');
    replacements.courseId = courseId;
  }
  if (status) {
    conditions.push(statusFilterCondition(status));
    if (status !== 'closed') replacements.status = databaseStatus[status];
  }
  if (hasSections !== undefined) {
    conditions.push(hasSections ? 'COALESCE(section_stats.section_count, 0) > 0' : 'COALESCE(section_stats.section_count, 0) = 0');
  }
  if (input.q) {
    conditions.push('(c.code LIKE :search OR c.name LIKE :search)');
    replacements.search = `%${input.q}%`;
  }
  const where = conditions.join(' AND ');
  const sortColumns: Record<string, string> = { courseCode: 'c.code', status: 'o.status' };
  const orderBy = input.order.map(([field, direction]) => `${sortColumns[field]} ${direction}`).join(', ');
  const [rows, countRows] = await Promise.all([
    sequelize.query<Row>(
      `${offeringSelect} WHERE ${where} ORDER BY ${orderBy}, o.id ASC LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total
       FROM course_offerings o
       JOIN courses c ON c.id = o.course_id
       ${sectionStatsJoin}
       WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT },
    ),
  ]);
  return { rows: rows.map(mapOffering), total: numberValue(countRows[0]?.total) };
}

export async function lookupOfferings(input: {
  termId?: number;
  status?: OfferingStatus;
  page: number;
  pageSize: number;
  offset: number;
}): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const conditions = ['1 = 1'];
  const replacements: Record<string, number | string> = { limit: input.pageSize, offset: input.offset };
  if (input.termId !== undefined) {
    conditions.push('o.semester_id = :termId');
    replacements.termId = input.termId;
  }
  if (input.status) {
    conditions.push(statusFilterCondition(input.status));
    if (input.status !== 'closed') replacements.status = databaseStatus[input.status];
  }
  const where = conditions.join(' AND ');
  const [rows, countRows] = await Promise.all([
    sequelize.query<Row>(
      `SELECT o.id, o.status, c.code AS courseCode, c.name AS courseTitle,
              sem.id AS termId, sem.name AS termName
       FROM course_offerings o
       JOIN courses c ON c.id = o.course_id
       JOIN semesters sem ON sem.id = o.semester_id
       WHERE ${where}
       ORDER BY c.code ASC, o.id ASC LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM course_offerings o WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT },
    ),
  ]);
  return {
    rows: rows.map((row) => ({
      id: numberValue(row.id),
      label: `${String(row.courseCode)} - ${String(row.courseTitle)} (${String(row.termName)})`,
      termId: numberValue(row.termId),
      status: apiStatus(row.status),
      ...(row.status === 'COMPLETED' ? { legacyStatus: 'COMPLETED' } : {}),
    })),
    total: numberValue(countRows[0]?.total),
  };
}

export async function getOffering(id: number): Promise<Record<string, unknown>> {
  const [row] = await sequelize.query<Row>(
    `${offeringSelect} WHERE o.id = :id LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  if (!row) throw new NotFoundError('Course offering not found');
  const sections = await sequelize.query<Row>(
    `SELECT s.id, s.section_code AS sectionCode, s.section_name AS sectionName,
            s.capacity, s.enrolled_count AS enrolledCount, s.status,
            EXISTS (
              SELECT 1 FROM section_instructors si
              WHERE si.section_id = s.id
                AND si.is_primary = 1
                AND si.status IN ('PLANNED', 'CONFIRMED')
            ) AS hasPrimaryInstructor
     FROM course_offering_sections s
     WHERE s.offering_id = :id
     ORDER BY s.section_code ASC, s.id ASC`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  return {
    ...mapOffering(row),
    sections: sections.map((section) => ({
      id: numberValue(section.id),
      sectionCode: section.sectionCode,
      sectionName: section.sectionName,
      capacity: numberValue(section.capacity),
      enrolledCount: numberValue(section.enrolledCount),
      status: String(section.status).toLowerCase(),
      hasPrimaryInstructor: truthy(section.hasPrimaryInstructor),
    })),
  };
}

function fieldError(field: string, message: string): { field: string; message: string } {
  return { field, message };
}

function assertTermCanCreate(status: unknown): void {
  if (['exams', 'grading', 'closed'].includes(String(status).toLowerCase())) {
    throw new HrError('Offerings cannot be created after the term enters exams, grading, or closed status', 422, [
      fieldError('termId', `Term status ${String(status)} does not allow new offerings`),
    ]);
  }
}

export async function createOffering(input: {
  courseId: number;
  termId: number;
  curriculumVersionId?: number | null;
  notes?: string | null;
}, actorId: number | null): Promise<Record<string, unknown>> {
  const id = await sequelize.transaction(async (transaction) => {
    const [course] = await sequelize.query<Row>(
      'SELECT id, department_id AS departmentId, is_active AS isActive, status FROM courses WHERE id = :id FOR UPDATE',
      { replacements: { id: input.courseId }, type: QueryTypes.SELECT, transaction },
    );
    if (!course) throw new NotFoundError('Course not found');
    const [term] = await sequelize.query<Row>(
      'SELECT id, status FROM semesters WHERE id = :id FOR UPDATE',
      { replacements: { id: input.termId }, type: QueryTypes.SELECT, transaction },
    );
    if (!term) throw new NotFoundError('Term not found');

    const issues: Array<{ field: string; message: string }> = [];
    if (!truthy(course.isActive) || course.status !== 'ACTIVE') {
      issues.push(fieldError('courseId', 'Course must be active'));
    }
    if (course.departmentId == null) {
      issues.push(fieldError('courseId', 'Course must have a department'));
    }
    if (['exams', 'grading', 'closed'].includes(String(term.status).toLowerCase())) {
      issues.push(fieldError('termId', `Term status ${String(term.status)} does not allow new offerings`));
    }

    let programId: number | null = null;
    let admissionSessionId: number | null = null;
    if (input.curriculumVersionId != null) {
      const [version] = await sequelize.query<Row>(
        `SELECT cv.id, cv.status, cv.effective_admission_session_id AS admissionSessionId,
                c.program_id AS programId, c.is_active AS curriculumIsActive
         FROM curriculum_versions cv
         JOIN curricula c ON c.id = cv.curriculum_id
         WHERE cv.id = :id
         FOR UPDATE`,
        { replacements: { id: input.curriculumVersionId }, type: QueryTypes.SELECT, transaction },
      );
      if (!version) throw new NotFoundError('Curriculum version not found');
      if (!truthy(version.curriculumIsActive) || !isUsableCurriculumVersionStatus(String(version.status))) {
        issues.push(fieldError('curriculumVersionId', 'Curriculum version must belong to an active curriculum and be approved or published'));
      } else {
        programId = numberValue(version.programId);
        admissionSessionId = version.admissionSessionId == null ? null : numberValue(version.admissionSessionId);
      }
    }
    if (issues.length) throw new HrError('Invalid course offering', 422, issues);

    const [existing] = await sequelize.query<Row>(
      `SELECT id FROM course_offerings
       WHERE course_id = :courseId AND semester_id = :termId AND offering_purpose = 'REGULAR'
       LIMIT 1 FOR UPDATE`,
      { replacements: { courseId: input.courseId, termId: input.termId }, type: QueryTypes.SELECT, transaction },
    );
    if (existing) {
      throw new HrError('This course already has a regular offering for the selected term', 409, [
        fieldError('courseId', 'A regular offering for this course and term already exists'),
      ]);
    }

    const offering = await CourseOffering.create({
      courseId: input.courseId,
      semesterId: input.termId,
      offeringPurpose: 'REGULAR',
      offeringDepartmentId: course.departmentId == null ? null : numberValue(course.departmentId),
      programId,
      curriculumVersionId: input.curriculumVersionId ?? null,
      admissionSessionId,
      status: 'PLANNED',
      notes: input.notes ?? null,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    await audit(actorId, 'COURSE_OFFERING_CREATED', 'CourseOffering', offering.id, {
      courseId: input.courseId,
      termId: input.termId,
      curriculumVersionId: input.curriculumVersionId ?? null,
    }, transaction);
    return offering.id;
  });
  return getOffering(id);
}

async function lockOffering(id: number, transaction: Transaction, lockSections: boolean): Promise<Row> {
  if (lockSections) {
    await sequelize.query(
      'SELECT id FROM course_offering_sections WHERE offering_id = :id ORDER BY id FOR UPDATE',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
  }
  const [offering] = await sequelize.query<Row>(
    'SELECT id, status, semester_id AS termId FROM course_offerings WHERE id = :id FOR UPDATE',
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  if (!offering) throw new NotFoundError('Course offering not found');
  return offering;
}

async function applyStatusTransition(
  id: number,
  offering: Row,
  nextStatus: OfferingStatus,
  actorId: number | null,
  transaction: Transaction,
): Promise<{ previousStatus: string; databaseStatus: string; cancelledSections: number }> {
  const previousStatus = String(offering.status);
  const nextDatabaseStatus = databaseStatus[nextStatus];
  if (previousStatus === nextDatabaseStatus) {
    throw new HrError(`Course offering is already ${nextStatus}`, 409);
  }
  if (previousStatus === 'COMPLETED' || previousStatus === 'CANCELLED') {
    throw new HrError(`A ${previousStatus.toLowerCase()} offering cannot change status`, 409);
  }

  if (nextStatus === 'draft') {
    throw new HrError('An offering cannot return to draft after it leaves draft status', 409);
  }

  if (nextStatus === 'open') {
    const [term] = await sequelize.query<Row>(
      'SELECT status FROM semesters WHERE id = :id',
      { replacements: { id: numberValue(offering.termId) }, type: QueryTypes.SELECT, transaction },
    );
    if (!term) throw new NotFoundError('Term not found');
    if (String(term.status).toLowerCase() === 'closed') {
      throw new HrError('An offering cannot be opened in a closed term', 409, [
        fieldError('termId', 'Term is closed'),
      ]);
    }
    const sections = await sequelize.query<Row>(
      `SELECT s.id, s.section_code AS sectionCode
       FROM course_offering_sections s
       WHERE s.offering_id = :id AND s.status <> 'CANCELLED'
       ORDER BY s.section_code, s.id`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!sections.length) {
      throw new HrError('At least one section is required before opening an offering', 422, [
        fieldError('sections', 'Create at least one non-cancelled section'),
      ]);
    }
    const missingPrimary = await sequelize.query<Row>(
      `SELECT s.id, s.section_code AS sectionCode
       FROM course_offering_sections s
       WHERE s.offering_id = :id AND s.status <> 'CANCELLED'
         AND NOT EXISTS (
           SELECT 1 FROM section_instructors si
           WHERE si.section_id = s.id
             AND si.is_primary = 1
             AND si.status IN ('PLANNED', 'CONFIRMED')
         )
       ORDER BY s.section_code, s.id`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (missingPrimary.length) {
      const sectionLabels = missingPrimary.map((section) => `${String(section.sectionCode)} (ID ${numberValue(section.id)})`);
      throw new HrError(`Assign a primary instructor to these sections before opening: ${sectionLabels.join(', ')}`, 422, [
        {
          field: 'sections',
          message: 'Every non-cancelled section must have a primary instructor',
          sections: missingPrimary.map((section) => ({ id: numberValue(section.id), sectionCode: section.sectionCode })),
        },
      ]);
    }
  }

  if (nextStatus === 'open' && previousStatus !== 'PLANNED') {
    throw new HrError('Only draft offerings can be opened', 409);
  }
  if (nextStatus === 'closed' && !['PLANNED', 'OPEN'].includes(previousStatus)) {
    throw new HrError('Only draft or open offerings can be closed', 409);
  }
  if (nextStatus === 'cancelled' && !['PLANNED', 'OPEN', 'CLOSED'].includes(previousStatus)) {
    throw new HrError('Only draft, open, or closed offerings can be cancelled', 409);
  }

  let cancelledSections = 0;
  if (nextStatus === 'cancelled') {
    const [enrollmentRow] = await sequelize.query<Row>(
      `SELECT COUNT(*) AS activeEnrollmentCount
       FROM student_course_registrations
       WHERE course_offering_id = :id AND status = 'REGISTERED'`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const activeEnrollmentCount = numberValue(enrollmentRow?.activeEnrollmentCount);
    if (activeEnrollmentCount > 0) {
      throw new HrError(`Offering has ${activeEnrollmentCount} active enrollment(s) and cannot be cancelled`, 409, [
        fieldError('activeEnrollmentCount', `There are ${activeEnrollmentCount} registered students`),
      ]);
    }
    const [sectionResult] = await sequelize.query(
      `UPDATE course_offering_sections SET status = 'CANCELLED', updated_at = NOW()
       WHERE offering_id = :id AND status <> 'CANCELLED'`,
      { replacements: { id }, type: QueryTypes.UPDATE, transaction },
    );
    cancelledSections = numberValue(sectionResult);
  }

  await sequelize.query(
    'UPDATE course_offerings SET status = :status, updated_by = :actorId, updated_at = NOW() WHERE id = :id',
    { replacements: { status: nextDatabaseStatus, actorId, id }, type: QueryTypes.UPDATE, transaction },
  );
  return { previousStatus, databaseStatus: nextDatabaseStatus, cancelledSections };
}

export async function transitionOffering(id: number, nextStatus: Exclude<OfferingStatus, 'draft'>, actorId: number | null): Promise<Record<string, unknown>> {
  await sequelize.transaction(async (transaction) => {
    const offering = await lockOffering(id, transaction, true);
    const change = await applyStatusTransition(id, offering, nextStatus, actorId, transaction);
    const action = nextStatus === 'open' ? 'COURSE_OFFERING_OPENED'
      : nextStatus === 'closed' ? 'COURSE_OFFERING_CLOSED'
        : 'COURSE_OFFERING_CANCELLED';
    await audit(actorId, action, 'CourseOffering', id, {
      fromStatus: change.previousStatus,
      toStatus: change.databaseStatus,
      cancelledSections: change.cancelledSections,
    }, transaction);
  });
  return getOffering(id);
}

export async function updateOffering(
  id: number,
  input: { notes?: string | null; status?: OfferingStatus },
  actorId: number | null,
): Promise<Record<string, unknown>> {
  await sequelize.transaction(async (transaction) => {
    const offering = await lockOffering(id, transaction, input.status !== undefined);
    if (offering.status === 'CANCELLED' || offering.status === 'COMPLETED') {
      throw new HrError('Cancelled or completed offerings cannot be modified', 409);
    }
    if (input.status && databaseStatus[input.status] === offering.status && input.notes === undefined) {
      throw new HrError('The offering already has the requested status', 422, [
        fieldError('status', 'Choose a different status or provide notes to update'),
      ]);
    }
    let transition: Awaited<ReturnType<typeof applyStatusTransition>> | undefined;
    if (input.status && databaseStatus[input.status] !== offering.status) {
      transition = await applyStatusTransition(id, offering, input.status, actorId, transaction);
    }
    if (input.notes !== undefined) {
      await sequelize.query(
        'UPDATE course_offerings SET notes = :notes, updated_by = :actorId, updated_at = NOW() WHERE id = :id',
        { replacements: { notes: input.notes, actorId, id }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await audit(actorId, 'COURSE_OFFERING_UPDATED', 'CourseOffering', id, {
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
      ...(transition ? { fromStatus: transition.previousStatus, toStatus: transition.databaseStatus } : {}),
      ...(transition?.cancelledSections ? { cancelledSections: transition.cancelledSections } : {}),
    }, transaction);
  });
  return getOffering(id);
}

export async function deleteOffering(id: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const offering = await lockOffering(id, transaction, true);
    const [sectionRow] = await sequelize.query<Row>(
      'SELECT COUNT(*) AS sectionCount FROM course_offering_sections WHERE offering_id = :id',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const [enrollmentRow] = await sequelize.query<Row>(
      `SELECT COUNT(*) AS activeEnrollmentCount
       FROM student_course_registrations
       WHERE course_offering_id = :id AND status = 'REGISTERED'`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    const sectionCount = numberValue(sectionRow?.sectionCount);
    const activeEnrollmentCount = numberValue(enrollmentRow?.activeEnrollmentCount);
    if (offering.status !== 'PLANNED' || sectionCount > 0) {
      throw new HrError('Only draft offerings with no sections can be deleted', 409, [
        fieldError('sectionCount', `${sectionCount} section(s) are linked to this offering`),
        fieldError('activeEnrollmentCount', `${activeEnrollmentCount} active enrollment(s) are linked to this offering`),
      ]);
    }
    await audit(actorId, 'COURSE_OFFERING_DELETED', 'CourseOffering', id, {
      sectionCount,
      activeEnrollmentCount,
    }, transaction);
    await sequelize.query('DELETE FROM course_offerings WHERE id = :id', {
      replacements: { id },
      type: QueryTypes.DELETE,
      transaction,
    });
  });
}

export async function generateFromCurriculum(input: {
  termId: number;
  curriculumId: number;
  semesterNumber: number;
  dryRun: boolean;
}, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const [term] = await sequelize.query<Row>(
      'SELECT id, status, start_date AS startDate FROM semesters WHERE id = :id FOR UPDATE',
      { replacements: { id: input.termId }, type: QueryTypes.SELECT, transaction },
    );
    if (!term) throw new NotFoundError('Term not found');
    assertTermCanCreate(term.status);

    const [curriculum] = await sequelize.query<Row>(
      'SELECT id, program_id AS programId, is_active AS isActive FROM curricula WHERE id = :id FOR UPDATE',
      { replacements: { id: input.curriculumId }, type: QueryTypes.SELECT, transaction },
    );
    if (!curriculum || !truthy(curriculum.isActive)) throw new NotFoundError('Active curriculum not found');

    const [version] = await sequelize.query<Row>(
      `SELECT id, version_number AS versionNumber, effective_admission_session_id AS admissionSessionId,
              status, effective_from AS effectiveFrom, effective_until AS effectiveUntil
       FROM curriculum_versions
       WHERE curriculum_id = :curriculumId
         AND status IN ('APPROVED', 'PUBLISHED')
         AND effective_from <= :termStart
         AND (effective_until IS NULL OR effective_until >= :termStart)
       ORDER BY CASE status WHEN 'PUBLISHED' THEN 0 ELSE 1 END,
                effective_from DESC, version_number DESC
       LIMIT 1 FOR UPDATE`,
      { replacements: { curriculumId: input.curriculumId, termStart: term.startDate }, type: QueryTypes.SELECT, transaction },
    );
    if (!version) {
      throw new HrError('No approved or published curriculum version is effective for this term', 422, [
        fieldError('curriculumId', 'Select a curriculum with a version effective on the term start date'),
      ]);
    }
    const [curriculumSemester] = await sequelize.query<Row>(
      `SELECT id FROM curriculum_semesters
       WHERE curriculum_version_id = :versionId AND semester_number = :semesterNumber`,
      { replacements: { versionId: numberValue(version.id), semesterNumber: input.semesterNumber }, type: QueryTypes.SELECT, transaction },
    );
    if (!curriculumSemester) throw new NotFoundError('Curriculum semester not found');

    const courses = await sequelize.query<Row>(
      `SELECT c.id AS courseId, c.code AS courseCode, c.name AS courseTitle,
              c.department_id AS departmentId, c.is_active AS isActive, c.status,
              cc.display_order AS displayOrder
       FROM curriculum_courses cc
       JOIN courses c ON c.id = cc.course_id
       WHERE cc.curriculum_semester_id = :semesterId
       ORDER BY cc.display_order ASC, c.code ASC`,
      { replacements: { semesterId: numberValue(curriculumSemester.id) }, type: QueryTypes.SELECT, transaction },
    );
    const existingOfferings = courses.length
      ? await sequelize.query<Row>(
        `SELECT id, course_id AS courseId FROM course_offerings
         WHERE semester_id = :termId AND offering_purpose = 'REGULAR'
           AND course_id IN (:courseIds)
         FOR UPDATE`,
        { replacements: { termId: input.termId, courseIds: courses.map((course) => numberValue(course.courseId)) }, type: QueryTypes.SELECT, transaction },
      )
      : [];
    const existingByCourse = new Map(existingOfferings.map((row) => [numberValue(row.courseId), numberValue(row.id)]));
    const created: Array<Record<string, unknown>> = [];
    const skipped: Array<Record<string, unknown>> = [];
    const failed: Array<Record<string, unknown>> = [];

    for (const course of courses) {
      const courseId = numberValue(course.courseId);
      const base = {
        courseId,
        courseCode: course.courseCode,
        courseTitle: course.courseTitle,
        status: 'draft',
      };
      if (!truthy(course.isActive) || course.status !== 'ACTIVE') {
        failed.push({ ...base, reason: 'course_inactive', message: 'Course is inactive or archived' });
        continue;
      }
      if (course.departmentId == null) {
        failed.push({ ...base, reason: 'course_department_missing', message: 'Course has no department' });
        continue;
      }
      const existingId = existingByCourse.get(courseId);
      if (existingId !== undefined) {
        skipped.push({ ...base, offeringId: existingId, reason: 'already_exists' });
        continue;
      }
      if (input.dryRun) {
        created.push({ id: null, ...base });
        continue;
      }
      const offering = await CourseOffering.create({
        courseId,
        semesterId: input.termId,
        offeringPurpose: 'REGULAR',
        offeringDepartmentId: course.departmentId == null ? null : numberValue(course.departmentId),
        programId: numberValue(curriculum.programId),
        curriculumVersionId: numberValue(version.id),
        admissionSessionId: version.admissionSessionId == null ? null : numberValue(version.admissionSessionId),
        status: 'PLANNED',
        notes: null,
        createdBy: actorId,
        updatedBy: actorId,
      }, { transaction });
      await audit(actorId, 'COURSE_OFFERING_CREATED_FROM_CURRICULUM', 'CourseOffering', offering.id, {
        courseId,
        termId: input.termId,
        curriculumId: input.curriculumId,
        curriculumVersionId: numberValue(version.id),
        semesterNumber: input.semesterNumber,
      }, transaction);
      created.push({ id: offering.id, ...base });
    }

    return {
      termId: input.termId,
      curriculumId: input.curriculumId,
      curriculumVersionId: numberValue(version.id),
      semesterNumber: input.semesterNumber,
      dryRun: input.dryRun,
      created,
      skipped,
      failed,
    };
  });
}
