import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import { getAcademicStanding, getSectionTimetableSlots, getServerNow, resolveCreditLimits, resolveWindowStatus, slotsOverlap } from './courseRegistration/eligibilityService.js';
import { checkCreditHourLoad } from './courseRegistration/overloadEngine.js';
import { checkPrerequisitesAndCorequisites } from './courseRegistration/prerequisiteEngine.js';
import { getFeeClearanceReadOnly } from './finance/clearanceService.js';
import { audit } from './admission/auditLog.js';
import { dropStudentCourse, registerStudentForCourse } from './courseRegistration/registrationService.js';
import { resolveRegistrationWindowForStudent } from './registrationWindowService.js';

export type AddDropStatus = 'pending_advisor' | 'advisor_approved' | 'approved' | 'rejected' | 'cancelled';
export type AddDropAction = 'add' | 'drop' | 'withdraw' | 'swap';

export const addDropCreateSchema = z.object({
  studentId: z.coerce.number().int().positive().optional(),
  termId: z.coerce.number().int().positive().optional(),
  action: z.enum(['add', 'drop', 'withdraw', 'swap']),
  sectionId: z.coerce.number().int().positive(),
  swapFromSectionId: z.coerce.number().int().positive().nullable().optional(),
  enrollmentId: z.coerce.number().int().positive().nullable().optional(),
  reason: z.string().trim().min(1).max(2000),
}).strict();

export const advisorAssignmentCreateSchema = z.object({
  advisorEmployeeId: z.coerce.number().int().positive(),
  studentId: z.coerce.number().int().positive().nullable().optional(),
  batchId: z.coerce.number().int().positive().nullable().optional(),
  effectiveFrom: z.string().date().nullable().optional(),
  effectiveTo: z.string().date().nullable().optional(),
  isActive: z.boolean().optional(),
}).strict().superRefine((value, context) => {
  if ((value.studentId == null) === (value.batchId == null)) {
    context.addIssue({ code: 'custom', path: ['studentId'], message: 'Provide exactly one of studentId or batchId' });
  }
  if (value.effectiveFrom && value.effectiveTo && value.effectiveFrom > value.effectiveTo) {
    context.addIssue({ code: 'custom', path: ['effectiveTo'], message: 'effectiveTo must be on or after effectiveFrom' });
  }
});

