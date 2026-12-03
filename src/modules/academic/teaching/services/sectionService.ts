import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { NotFoundError } from '../../../../lib/errors.js';
import { CourseOfferingSection } from '../../structure/models/academicStructure.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { HrError } from '../../../hr/index.js';

type Row = Record<string, unknown>;
export type SectionStatus = 'OPEN' | 'CLOSED' | 'CANCELLED';

const sectionSelect = `
  SELECT cos.id, cos.offering_id AS offeringId, cos.section_code AS sectionCode,
         cos.section_name AS sectionName, cos.capacity, cos.status,
         co.status AS offeringStatus, co.semester_id AS semesterId,
         co.program_id AS programmeId, co.course_id AS courseId,
         sem.code AS semesterCode, sem.name AS semesterName,
         sem.start_date AS semesterStartDate, c.code AS courseCode,
         c.name AS courseTitle, c.department_id AS departmentId,
         COALESCE(enrollment.enrolledCount, 0) AS enrolledCount,
         COALESCE(instructor_summary.instructorCount, 0) AS instructorCount,
         primary_employee.id AS instructorId,
         primary_employee.employee_number AS instructorEmployeeNumber,
         primary_employee.full_name AS instructorName,
         ar.id AS roomId, ar.code AS roomCode
  FROM course_offering_sections cos
  JOIN course_offerings co ON co.id = cos.offering_id
  JOIN semesters sem ON sem.id = co.semester_id
  JOIN courses c ON c.id = co.course_id
  LEFT JOIN (
    SELECT section_id, COUNT(*) AS enrolledCount
    FROM student_course_registrations
    WHERE status IN ('REGISTERED', 'COMPLETED')
    GROUP BY section_id
  ) enrollment ON enrollment.section_id = cos.id
  LEFT JOIN (
    SELECT section_id, COUNT(*) AS instructorCount,
           MIN(CASE WHEN is_primary = 1 THEN id END) AS primaryAssignmentId
    FROM section_instructors
    WHERE status IN ('PLANNED', 'CONFIRMED')
    GROUP BY section_id
  ) instructor_summary ON instructor_summary.section_id = cos.id
  LEFT JOIN section_instructors primary_assignment
    ON primary_assignment.id = instructor_summary.primaryAssignmentId
  LEFT JOIN hr_employees primary_employee ON primary_employee.id = primary_assignment.employee_id
  LEFT JOIN (
    SELECT si.section_id, MIN(ats.id) AS timetableSlotId
    FROM section_instructors si
    JOIN academic_timetable_slots ats ON ats.section_instructor_id = si.id
    WHERE si.status IN ('PLANNED', 'CONFIRMED') AND ats.status <> 'CANCELLED'
    GROUP BY si.section_id
  ) section_room ON section_room.section_id = cos.id
  LEFT JOIN academic_timetable_slots first_slot ON first_slot.id = section_room.timetableSlotId
  LEFT JOIN academic_rooms ar ON ar.id = first_slot.room_id
`;

const numberValue = (value: unknown): number => Number(value ?? 0);
const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1';

function mapSection(row: Row): Record<string, unknown> {
  const instructorId = row.instructorId == null ? null : numberValue(row.instructorId);
  return {
    id: numberValue(row.id),
    offeringId: numberValue(row.offeringId),
    sectionCode: row.sectionCode,
    sectionName: row.sectionName,
    capacity: numberValue(row.capacity),
    enrolledCount: numberValue(row.enrolledCount),
    status: row.status,
    offeringStatus: row.offeringStatus,
    semesterId: numberValue(row.semesterId),
    termId: numberValue(row.semesterId),
    semesterCode: row.semesterCode,
    semesterName: row.semesterName,
    semesterStartDate: row.semesterStartDate,
    programmeId: row.programmeId == null ? null : numberValue(row.programmeId),
    courseId: numberValue(row.courseId),
    courseCode: row.courseCode,
    courseTitle: row.courseTitle,
    departmentId: row.departmentId == null ? null : numberValue(row.departmentId),
    instructorCount: numberValue(row.instructorCount),
    hasPrimaryInstructor: instructorId !== null,
    instructor: instructorId === null ? null : {
      id: instructorId,
      employeeNumber: row.instructorEmployeeNumber,
      fullName: row.instructorName,
    },
    room: row.roomId == null ? null : {
      id: numberValue(row.roomId),
      code: row.roomCode,
    },
  };
}

export interface SectionListInput {
  page: number;
  pageSize: number;
  offset: number;
  q: string;
  order: Array<[string, 'ASC' | 'DESC']>;
  filters: {
    offeringId?: number;
    termId?: number;
    departmentId?: number;
    programId?: number;
    courseId?: number;
    status?: SectionStatus;
    hasInstructor?: boolean;
  };
}

export async function listSections(input: SectionListInput): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const conditions = ['1 = 1'];
  const replacements: Record<string, number | string> = { limit: input.pageSize, offset: input.offset };
  const { offeringId, termId, departmentId, programId, courseId, status, hasInstructor } = input.filters;
  if (offeringId !== undefined) {
    conditions.push('cos.offering_id = :offeringId');
    replacements.offeringId = offeringId;
  }
  if (termId !== undefined) {
    conditions.push('co.semester_id = :termId');
    replacements.termId = termId;
  }
  if (departmentId !== undefined) {
    conditions.push('c.department_id = :departmentId');
    replacements.departmentId = departmentId;
  }
  if (programId !== undefined) {
    conditions.push('co.program_id = :programId');
    replacements.programId = programId;
  }
  if (courseId !== undefined) {
    conditions.push('co.course_id = :courseId');
    replacements.courseId = courseId;
  }
  if (status) {
    conditions.push('cos.status = :status');
    replacements.status = status;
  }
  if (hasInstructor !== undefined) {
    conditions.push(hasInstructor
      ? "EXISTS (SELECT 1 FROM section_instructors si WHERE si.section_id = cos.id AND si.status IN ('PLANNED', 'CONFIRMED'))"
      : "NOT EXISTS (SELECT 1 FROM section_instructors si WHERE si.section_id = cos.id AND si.status IN ('PLANNED', 'CONFIRMED'))");
  }
  if (input.q) {
    conditions.push('(cos.section_code LIKE :search OR cos.section_name LIKE :search OR c.code LIKE :search OR c.name LIKE :search)');
    replacements.search = `%${input.q}%`;
  }
  const where = conditions.join(' AND ');
  const sortColumns: Record<string, string> = {
    semesterStartDate: 'sem.start_date',
    courseCode: 'c.code',
    sectionCode: 'cos.section_code',
    capacity: 'cos.capacity',
    status: 'cos.status',
  };
  const orderBy = input.order.map(([field, direction]) => `${sortColumns[field]} ${direction}`).join(', ');
  const [rows, countRows] = await Promise.all([
    sequelize.query<Row>(
      `${sectionSelect} WHERE ${where} ORDER BY ${orderBy}, cos.id ASC LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total
       FROM course_offering_sections cos
       JOIN course_offerings co ON co.id = cos.offering_id
       JOIN courses c ON c.id = co.course_id
       JOIN semesters sem ON sem.id = co.semester_id
       WHERE ${where}`,
      { replacements, type: QueryTypes.SELECT },
    ),
  ]);
  return { rows: rows.map(mapSection), total: numberValue(countRows[0]?.total) };
}