export const assignmentUpdateSchema = z.object({
  advisorEmployeeId: z.coerce.number().int().positive().optional(),
  effectiveFrom: z.string().date().nullable().optional(),
  effectiveTo: z.string().date().nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

type Row = Record<string, unknown>;
function n(value: unknown): number {
  return Number(value ?? 0);
}

function isDatabaseTrue(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function statusDto(status: unknown): AddDropStatus {
  const value = String(status ?? '').toUpperCase();
  if (value === 'PENDING_ADVISOR' || value === 'PENDING') return 'pending_advisor';
  if (value === 'ADVISOR_APPROVED') return 'advisor_approved';
  if (value === 'APPROVED') return 'approved';
  if (value === 'REJECTED') return 'rejected';
  return 'cancelled';
}

function actionDto(action: unknown): AddDropAction {
  return String(action).toLowerCase() as AddDropAction;
}

async function advisorForStudent(studentId: number, date = new Date().toISOString().slice(0, 10), transaction?: Transaction): Promise<Row | null> {
  const student = await sequelize.query<Row>(
    'SELECT cohort_id FROM student_admission_records WHERE student_user_id = :studentId LIMIT 1',
    { replacements: { studentId }, type: QueryTypes.SELECT, transaction },
  );
  const batchId = student[0]?.cohort_id == null ? null : n(student[0].cohort_id);
  const studentAssignments = batchId
    ? await sequelize.query<Row>(
      `SELECT aaa.*, he.full_name, he.employee_number
       FROM academic_advisor_assignments aaa
       JOIN hr_employees he ON he.id = aaa.employee_id
       WHERE aaa.student_id = :studentId AND aaa.active = 1
         AND (aaa.effective_from IS NULL OR aaa.effective_from <= :date)
         AND (aaa.effective_to IS NULL OR aaa.effective_to >= :date)
       ORDER BY aaa.effective_from DESC, aaa.id DESC LIMIT 1`,
      { replacements: { studentId, date }, type: QueryTypes.SELECT, transaction },
    )
    : [];
  if (studentAssignments.length) return studentAssignments[0];

  if (batchId) {
    const batchAssignments = await sequelize.query<Row>(
      `SELECT aaa.*, he.full_name, he.employee_number
       FROM academic_advisor_assignments aaa
       JOIN hr_employees he ON he.id = aaa.employee_id
       WHERE aaa.batch_id = :batchId AND aaa.active = 1
         AND (aaa.effective_from IS NULL OR aaa.effective_from <= :date)
         AND (aaa.effective_to IS NULL OR aaa.effective_to >= :date)
       ORDER BY aaa.effective_from DESC, aaa.id DESC LIMIT 1`,
      { replacements: { batchId, date }, type: QueryTypes.SELECT, transaction },
    );
    if (batchAssignments.length) return batchAssignments[0];
  }

  if (batchId) {
    const batchDefault = await sequelize.query<Row>(
      `SELECT pc.default_advisor_employee_id AS employee_id, he.full_name, he.employee_number
       FROM programme_cohorts pc
       JOIN hr_employees he ON he.id = pc.default_advisor_employee_id
       WHERE pc.id = :batchId LIMIT 1`,
      { replacements: { batchId }, type: QueryTypes.SELECT, transaction },
    );
    if (batchDefault.length) return batchDefault[0];
  }
  return null;
}

export async function resolveAdvisor(studentId: number, date?: string, transaction?: Transaction): Promise<Row | null> {
  return advisorForStudent(studentId, date, transaction);
}

async function requestBaseRow(id: number, transaction?: Transaction): Promise<Row | null> {
  const rows = await sequelize.query<Row>(
    `SELECT r.*, u.name AS student_name, u.phone AS student_phone,
            sec.section_code, sec.capacity, sec.enrolled_count,
            sec.status AS section_status,
            o.status AS offering_status, o.course_id, c.code AS course_code, c.name AS course_name,
            c.credit_hours AS course_credits,
            o.semester_id, sem.name AS term_name, sem.term_type
     FROM academic_add_drop_requests r
     JOIN users u ON u.id = r.student_id
     JOIN course_offering_sections sec ON sec.id = r.section_id
     JOIN course_offerings o ON o.id = sec.offering_id
     JOIN courses c ON c.id = o.course_id
     LEFT JOIN semesters sem ON sem.id = r.term_id
     WHERE r.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return rows[0] ?? null;
}

type RuleCheck = { rule: string; code: string; passed: boolean; message: string; blocking: boolean };
type RegistrationRuleRow = {
  id: number;
  course_id: number;
  section_id: number;
  semester_id: number;
  credits: number;
  grade: string | null;
  status: string;
  is_passing: number | boolean;
};

function ruleCheck(rule: string, passed: boolean, message: string, blocking = true): RuleCheck {
  return {
    rule,
    code: rule === 'SECTION_OPEN' ? 'WINDOW' : rule,
    passed,
    message,
    blocking,
  };
}

function notApplicable(rule: string): RuleCheck {
  return ruleCheck(rule, true, 'Not applicable to this request action', false);
}

async function addDropRuleChecks(row: Row, transaction?: Transaction): Promise<{
  checks: RuleCheck[];
  registeredCount: number;
}> {
  const studentId = n(row.student_id);
  const sectionId = n(row.section_id);
  const semesterId = n(row.term_id ?? row.semester_id);
  const courseId = n(row.course_id);
  const action = String(row.action ?? '').toUpperCase();
  const isAdd = action === 'ADD' || action === 'SWAP';

  const [registeredRows, capacityRows] = await Promise.all([
    sequelize.query<RegistrationRuleRow>(
      `SELECT id, course_id, section_id, semester_id, credits, grade, status, is_passing
       FROM student_course_registrations WHERE student_user_id = :studentId`,
      { replacements: { studentId }, type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query<{ registered_count: number }>(
      `SELECT COUNT(*) AS registered_count FROM student_course_registrations
       WHERE section_id = :sectionId AND status = 'REGISTERED'`,
      { replacements: { sectionId }, type: QueryTypes.SELECT, transaction },
    ),
  ]);
  const registeredCount = n(capacityRows[0]?.registered_count);
  const seatAvailable = n(row.capacity) - registeredCount;
  const sectionOpen = row.section_status === 'OPEN' && row.offering_status === 'OPEN';
  const checks: RuleCheck[] = [
    isAdd
      ? ruleCheck('SECTION_OPEN', sectionOpen, sectionOpen ? 'Section and course offering are open' : 'Section or course offering is not open')
      : notApplicable('SECTION_OPEN'),
    isAdd
      ? ruleCheck('SECTION_CAPACITY', seatAvailable > 0, seatAvailable > 0 ? `${seatAvailable} seat(s) available` : 'Section is full')
      : notApplicable('SECTION_CAPACITY'),
  ];

  if (!isAdd) {
    const activeRegistration = registeredRows.find((registration) =>
      n(registration.id) === n(row.enrollment_id) &&
      n(registration.section_id) === sectionId &&
      registration.status === 'REGISTERED',
    );
    checks.push(ruleCheck(
      'ENROLLMENT',
      Boolean(activeRegistration),
      activeRegistration ? 'The requested course registration is active' : 'An active registration for this section was not found',
    ));
    const activeTermRegistrations = registeredRows.filter((registration) =>
      registration.status === 'REGISTERED' && n(registration.semester_id) === semesterId,
    );
    const resolvedWindow = await resolveRegistrationWindowForStudent(
      studentId,
      semesterId,
      await getServerNow(transaction),
      transaction,
    );
    const minimumCredits = resolvedWindow?.effectiveMinCreditHours == null
      ? 9
      : Number(resolvedWindow.effectiveMinCreditHours);
    const remainingCredits = activeTermRegistrations.reduce((sum, registration) =>
      sum + (n(registration.id) === n(row.enrollment_id) ? 0 : n(registration.credits)), 0);
    checks.push(ruleCheck(
      'MINIMUM_CREDIT_LOAD',
      Boolean(activeRegistration) && remainingCredits >= minimumCredits,
      activeRegistration
        ? `After this drop, ${remainingCredits} credit(s) remain; the minimum is ${minimumCredits}`
        : 'Minimum load cannot be evaluated because the requested enrollment is not active',
    ));
    const windows = await resolveWindowStatus(semesterId, transaction);
    const dropWindowOpen = windows.addDropOpen || windows.registrationOpen;
    checks.push(ruleCheck(
      'DROP_WINDOW',
      dropWindowOpen,
      dropWindowOpen ? 'The request is within the drop window' : 'The deadline has passed; approval will be treated as a withdrawal',
      false,
    ));
    checks.push(
      notApplicable('PREREQUISITE'),
      notApplicable('TIMETABLE'),
      notApplicable('CREDIT_LOAD'),
      notApplicable('FEE_CLEARANCE'),
      notApplicable('ACADEMIC_STANDING'),
    );
    return { checks, registeredCount };
  }

  const registrationWindow = await resolveRegistrationWindowForStudent(
    studentId,
    semesterId,
    await getServerNow(transaction),
    transaction,
  );
  checks.push(ruleCheck(
    'REGISTRATION_WINDOW',
    Boolean(registrationWindow),
    registrationWindow ? 'An active registration window applies to this student' : 'No open registration window applies to this student, program, or batch',
  ));

  const [relationRows, corequisiteRows, equivalencyRows, admissionRows, standing] = await Promise.all([
    sequelize.query<Row>(
      `SELECT cp.course_id, cp.prerequisite_course_id, cp.relation_type,
              cp.minimum_grade, cp.is_mandatory, c.code AS prerequisite_code,
              c.name AS prerequisite_name
       FROM course_prerequisites cp
       LEFT JOIN courses c ON c.id = cp.prerequisite_course_id
       WHERE cp.course_id = :courseId AND cp.is_active = 1`,
      { replacements: { courseId }, type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query<Row>(
      `SELECT cc.course_id, cc.corequisite_course_id, cc.is_mandatory,
              c.code AS corequisite_code, c.name AS corequisite_name
       FROM course_corequisites cc
       LEFT JOIN courses c ON c.id = cc.corequisite_course_id
       WHERE cc.course_id = :courseId`,
      { replacements: { courseId }, type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query<Row>(
      'SELECT course_id, equivalent_course_id, equivalency_type FROM course_equivalencies',
      { type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query<Row>(
      'SELECT degree_id FROM student_admission_records WHERE student_user_id = :studentId LIMIT 1',
      { replacements: { studentId }, type: QueryTypes.SELECT, transaction },
    ),
    getAcademicStanding(studentId, transaction),
  ]);

  const passedRows = registeredRows.filter((registration) =>
    registration.status === 'COMPLETED' && isDatabaseTrue(registration.is_passing),
  );
  const passedCourseIds = new Set(passedRows.map((registration) => n(registration.course_id)));
  const passedCourseGrades = new Map<number, string>(
    passedRows.filter((registration) => registration.grade != null)
      .map((registration) => [n(registration.course_id), String(registration.grade)]),
  );
  const concurrentRows = registeredRows.filter((registration) =>
    registration.status === 'REGISTERED' && n(registration.semester_id) === semesterId,
  );
  const concurrentCourseIds = new Set(concurrentRows.map((registration) => n(registration.course_id)));
  const prerequisites = relationRows
    .filter((relation) => relation.relation_type === 'PREREQUISITE')
    .map((relation) => ({
      courseId: n(relation.course_id),
      prerequisiteCourseId: n(relation.prerequisite_course_id),
      minimumGrade: relation.minimum_grade == null ? null : String(relation.minimum_grade),
      isMandatory: isDatabaseTrue(relation.is_mandatory),
      prereqCode: relation.prerequisite_code == null ? undefined : String(relation.prerequisite_code),
      prereqName: relation.prerequisite_name == null ? undefined : String(relation.prerequisite_name),
    }));
  const corequisites = [
    ...relationRows
      .filter((relation) => relation.relation_type === 'COREQUISITE')
      .map((relation) => ({
        courseId: n(relation.course_id),
        corequisiteCourseId: n(relation.prerequisite_course_id),
        isMandatory: isDatabaseTrue(relation.is_mandatory),
        coreqCode: relation.prerequisite_code == null ? undefined : String(relation.prerequisite_code),
        coreqName: relation.prerequisite_name == null ? undefined : String(relation.prerequisite_name),
      })),
    ...corequisiteRows.map((relation) => ({
      courseId: n(relation.course_id),
      corequisiteCourseId: n(relation.corequisite_course_id),
      isMandatory: isDatabaseTrue(relation.is_mandatory),
      coreqCode: relation.corequisite_code == null ? undefined : String(relation.corequisite_code),
      coreqName: relation.corequisite_name == null ? undefined : String(relation.corequisite_name),
    })),
  ];
  const equivalencies = equivalencyRows.map((equivalency) => ({
    courseId: n(equivalency.course_id),
    equivalentCourseId: n(equivalency.equivalent_course_id),
    equivalencyType: String(equivalency.equivalency_type),
  }));
  const prereqResult = checkPrerequisitesAndCorequisites({
    courseId,
    passedCourseIds,
    passedCourseGrades,
    concurrentCourseIds,
    prerequisites,
    corequisites,
    equivalencies,
  });
  const antiRequisites = relationRows.filter((relation) =>
    relation.relation_type === 'ANTIREQUISITE' &&
    (passedCourseIds.has(n(relation.prerequisite_course_id)) || concurrentCourseIds.has(n(relation.prerequisite_course_id))),
  );
  const prerequisiteBlockers = [
    ...prereqResult.blockers,
    ...antiRequisites.map((relation) => `Antirequisite course ${n(relation.prerequisite_course_id)} is already held or registered.`),
  ];
  checks.push(ruleCheck(
    'PREREQUISITE',
    prerequisiteBlockers.length === 0,
    prerequisiteBlockers.length ? prerequisiteBlockers.join(' ') : 'Prerequisite and corequisite requirements are satisfied',
  ));

  const sourceSectionId = row.swap_from_section_id == null ? null : n(row.swap_from_section_id);
  const currentSectionIds = [...new Set(concurrentRows
    .map((registration) => n(registration.section_id))
    .filter((id) => id !== sectionId && id !== sourceSectionId))];
  const [candidateSlots, existingSlots] = await Promise.all([
    getSectionTimetableSlots([sectionId], transaction),
    getSectionTimetableSlots(currentSectionIds, transaction),
  ]);
  const conflictingSlot = candidateSlots.find((candidate) =>
    existingSlots.some((existing) => slotsOverlap(candidate, existing)),
  );
  checks.push(ruleCheck(
    'TIMETABLE',
    !conflictingSlot,
    conflictingSlot
      ? `Timetable conflict on ${conflictingSlot.dayOfWeek} (${conflictingSlot.startTime} - ${conflictingSlot.endTime}).`
      : 'No timetable clash with current registrations',
  ));

  const sourceCredits = sourceSectionId == null
    ? 0
    : concurrentRows.find((registration) => n(registration.section_id) === sourceSectionId)?.credits ?? 0;
  const currentCredits = concurrentRows.reduce((sum, registration) => sum + n(registration.credits), 0) - n(sourceCredits);
  const degreeId = admissionRows[0]?.degree_id == null ? null : n(admissionRows[0].degree_id);
  const limits = await resolveCreditLimits(degreeId, standing, transaction);
  const load = checkCreditHourLoad({
    currentRegisteredCredits: currentCredits,
    newCourseCredits: row.course_credits == null ? 3 : n(row.course_credits),
    termType: String(row.term_type).toUpperCase() === 'SUMMER' ? 'SUMMER' : 'REGULAR',
    maxRegularCredits: limits.max,
    maxOverloadCredits: limits.overloadMax,
    maxSummerCredits: limits.summerMax,
  });
  checks.push(ruleCheck(
    'CREDIT_LOAD',
    load.allowed,
    load.allowed ? `Projected load is ${load.totalCredits} credit(s)` : load.reason ?? 'Credit load limit exceeded',
  ));

  const clearance = await getFeeClearanceReadOnly(studentId, semesterId, transaction);
  checks.push(ruleCheck(
    'FEE_CLEARANCE',
    clearance.cleared,
    clearance.cleared
      ? 'Student has fee clearance'
      : `Fee clearance required (due: ${clearance.dueAmount}, overdue challans: ${clearance.overdueChallans}).`,
  ));
  checks.push(ruleCheck(
    'ACADEMIC_STANDING',
    standing !== 'SUSPENDED',
    standing === 'SUSPENDED' ? 'Student is academically suspended' : `Academic standing is ${standing}`,
  ));

  return { checks, registeredCount };
}

export async function detailForRequest(id: number, transaction?: Transaction): Promise<Row> {
  const row = await requestBaseRow(id, transaction);
  if (!row) throw new NotFoundError('Add/drop request not found');
  const { checks, registeredCount } = await addDropRuleChecks(row, transaction);
  const seatAvailable = n(row.capacity) - registeredCount;
  const advisor = row.advisor_employee_id
    ? await sequelize.query<Row>('SELECT id, employee_number, full_name AS name FROM hr_employees WHERE id = :id', { replacements: { id: n(row.advisor_employee_id) }, type: QueryTypes.SELECT, transaction })
    : [];
  return {
    id: n(row.id),
    student: { id: n(row.student_id), name: row.student_name },
    term: row.term_id == null ? null : { id: n(row.term_id), name: row.term_name },
    action: actionDto(row.action),
    section: {
      id: n(row.section_id),
      code: row.section_code,
      capacity: n(row.capacity),
      enrolled: registeredCount,
      available: seatAvailable,
      status: row.section_status,
    },
    swapFromSectionId: row.swap_from_section_id == null ? null : n(row.swap_from_section_id),
    course: { id: n(row.course_id), code: row.course_code, name: row.course_name },
    reason: row.reason,
    status: statusDto(row.status),
    noAdvisor: Boolean(row.no_advisor),
    advisor: advisor[0] ? { id: n(advisor[0].id), name: advisor[0].name, employeeNumber: advisor[0].employee_number } : null,
    advisorDecision: {
      decidedBy: row.advisor_decided_by == null ? null : n(row.advisor_decided_by),
      decidedAt: row.advisor_decided_at,
      note: row.advisor_decision_note,
    },
    adminDecision: {
      decidedBy: row.admin_decided_by == null ? null : n(row.admin_decided_by),
      decidedAt: row.admin_decided_at,
      note: row.decision_note,
    },
    seatAvailability: { capacity: n(row.capacity), enrolled: registeredCount, available: seatAvailable },
    ruleChecks: checks,
  };
}

export async function createAddDropRequestV2(
  data: z.infer<typeof addDropCreateSchema>,
  actorId: number,
  _isAdmin: boolean,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const studentId = data.studentId ?? actorId;
    const section = await sequelize.query<Row>(
      'SELECT id, offering_id FROM course_offering_sections WHERE id = :sectionId',
      { replacements: { sectionId: data.sectionId }, type: QueryTypes.SELECT, transaction },
    );
    if (!section.length) throw new NotFoundError('Section not found');
    const termId = data.termId ?? await sequelize.query<Row>(
      'SELECT semester_id AS id FROM course_offerings WHERE id = :offeringId',
      { replacements: { offeringId: n(section[0].offering_id) }, type: QueryTypes.SELECT, transaction },
    ).then((rows) => rows[0]?.id as number | undefined);
    const advisor = await advisorForStudent(studentId, undefined, transaction);
    const status = advisor ? 'PENDING_ADVISOR' : 'PENDING_ADVISOR';
    const [id] = await sequelize.query(
      `INSERT INTO academic_add_drop_requests
       (student_id, term_id, section_id, swap_from_section_id, enrollment_id, action,
        reason, status, advisor_employee_id, no_advisor, created_at, updated_at)
       VALUES (:studentId, :termId, :sectionId, :swapFromSectionId, :enrollmentId, :action,
               :reason, :status, :advisorEmployeeId, :noAdvisor, NOW(), NOW())`,
      { replacements: {
        studentId,
        termId: termId ?? null,
        sectionId: data.sectionId,
        swapFromSectionId: data.swapFromSectionId ?? null,
        enrollmentId: data.enrollmentId ?? null,
        action: data.action.toUpperCase(),
        reason: data.reason,
        status,
        advisorEmployeeId: advisor ? n(advisor.employee_id) : null,
        noAdvisor: advisor ? 0 : 1,
      }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'ADD_DROP_REQUEST_CREATED', 'AcademicAddDropRequest', id, { studentId, ...data, noAdvisor: !advisor }, transaction);
    return detailForRequest(n(id), transaction);
  });
}

export async function listAddDropV2(filters: {
  page: number;
  pageSize: number;
  termId?: number;
  status?: AddDropStatus;
  action?: AddDropAction;
  programId?: number;
  batchId?: number;
  advisorEmployeeId?: number;
  search?: string;
}): Promise<{ data: Row[]; total: number }> {
  const replacements: Record<string, unknown> = { offset: (filters.page - 1) * filters.pageSize, pageSize: filters.pageSize };
  const conditions: string[] = [];
  if (filters.termId) { conditions.push('r.term_id = :termId'); replacements.termId = filters.termId; }
  if (filters.status) {
    const statusMap: Record<AddDropStatus, string> = {
      pending_advisor: 'PENDING',
      advisor_approved: 'ADVISOR_APPROVED',
      approved: 'APPROVED',
      rejected: 'REJECTED',
      cancelled: 'CANCELLED',
    };
    const legacyStatus = filters.status === 'pending_advisor' ? 'PENDING_ADVISOR' : statusMap[filters.status];
    conditions.push('r.status = :status');
    replacements.status = legacyStatus;
  }
  if (filters.action) { conditions.push('UPPER(r.action) = :action'); replacements.action = filters.action.toUpperCase(); }
  if (filters.advisorEmployeeId) { conditions.push('r.advisor_employee_id = :advisorEmployeeId'); replacements.advisorEmployeeId = filters.advisorEmployeeId; }
  if (filters.search) {
    conditions.push('(u.name LIKE :search OR sar.roll_number LIKE :search OR sar.student_number LIKE :search)');
    replacements.search = `%${filters.search}%`;
  }
  if (filters.batchId) { conditions.push('sar.cohort_id = :batchId'); replacements.batchId = filters.batchId; }
  if (filters.programId) { conditions.push('sar.program_id = :programId'); replacements.programId = filters.programId; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<Row>(
    `SELECT r.*, u.name AS student_name, sar.roll_number, sar.student_number,
            sar.cohort_id AS batch_id, sar.program_id
     FROM academic_add_drop_requests r
     JOIN users u ON u.id = r.student_id
     LEFT JOIN student_admission_records sar ON sar.student_user_id = r.student_id
     ${where}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const counts = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total
     FROM academic_add_drop_requests r
     JOIN users u ON u.id = r.student_id
     LEFT JOIN student_admission_records sar ON sar.student_user_id = r.student_id
     ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  return {
    data: rows.map((row) => ({
      id: n(row.id),
      studentId: n(row.student_id),
      studentName: row.student_name,
      termId: row.term_id == null ? null : n(row.term_id),
      action: actionDto(row.action),
      sectionId: n(row.section_id),
      swapFromSectionId: row.swap_from_section_id == null ? null : n(row.swap_from_section_id),
      status: statusDto(row.status),
      advisorEmployeeId: row.advisor_employee_id == null ? null : n(row.advisor_employee_id),
      noAdvisor: Boolean(row.no_advisor),
      reason: row.reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    total: n(counts[0]?.total),
  };
}

export async function cancelAddDropV2(id: number, actorId: number, isAdmin: boolean): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<Row>('SELECT * FROM academic_add_drop_requests WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!rows.length) throw new NotFoundError('Add/drop request not found');
    const row = rows[0];
    if (String(row.status).toUpperCase() !== 'PENDING_ADVISOR' && String(row.status).toUpperCase() !== 'PENDING') {
      throw new ConflictError('Only pending add/drop requests can be cancelled');
    }
    if (!isAdmin && n(row.student_id) !== actorId) throw new ConflictError('Only the request owner or an admin can cancel this request');
    await sequelize.query("UPDATE academic_add_drop_requests SET status = 'CANCELLED', updated_at = NOW() WHERE id = :id", { replacements: { id }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADD_DROP_REQUEST_CANCELLED', 'AcademicAddDropRequest', id, {}, transaction);
  });
}

export async function decideAdvisorV2(
  id: number,
  decision: 'approve' | 'reject',
  note: string | null,
  actorId: number,
  isAdmin: boolean,
  isViewAllAdmin: boolean,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const row = await requestBaseRow(id, transaction);
    if (!row) throw new NotFoundError('Add/drop request not found');
    if (!['PENDING_ADVISOR', 'PENDING'].includes(String(row.status).toUpperCase())) throw new ConflictError('Add/drop request is already decided');
    if (!isAdmin && n(row.advisor_employee_id) !== actorId) throw new ConflictError('Forbidden: this request belongs to another advisor', 403);
    if (decision === 'reject' && !note?.trim()) throw new ConflictError('A rejection note is required');
    const status = decision === 'approve' ? 'ADVISOR_APPROVED' : 'REJECTED';
    await sequelize.query(
      `UPDATE academic_add_drop_requests
       SET status = :status, advisor_decided_by = :actorId, advisor_decided_at = NOW(),
           advisor_decision_note = :note, updated_at = NOW()
       WHERE id = :id AND status IN ('PENDING_ADVISOR','PENDING')`,
      { replacements: { id, status, actorId, note: note ?? null }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, `ADD_DROP_ADVISOR_${decision.toUpperCase()}`, 'AcademicAddDropRequest', id, { note, isViewAllAdmin }, transaction);
    return detailForRequest(id, transaction);
  });
}

export async function decideAdminV2(
  id: number,
  decision: 'approve' | 'reject',
  note: string,
  actorId: number,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    if (decision === 'reject' && !note.trim()) throw new ConflictError('A rejection note is required');
    const row = await sequelize.query<Row>('SELECT * FROM academic_add_drop_requests WHERE id = :id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction });
    if (!row.length) throw new NotFoundError('Add/drop request not found');
    const request = row[0];
    if (!['PENDING_ADVISOR', 'ADVISOR_APPROVED'].includes(String(request.status).toUpperCase())) throw new ConflictError('Add/drop request is already decided');
    if (decision === 'reject') {
      await sequelize.query(
        `UPDATE academic_add_drop_requests
         SET status = 'REJECTED', admin_decided_by = :actorId, admin_decided_at = NOW(),
             decision_note = :note, updated_at = NOW()
         WHERE id = :id`,
        { replacements: { id, actorId, note }, type: QueryTypes.UPDATE, transaction },
      );
      await audit(actorId, 'ADD_DROP_REQUEST_REJECTED', 'AcademicAddDropRequest', id, { note, adminOverride: true }, transaction);
      return detailForRequest(id, transaction);
    }

    const action = String(request.action).toUpperCase();
    if (action === 'ADD') {
      const section = await sequelize.query<Row>('SELECT offering_id FROM course_offering_sections WHERE id = :sectionId', { replacements: { sectionId: n(request.section_id) }, type: QueryTypes.SELECT, transaction });
      if (!section.length) throw new ConflictError('Target section not found');
      try {
        await registerStudentForCourse({
          studentUserId: n(request.student_id),
          offeringId: n(section[0].offering_id),
          sectionId: n(request.section_id),
          actorUserId: actorId,
          overrideApproved: true,
          overrideReason: note,
          transaction,
        });
      } catch (error) {
        throw new ConflictError(error instanceof Error ? error.message : 'Registration rules failed');
      }
    } else if (action === 'DROP' || action === 'WITHDRAW') {
      if (request.enrollment_id == null) throw new ConflictError('An enrollment is required');
      await dropStudentCourse(n(request.enrollment_id), actorId, note);
    } else {
      throw new ConflictError('SWAP approval is not available in this backend step');
    }
    await sequelize.query(
      `UPDATE academic_add_drop_requests
       SET status = 'APPROVED', admin_decided_by = :actorId, admin_decided_at = NOW(),
           decision_note = :note, updated_at = NOW()
       WHERE id = :id`,
      { replacements: { id, actorId, note }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ADD_DROP_REQUEST_APPROVED', 'AcademicAddDropRequest', id, { note, adminOverride: true }, transaction);
    return detailForRequest(id, transaction);
  });
}