export async function getSection(id: number): Promise<Record<string, unknown>> {
  const [row] = await sequelize.query<Row>(
    `${sectionSelect} WHERE cos.id = :id LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  if (!row) throw new NotFoundError('Course offering section not found');
  return { ...mapSection(row), instructors: await listSectionInstructors(id) };
}

export async function listSectionInstructors(sectionId: number): Promise<Record<string, unknown>[]> {
  const [section] = await sequelize.query<{ id: number }>(
    'SELECT id FROM course_offering_sections WHERE id = :sectionId',
    { replacements: { sectionId }, type: QueryTypes.SELECT },
  );
  if (!section) throw new NotFoundError('Course offering section not found');
  const rows = await sequelize.query<Row>(
    `SELECT si.id, si.section_id AS sectionId, si.employee_id AS employeeId,
            he.employee_number AS employeeNumber, he.full_name AS fullName,
            si.role, si.is_primary AS isPrimary, si.credit_share AS creditShare,
            si.contact_hours_per_week AS contactHoursPerWeek, si.status,
            si.start_date AS startDate, si.end_date AS endDate,
            si.override_reason AS overrideReason, si.created_at AS createdAt
     FROM section_instructors si
     JOIN hr_employees he ON he.id = si.employee_id
     WHERE si.section_id = :sectionId
     ORDER BY si.is_primary DESC, si.start_date DESC, si.id DESC`,
    { replacements: { sectionId }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: numberValue(row.id),
    sectionId: numberValue(row.sectionId),
    employeeId: numberValue(row.employeeId),
    employeeNumber: row.employeeNumber,
    fullName: row.fullName,
    role: row.role,
    isPrimary: truthy(row.isPrimary),
    creditShare: numberValue(row.creditShare),
    contactHoursPerWeek: row.contactHoursPerWeek == null ? null : numberValue(row.contactHoursPerWeek),
    status: row.status,
    startDate: row.startDate,
    endDate: row.endDate,
    overrideReason: row.overrideReason,
    createdAt: row.createdAt,
  }));
}

export async function createSection(input: {
  offeringId: number;
  sectionCode: string;
  sectionName?: string;
  capacity: number;
}, actorUserId: number | null): Promise<Record<string, unknown>> {
  const id = await sequelize.transaction(async (transaction) => {
    const [offering] = await sequelize.query<Row>(
      'SELECT id, status, maximum_sections AS maximumSections FROM course_offerings WHERE id = :id FOR UPDATE',
      { replacements: { id: input.offeringId }, type: QueryTypes.SELECT, transaction },
    );
    if (!offering) throw new NotFoundError('Course offering not found');
    if (offering.status !== 'PLANNED') {
      throw new HrError('Sections can only be added to a draft offering', 409);
    }

    const [countRow] = await sequelize.query<Row>(
      "SELECT COUNT(*) AS count FROM course_offering_sections WHERE offering_id = :offeringId AND status <> 'CANCELLED'",
      { replacements: { offeringId: input.offeringId }, type: QueryTypes.SELECT, transaction },
    );
    if (offering.maximumSections != null && numberValue(countRow?.count) >= numberValue(offering.maximumSections)) {
      throw new HrError(`The offering is limited to ${numberValue(offering.maximumSections)} sections`, 409);
    }
    const [duplicate] = await sequelize.query<Row>(
      'SELECT id FROM course_offering_sections WHERE offering_id = :offeringId AND section_code = :sectionCode LIMIT 1 FOR UPDATE',
      { replacements: { offeringId: input.offeringId, sectionCode: input.sectionCode }, type: QueryTypes.SELECT, transaction },
    );
    if (duplicate) throw new HrError('Section code already exists for this offering', 409);

    const section = await CourseOfferingSection.create({
      offeringId: input.offeringId,
      sectionCode: input.sectionCode,
      sectionName: input.sectionName ?? `Section ${input.sectionCode}`,
      capacity: input.capacity,
      status: 'OPEN',
    }, { transaction });
    await audit(actorUserId, 'COURSE_OFFERING_SECTION_CREATED', 'CourseOfferingSection', section.id, {
      offeringId: input.offeringId,
      sectionCode: input.sectionCode,
    }, transaction);
    return section.id;
  });
  return getSection(id);
}

export async function updateSection(
  id: number,
  input: { sectionCode?: string; sectionName?: string; capacity?: number },
  actorUserId: number | null,
): Promise<Record<string, unknown>> {
  await sequelize.transaction(async (transaction) => {
    const [section] = await sequelize.query<Row>(
      `SELECT cos.id, cos.offering_id AS offeringId, cos.section_code AS sectionCode,
              cos.status, co.status AS offeringStatus
       FROM course_offering_sections cos
       JOIN course_offerings co ON co.id = cos.offering_id
       WHERE cos.id = :id FOR UPDATE`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!section) throw new NotFoundError('Course offering section not found');
    if (section.offeringStatus !== 'PLANNED' || section.status !== 'OPEN') {
      throw new HrError('Only open sections of draft offerings can be edited', 409);
    }

    if (input.sectionCode && input.sectionCode !== section.sectionCode) {
      const [duplicate] = await sequelize.query<Row>(
        'SELECT id FROM course_offering_sections WHERE offering_id = :offeringId AND section_code = :sectionCode AND id <> :id LIMIT 1 FOR UPDATE',
        { replacements: { offeringId: numberValue(section.offeringId), sectionCode: input.sectionCode, id }, type: QueryTypes.SELECT, transaction },
      );
      if (duplicate) throw new HrError('Section code already exists for this offering', 409);
    }
    if (input.capacity !== undefined) {
      const [enrollment] = await sequelize.query<Row>(
        `SELECT COUNT(*) AS count FROM student_course_registrations
         WHERE section_id = :id AND status IN ('REGISTERED', 'COMPLETED')`,
        { replacements: { id }, type: QueryTypes.SELECT, transaction },
      );
      if (input.capacity < numberValue(enrollment?.count)) {
        throw new HrError(`Section capacity cannot be below current enrollment (${numberValue(enrollment?.count)})`, 409);
      }
    }
    await CourseOfferingSection.update(input, { where: { id }, transaction });
    await audit(actorUserId, 'COURSE_OFFERING_SECTION_UPDATED', 'CourseOfferingSection', id, input, transaction);
  });
  return getSection(id);
}

async function lockSection(id: number, transaction: Transaction): Promise<Row> {
  const [section] = await sequelize.query<Row>(
    `SELECT cos.id, cos.offering_id AS offeringId, cos.status,
            co.status AS offeringStatus
     FROM course_offering_sections cos
     JOIN course_offerings co ON co.id = cos.offering_id
     WHERE cos.id = :id FOR UPDATE`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  if (!section) throw new NotFoundError('Course offering section not found');
  return section;
}

export async function transitionSection(
  id: number,
  nextStatus: Exclude<SectionStatus, 'OPEN'>,
  actorUserId: number | null,
): Promise<Record<string, unknown>> {
  await sequelize.transaction(async (transaction) => {
    const section = await lockSection(id, transaction);
    const allowed: Record<string, SectionStatus[]> = {
      OPEN: ['CLOSED', 'CANCELLED'],
      CLOSED: ['CANCELLED'],
      CANCELLED: [],
    };
    if (!(allowed[String(section.status)] ?? []).includes(nextStatus)) {
      throw new HrError(`Invalid section status transition from ${String(section.status)} to ${nextStatus}`, 409);
    }

    if (nextStatus === 'CANCELLED') {
      const [enrollment] = await sequelize.query<Row>(
        "SELECT COUNT(*) AS count FROM student_course_registrations WHERE section_id = :id AND status = 'REGISTERED'",
        { replacements: { id }, type: QueryTypes.SELECT, transaction },
      );
      if (numberValue(enrollment?.count) > 0) {
        throw new HrError('A section with registered students cannot be cancelled', 409, [
          { field: 'registeredCount', message: `${numberValue(enrollment?.count)} student(s) are registered` },
        ]);
      }
      await sequelize.query(
        `UPDATE academic_timetable_slots ats
         JOIN section_instructors si ON si.id = ats.section_instructor_id
         SET ats.status = 'CANCELLED', ats.updated_at = NOW()
         WHERE si.section_id = :id AND ats.status <> 'CANCELLED'`,
        { replacements: { id }, type: QueryTypes.UPDATE, transaction },
      );
      await sequelize.query(
        "UPDATE section_instructors SET status = 'CANCELLED', updated_at = NOW() WHERE section_id = :id AND status IN ('PLANNED', 'CONFIRMED')",
        { replacements: { id }, type: QueryTypes.UPDATE, transaction },
      );
    }

    await CourseOfferingSection.update({ status: nextStatus }, { where: { id }, transaction });
    await audit(actorUserId, `COURSE_OFFERING_SECTION_${nextStatus}`, 'CourseOfferingSection', id, {
      fromStatus: section.status,
      toStatus: nextStatus,
    }, transaction);
  });
  return getSection(id);
}

export async function deleteSection(id: number, actorUserId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const section = await lockSection(id, transaction);
    if (section.offeringStatus !== 'PLANNED') {
      throw new HrError('Sections of an open offering cannot be deleted; cancel them instead', 409);
    }
    const [linkedRows] = await sequelize.query<Row>(
      `SELECT
         (SELECT COUNT(*) FROM student_course_registrations
          WHERE section_id = :id AND status IN ('REGISTERED', 'COMPLETED')) AS enrollmentCount,
         (SELECT COUNT(*) FROM section_instructors
          WHERE section_id = :id AND status IN ('PLANNED', 'CONFIRMED')) AS instructorCount`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (numberValue(linkedRows?.enrollmentCount) > 0 || numberValue(linkedRows?.instructorCount) > 0) {
      throw new HrError('A section with enrollments or active instructor assignments cannot be deleted', 409, [
        { field: 'enrollmentCount', message: `${numberValue(linkedRows?.enrollmentCount)} enrollment(s) are linked` },
        { field: 'instructorCount', message: `${numberValue(linkedRows?.instructorCount)} active instructor assignment(s) are linked` },
      ]);
    }
    const [timetableRow] = await sequelize.query<Row>(
      `SELECT COUNT(*) AS count
       FROM academic_timetable_slots ats
       JOIN section_instructors si ON si.id = ats.section_instructor_id
       WHERE si.section_id = :id AND ats.status <> 'CANCELLED'`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (numberValue(timetableRow?.count) > 0) {
      throw new HrError('A section with active timetable slots cannot be deleted', 409);
    }
    await CourseOfferingSection.destroy({ where: { id }, transaction });
    await audit(actorUserId, 'COURSE_OFFERING_SECTION_DELETED', 'CourseOfferingSection', id, {
      offeringId: numberValue(section.offeringId),
    }, transaction);
  });
}
