import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { claimJob, updateWithVersion, withTransaction } from '../../../../lib/concurrency.js';
import {
  AcademicPolicy,
  AcademicPolicyVersion,
  Course,
  CourseCorequisite,
  CourseEquivalency,
  CoursePrerequisite,
  CurriculumCourse,
  CurriculumElectiveGroup,
  CurriculumSemester,
  DegreeLevel,
  Program,
  Semester,
  User,
} from '../../../../models/index.js';
import {
  CourseOffering,
  CourseOfferingSection,
  ProgrammeCohort,
} from '../../structure/models/academicStructure.js';
import { StudentAdmissionRecord } from '../../../admissions/index.js';
import { CohortAdvisor, SectionInstructor } from '../../../hr/index.js';
import {
  RegistrationSettings,
  RegistrationWaitlist,
  StudentCourseRegistration,
  StudentRegistrationHistory,
  StudentSemesterProgression,
} from '../models/studentRegistration.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { ensureAndLockFinanceAccount, getFeeClearance, postCharge, postCredit } from '../../../finance/index.js';
import { getStudentStatus } from '../../../../services/studentStatus.js';
import { assertNoBlockingHold, HoldError } from '../../../admissions/student-records/services/holdService.js';
import { checkStudentEligibility, getAcademicStanding, getSectionTimetableSlots, getServerNow, loadRegistrationSettings, resolveCreditLimits, resolveGradingRulesForProgram, resolveWindowStatus, slotsOverlap } from './eligibilityService.js';
import { evaluateProgrammeCompletion, type ProgrammeCompletionResult } from './completionEngine.js';
import { checkCreditHourLoad } from './overloadEngine.js';
import { checkPrerequisitesAndCorequisites, gradeMeetsMinimum } from './prerequisiteEngine.js';
import { evaluateSemesterProgression } from './progressionEngine.js';
import { resolveRegistrationWindowForStudent } from './registrationWindowService.js';
import { programMinimumCgpa } from '../../structure/services/programMinimumCgpa.js';

export class RegistrationError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly errors: unknown[] = [],
  ) {
    super(message);
    this.name = 'RegistrationError';
  }
}

export interface RegisterCourseInput {
  studentUserId: number;
  offeringId: number;
  sectionId: number;
  allowWaitlist?: boolean;
  overrideApproved?: boolean;
  overrideReason?: string | null;
  actorUserId?: number | null;
  transaction?: Transaction;
}

export interface RegisterCourseResult {
  registration: StudentCourseRegistration | null;
  waitlistEntry?: RegistrationWaitlist | null;
  status: 'REGISTERED' | 'WAITLISTED';
  waitlistPosition?: number | null;
  message: string;
}

interface OfferingDetails {
  course?: Course;
  semester?: Semester;
}

async function recordHistory(
  registrationId: number,
  fromStatus: string | null,
  toStatus: string,
  reason: string | null,
  actorId: number | null,
  transaction: Transaction,
): Promise<void> {
  await StudentRegistrationHistory.create(
    {
      registrationId,
      fromStatus,
      toStatus,
      reason,
      actorId,
      createdAt: new Date(),
    },
    { transaction },
  );
}

/**
 * Validates and executes course registration for a student inside a locked transaction.
 */
export async function registerStudentForCourse(input: RegisterCourseInput): Promise<RegisterCourseResult> {
  const execute = async (transaction: Transaction): Promise<RegisterCourseResult> => {
    const hasOverride = Boolean(input.overrideApproved && input.actorUserId && input.overrideReason?.trim());

    // Lock per-student finance/account row first to serialize concurrent student actions
    const student = await User.findByPk(input.studentUserId, { transaction });
    if (!student || !student.isActive) {
      throw new RegistrationError(404, 'Student user not found or inactive');
    }
    await ensureAndLockFinanceAccount(input.studentUserId, transaction);

    const status = await getStudentStatus(input.studentUserId, transaction);
    if (status !== 'ACTIVE') {
      throw new RegistrationError(
        409,
        status ? `Student status ${status} does not allow course registration` : 'Student status has not been established',
      );
    }
    try {
      await assertNoBlockingHold(input.studentUserId, 'registration', transaction, hasOverride ? { actorId: input.actorUserId!, actorRole: 'ADMIN', reason: input.overrideReason } : undefined);
    } catch (error) {
      if (error instanceof HoldError) throw new RegistrationError(error.status, error.message);
      throw error;
    }

    const admissionRecord = await StudentAdmissionRecord.findOne({
      where: { studentUserId: input.studentUserId },
      transaction,
    });

    const cohortId = admissionRecord?.get('cohortId') as number | undefined;
    let cohortCurriculumVersionId: number | undefined;
    if (cohortId) {
      const cohort = await ProgrammeCohort.findByPk(cohortId, { transaction });
      if (cohort) {
        if (cohort.status !== 'ACTIVE' && !hasOverride) {
          throw new RegistrationError(400, `Student cohort (${cohort.code}) is not active (${cohort.status}).`);
        }
        cohortCurriculumVersionId = cohort.curriculumVersionId;
      }
    }

    // Lock the section row for capacity & waitlist serialization
    const section = await CourseOfferingSection.findOne({
      where: { id: input.sectionId, offeringId: input.offeringId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!section || (section.status !== 'OPEN' && !hasOverride)) {
      throw new RegistrationError(400, 'Offering section not found or not open');
    }

    const offering = await CourseOffering.findByPk(input.offeringId, {
      include: [
        { model: Course, as: 'course' },
        { model: Semester, as: 'semester' },
      ],
      transaction,
    });
    if (!offering || (offering.status !== 'OPEN' && !hasOverride)) {
      throw new RegistrationError(400, 'Course offering is not open for registration');
    }

    const offeringDetails = offering as unknown as OfferingDetails;
    const semester = offeringDetails.semester;
    const course = offeringDetails.course;
    if (!semester || !course) {
      throw new RegistrationError(400, 'Offering semester or course details missing');
    }

    if (offering.programId && admissionRecord && Number(admissionRecord.get('programId')) !== Number(offering.programId) && !hasOverride) {
      throw new RegistrationError(403, "This course offering is not assigned to the student's programme.");
    }

    // Server-time academic window check
    if (!hasOverride) {
      const resolvedWindow = await resolveRegistrationWindowForStudent(
        input.studentUserId,
        semester.id,
        await getServerNow(transaction),
        transaction,
      );
      if (!resolvedWindow) throw new RegistrationError(400, 'No open registration window applies to the student programme and batch.');
    }

    // Fee clearance check
    if (!hasOverride) {
      const clearance = await getFeeClearance(input.studentUserId, semester.id, transaction);
      if (!clearance.cleared) {
        throw new RegistrationError(
          409,
          `Fee clearance required before registration (due: ${clearance.dueAmount}, overdue challans: ${clearance.overdueChallans}).`,
        );
      }
    }

    const settings = await loadRegistrationSettings(transaction);
    const courseCredits = course.creditHours ?? 3;

    // Curriculum check
    const curriculumVersionId = (admissionRecord?.get('curriculumVersionId') as number | undefined) ?? cohortCurriculumVersionId;
    if (curriculumVersionId && !hasOverride) {
      const curriculumCourses = await CurriculumCourse.findAll({
        where: { courseId: course.id },
        transaction,
      });
      let inCurriculum = false;
      for (const cc of curriculumCourses) {
        const cSem = await CurriculumSemester.findByPk(cc.curriculumSemesterId, { transaction });
        if (cSem && cSem.curriculumVersionId === curriculumVersionId) {
          inCurriculum = true;
          break;
        }
      }
      if (!inCurriculum && offering.offeringPurpose === 'REGULAR') {
        throw new RegistrationError(
          400,
          `Course ${course.code} is not part of the published curriculum for the student's programme.`,
        );
      }
    }

    // Duplicate registration check (same course/offering/semester)
    const existingSameSemester = await StudentCourseRegistration.findOne({
      where: {
        studentUserId: input.studentUserId,
        semesterId: semester.id,
        [Op.or]: [{ courseId: course.id }, { courseOfferingId: offering.id }],
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existingSameSemester && existingSameSemester.status === 'REGISTERED') {
      throw new RegistrationError(409, `Student is already registered for ${course.code} in this semester.`);
    }

    // Repeat & improvement rules from grading version
    const allPastForCourse = await StudentCourseRegistration.findAll({
      where: {
        studentUserId: input.studentUserId,
        courseId: course.id,
        status: { [Op.in]: ['COMPLETED', 'FAILED'] },
      },
      transaction,
    });
    const maxAttempts = Number(settings.maxRepeatAttempts ?? 3);
    if (allPastForCourse.length >= maxAttempts && !hasOverride) {
      throw new RegistrationError(400, `Maximum repeat attempts (${maxAttempts}) reached for ${course.code}.`);
    }

    const { version: gradingVersion } = await resolveGradingRulesForProgram(
      admissionRecord?.get('programId') as number | undefined,
      admissionRecord?.get('admissionSessionId') as number | undefined,
      transaction,
    );
    const alreadyPassed = allPastForCourse.some((r) => r.status === 'COMPLETED' && r.isPassing);
    if (alreadyPassed && gradingVersion?.repeatedCourseRule === 'COUNT_ALL' && !hasOverride) {
      throw new RegistrationError(400, `Course ${course.code} has already been passed and cannot be repeated under current grading policy.`);
    }

    const attemptNumber = allPastForCourse.length + 1;
    const registrationType = attemptNumber > 1 ? (offering.offeringPurpose === 'REMEDIAL' ? 'REMEDIAL' : 'REPEAT') : 'REGULAR';

    // Prerequisites & Corequisites
    const passedRegs = await StudentCourseRegistration.findAll({
      where: { studentUserId: input.studentUserId, status: 'COMPLETED', isPassing: true },
      transaction,
    });
    const passedCourseIds = new Set<number>(passedRegs.map((r) => r.courseId));

    const concurrentRegs = await StudentCourseRegistration.findAll({
      where: { studentUserId: input.studentUserId, semesterId: semester.id, status: 'REGISTERED' },
      transaction,
    });
    const concurrentCourseIds = new Set<number>(concurrentRegs.map((r) => r.courseId));

    if (!hasOverride) {
      const [prerequisites, corequisites, equivalencies] = await Promise.all([
        CoursePrerequisite.findAll({
          where: { courseId: course.id },
          include: [{ model: Course, as: 'prerequisiteCourse' }],
          transaction,
        }),
        CourseCorequisite.findAll({
          where: { courseId: course.id },
          include: [{ model: Course, as: 'corequisiteCourse' }],
          transaction,
        }),
        CourseEquivalency.findAll({ transaction }),
      ]);

      const typedRelations = await sequelize.query<{ prerequisite_course_id: number; relation_type: string; minimum_grade: string | null; is_mandatory: number }>(
        'SELECT prerequisite_course_id, relation_type, minimum_grade, is_mandatory FROM course_prerequisites WHERE course_id = :courseId',
        { replacements: { courseId: course.id }, type: QueryTypes.SELECT, transaction },
      );
      const heldCourseIds = new Set([...passedRegs.map((r) => r.courseId), ...concurrentRegs.map((r) => r.courseId)]);
      for (const relation of typedRelations) {
        if (relation.relation_type === 'ANTIREQUISITE' && heldCourseIds.has(Number(relation.prerequisite_course_id))) throw new RegistrationError(409, `Antirequisite course ${relation.prerequisite_course_id} is already held or registered.`);
        if (relation.relation_type === 'PREREQUISITE' && relation.minimum_grade && relation.is_mandatory) {
          const matching = passedRegs.find((r) => r.courseId === Number(relation.prerequisite_course_id));
          if (!matching || !matching.grade || !gradeMeetsMinimum(String(matching.grade), String(relation.minimum_grade))) throw new RegistrationError(400, `Prerequisite course ${relation.prerequisite_course_id} does not meet the minimum grade ${relation.minimum_grade}.`);
        }
        if (relation.relation_type === 'COREQUISITE' && !heldCourseIds.has(Number(relation.prerequisite_course_id))) throw new RegistrationError(400, `Corequisite course ${relation.prerequisite_course_id} must be taken concurrently or completed first.`);
      }

      const prereqResult = checkPrerequisitesAndCorequisites({
        courseId: course.id,
        passedCourseIds,
        concurrentCourseIds,
        prerequisites: prerequisites.map((p) => {
          const pCourse = (p as unknown as { prerequisiteCourse?: Course }).prerequisiteCourse;
          return {
            courseId: p.courseId,
            prerequisiteCourseId: p.prerequisiteCourseId,
            isMandatory: p.isMandatory,
            prereqCode: pCourse?.code,
            prereqName: pCourse?.name,
          };
        }),
        corequisites: corequisites.map((c) => {
          const cCourse = (c as unknown as { corequisiteCourse?: Course }).corequisiteCourse;
          return {
            courseId: c.courseId,
            corequisiteCourseId: c.corequisiteCourseId,
            isMandatory: c.isMandatory,
            coreqCode: cCourse?.code,
            coreqName: cCourse?.name,
          };
        }),
        equivalencies: equivalencies.map((e) => ({
          courseId: e.courseId,
          equivalentCourseId: e.equivalentCourseId,
          equivalencyType: e.equivalencyType,
        })),
      });

      if (!prereqResult.satisfied) {
        throw new RegistrationError(400, prereqResult.blockers.join(' '), prereqResult.blockers);
      }

      // Time conflict check against already registered sections
      const currentSectionIds = concurrentRegs.map((r) => r.sectionId);
      if (currentSectionIds.length > 0) {
        const [newSlots, existingSlots] = await Promise.all([
          getSectionTimetableSlots([section.id], transaction),
          getSectionTimetableSlots(currentSectionIds, transaction),
        ]);
        const conflictSlot = newSlots.find((ns) => existingSlots.some((es) => slotsOverlap(ns, es)));
        if (conflictSlot) {
          throw new RegistrationError(
            409,
            `Timetable conflict on ${conflictSlot.dayOfWeek} (${conflictSlot.startTime} - ${conflictSlot.endTime}).`,
          );
        }
      }
    }

    // Credit-hour limits (including probation standing)
    const currentCredits = concurrentRegs.reduce((sum, r) => sum + Number(r.credits ?? 0), 0);
    const standing = await getAcademicStanding(input.studentUserId, transaction);
    if (standing === 'SUSPENDED' && !hasOverride) {
      throw new RegistrationError(403, 'Academically suspended students cannot register for courses.');
    }
    const degreeId = admissionRecord?.get('degreeId') as number | undefined;
    const limits = await resolveCreditLimits(degreeId, standing, transaction);

    const loadCheck = checkCreditHourLoad({
      currentRegisteredCredits: currentCredits,
      newCourseCredits: courseCredits,
      termType: semester.termType,
      maxRegularCredits: limits.max,
      maxOverloadCredits: limits.overloadMax,
      maxSummerCredits: limits.summerMax,
      isOverrideApproved: hasOverride,
      overrideReason: input.overrideReason,
    });
    if (!loadCheck.allowed) {
      throw new RegistrationError(400, loadCheck.reason ?? 'Credit hour load limit exceeded', [loadCheck.reason]);
    }

    // Section seat check under lock
    const registeredCount = await StudentCourseRegistration.count({
      where: { sectionId: section.id, status: 'REGISTERED' },
      transaction,
    });

    if (registeredCount >= section.capacity && !hasOverride) {
      if (!settings.waitlistEnabled || !input.allowWaitlist) {
        throw new RegistrationError(
          409,
          `Section ${section.sectionCode} is full (${registeredCount}/${section.capacity}).`,
        );
      }

      const existingWl = await RegistrationWaitlist.findOne({
        where: { studentUserId: input.studentUserId, courseOfferingId: offering.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (existingWl && existingWl.status === 'WAITING') {
        throw new RegistrationError(409, `Student is already on the waitlist for ${course.code} (position ${existingWl.position}).`);
      }

      const maxPos = (await RegistrationWaitlist.max('position', {
        where: { sectionId: section.id, status: 'WAITING' },
        transaction,
      })) as number | null;
      const position = (maxPos ?? 0) + 1;

      const waitlistEntry = existingWl
        ? await existingWl.update(
            {
              sectionId: section.id,
              semesterId: semester.id,
              position,
              status: 'WAITING',
              promotedRegistrationId: null,
              promotedAt: null,
            },
            { transaction },
          )
        : await RegistrationWaitlist.create(
            {
              studentUserId: input.studentUserId,
              semesterId: semester.id,
              courseOfferingId: offering.id,
              sectionId: section.id,
              position,
              status: 'WAITING',
            },
            { transaction },
          );

      await audit(
        input.actorUserId ?? input.studentUserId,
        'COURSE_WAITLISTED',
        'RegistrationWaitlist',
        waitlistEntry.id,
        { studentUserId: input.studentUserId, sectionId: section.id, position },
        transaction,
      );

      return {
        registration: null,
        waitlistEntry,
        status: 'WAITLISTED',
        waitlistPosition: position,
        message: `Added to waitlist for ${course.code} (Position ${position})`,
      };
    }

    // Create or reactivate DROPPED registration
    const advisorApprovalStatus = settings.advisorApprovalRequired && !hasOverride ? 'PENDING' : 'NOT_REQUIRED';
    let registration: StudentCourseRegistration;
    if (existingSameSemester && ['DROPPED', 'WITHDRAWN'].includes(existingSameSemester.status)) {
      const prevStatus = existingSameSemester.status;
      registration = await existingSameSemester.update(
        {
          sectionId: section.id,
          status: 'REGISTERED',
          registrationType,
          credits: courseCredits,
          grade: null,
          gradePoints: null,
          isPassing: false,
          droppedAt: null,
          withdrawnAt: null,
          advisorApprovalStatus,
          overrideApproved: hasOverride,
          overrideReason: hasOverride ? input.overrideReason ?? null : null,
          overrideBy: hasOverride ? (input.actorUserId ?? null) : null,
          registeredAt: new Date(),
          updatedBy: input.actorUserId ?? null,
        },
        { transaction },
      );
      await recordHistory(registration.id, prevStatus, 'REGISTERED', hasOverride ? input.overrideReason ?? 'Re-registered' : 'Re-registered', input.actorUserId ?? input.studentUserId, transaction);
    } else {
      registration = await StudentCourseRegistration.create(
        {
          studentUserId: input.studentUserId,
          studentAdmissionRecordId: admissionRecord?.id ?? null,
          semesterId: semester.id,
          courseOfferingId: offering.id,
          sectionId: section.id,
          courseId: course.id,
          status: 'REGISTERED',
          registrationType,
          credits: courseCredits,
          waitlistPosition: null,
          attemptNumber,
          advisorApprovalStatus,
          overrideApproved: hasOverride,
          overrideReason: hasOverride ? input.overrideReason ?? null : null,
          overrideBy: hasOverride ? (input.actorUserId ?? null) : null,
          registeredAt: new Date(),
          createdBy: input.actorUserId ?? null,
          updatedBy: input.actorUserId ?? null,
        },
        { transaction },
      );
      await recordHistory(
        registration.id,
        null,
        'REGISTERED',
        hasOverride ? `Override: ${input.overrideReason}` : 'Registered',
        input.actorUserId ?? input.studentUserId,
        transaction,
      );
    }

    await section.update({ enrolledCount: registeredCount + 1 }, { transaction });

    // Cancel any active waitlist entry for this offering
    await RegistrationWaitlist.update(
      { status: 'CANCELLED' },
      { where: { studentUserId: input.studentUserId, courseOfferingId: offering.id, status: 'WAITING' }, transaction },
    );

    // Finance charge hook when perCreditFeeAmount > 0
    const perCredit = Number(settings.perCreditFeeAmount ?? 0);
    if (perCredit > 0) {
      await postCharge({
        studentUserId: input.studentUserId,
        semesterId: semester.id,
        entryType: 'CHARGE',
        amount: Math.round(perCredit * courseCredits * 100) / 100,
        referenceType: 'COURSE_REGISTRATION',
        referenceId: registration.id,
        description: `Course registration charge for ${course.code} (${courseCredits} cr)`,
        idempotencyKey: `reg-charge:${registration.id}`,
        postedBy: input.actorUserId ?? input.studentUserId,
        transaction,
      });
    }

    await audit(
      input.actorUserId ?? input.studentUserId,
      hasOverride ? 'COURSE_REGISTERED_OVERRIDE' : 'COURSE_REGISTERED',
      'StudentCourseRegistration',
      registration.id,
      {
        studentUserId: input.studentUserId,
        courseCode: course.code,
        sectionCode: section.sectionCode,
        attemptNumber,
        credits: courseCredits,
        overrideReason: hasOverride ? input.overrideReason : null,
      },
      transaction,
    );

    return {
      registration,
      status: 'REGISTERED',
      waitlistPosition: null,
      message: `Successfully registered for ${course.code} (Section ${section.sectionCode})`,
    };
  };
  if (input.transaction) return execute(input.transaction);
  return withTransaction(execute);
}

export interface BulkRegisterCourseInput {
  studentUserId: number;
  sections: Array<{
    offeringId: number;
    sectionId: number;
    allowWaitlist?: boolean;
  }>;
  overrideApproved?: boolean;
  overrideReason?: string | null;
  actorUserId?: number | null;
}

export async function registerStudentForCoursesBulk(input: BulkRegisterCourseInput): Promise<{
  results: Array<{ offeringId: number; sectionId: number; success: boolean; message: string; data?: RegisterCourseResult; error?: unknown }>;
}> {
  return withTransaction(async (transaction) => {
    const results: Array<{ offeringId: number; sectionId: number; success: boolean; message: string; data?: RegisterCourseResult; error?: unknown }> = [];
    for (const section of input.sections) {
      try {
        const data = await registerStudentForCourse({
          studentUserId: input.studentUserId,
          offeringId: section.offeringId,
          sectionId: section.sectionId,
          allowWaitlist: section.allowWaitlist,
          overrideApproved: input.overrideApproved,
          overrideReason: input.overrideReason,
          actorUserId: input.actorUserId,
          transaction,
        });
        results.push({ offeringId: section.offeringId, sectionId: section.sectionId, success: true, message: data.message, data });
      } catch (error) {
        if (error instanceof RegistrationError) {
          results.push({
            offeringId: section.offeringId,
            sectionId: section.sectionId,
            success: false,
            message: error.message,
            error: error.errors.length ? error.errors : [{ message: error.message }],
          });
        } else {
          throw error;
        }
        throw new RegistrationError(409, 'Bulk registration failed; no registrations were saved', results);
      }
    }
    return { results };
  });
}

/**
 * Drops (inside add/drop) or withdraws (after deadline) a course registration,
 * updates enrolled_count, calls Finance postCredit when applicable,
 * and promotes the first eligible student from registration_waitlist under section lock.
 */
export async function dropStudentCourse(
  registrationId: number,
  actorUserId?: number | null,
  overrideReason?: string | null,
): Promise<{ message: string; newStatus: 'DROPPED' | 'WITHDRAWN'; promotedStudentUserId?: number | null }> {
  return withTransaction(async (transaction: Transaction) => {
    const reg = await StudentCourseRegistration.findByPk(registrationId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!reg) throw new RegistrationError(404, 'Course registration not found');
    if (['DROPPED', 'WITHDRAWN', 'COMPLETED', 'FAILED'].includes(reg.status)) {
      throw new RegistrationError(400, `Registration is already ${reg.status.toLowerCase()}`);
    }

    const section = await CourseOfferingSection.findByPk(reg.sectionId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const settings = await loadRegistrationSettings(transaction);
    const windows = await resolveWindowStatus(reg.semesterId, transaction);
    if (!overrideReason?.trim()) {
      const resolvedWindow = await resolveRegistrationWindowForStudent(
        reg.studentUserId,
        reg.semesterId,
        await getServerNow(transaction),
        transaction,
      );
      const activeCredits = await StudentCourseRegistration.findAll({
        where: { studentUserId: reg.studentUserId, semesterId: reg.semesterId, status: 'REGISTERED', id: { [Op.ne]: reg.id } },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const remainingCredits = activeCredits.reduce((sum, registration) => sum + Number(registration.credits ?? 0), 0);
      const minimumCredits = resolvedWindow?.effectiveMinCreditHours == null
        ? 9
        : Number(resolvedWindow.effectiveMinCreditHours);
      if (remainingCredits < minimumCredits) {
        throw new RegistrationError(
          409,
          `Dropping this course would leave ${remainingCredits} credits, below the minimum of ${minimumCredits}.`,
          [{ minimumCredits, remainingCredits, reason: 'minimum_credit_load' }],
        );
      }
    }
    const isDropWindow = Boolean(overrideReason?.trim()) || windows.addDropOpen || windows.registrationOpen;
    const newStatus: 'DROPPED' | 'WITHDRAWN' = isDropWindow ? 'DROPPED' : 'WITHDRAWN';
    const wasRegistered = reg.status === 'REGISTERED';

    await reg.update(
      {
        status: newStatus,
        ...(newStatus === 'DROPPED' ? { droppedAt: new Date() } : { withdrawnAt: new Date(), grade: 'W' }),
        updatedBy: actorUserId ?? null,
      },
      { transaction },
    );

    await recordHistory(
      reg.id,
      'REGISTERED',
      newStatus,
      overrideReason ?? (newStatus === 'DROPPED' ? 'Dropped within add/drop window' : 'Withdrawn after add/drop deadline'),
      actorUserId ?? reg.studentUserId,
      transaction,
    );

    if (wasRegistered && section) {
      const currentEnrolled = await StudentCourseRegistration.count({
        where: { sectionId: section.id, status: 'REGISTERED' },
        transaction,
      });
      await section.update({ enrolledCount: currentEnrolled }, { transaction });
    }

    const perCredit = Number(settings.perCreditFeeAmount ?? 0);
    if (perCredit > 0 && (newStatus === 'DROPPED' || settings.dropRefundAfterDeadline)) {
      await postCredit({
        studentUserId: reg.studentUserId,
        semesterId: reg.semesterId,
        entryType: 'ADJUSTMENT',
        amount: Math.round(perCredit * reg.credits * 100) / 100,
        referenceType: 'COURSE_DROP',
        referenceId: reg.id,
        description: `Course ${newStatus.toLowerCase()} fee adjustment for registration #${reg.id}`,
        idempotencyKey: `reg-drop:${reg.id}`,
        postedBy: actorUserId ?? reg.studentUserId,
        transaction,
      });
    }

    await audit(
      actorUserId ?? reg.studentUserId,
      newStatus === 'DROPPED' ? 'COURSE_DROPPED' : 'COURSE_WITHDRAWN',
      'StudentCourseRegistration',
      reg.id,
      { sectionId: reg.sectionId, wasRegistered, overrideReason: overrideReason ?? null },
      transaction,
    );

    // Promote first eligible student from registration_waitlist under section lock
    let promotedStudentUserId: number | null = null;
    if (wasRegistered && section) {
      const waitingList = await RegistrationWaitlist.findAll({
        where: { sectionId: section.id, status: 'WAITING' },
        order: [['position', 'ASC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      const offering = await CourseOffering.findByPk(reg.courseOfferingId, {
        include: [{ model: Course, as: 'course' }],
        transaction,
      });
      const course = offering?.get('course') as Course | undefined;
      const newSlots = await getSectionTimetableSlots([section.id], transaction);

      for (const wl of waitingList) {
        // Re-check eligibility of waitlisted student
        const studentStatus = await getStudentStatus(wl.studentUserId, transaction);
        const clearance = await getFeeClearance(wl.studentUserId, wl.semesterId, transaction);
        const alreadyReg = await StudentCourseRegistration.findOne({
          where: { studentUserId: wl.studentUserId, semesterId: wl.semesterId, courseOfferingId: wl.courseOfferingId, status: 'REGISTERED' },
          transaction,
        });
        const wlConcurrent = await StudentCourseRegistration.findAll({
          where: { studentUserId: wl.studentUserId, semesterId: wl.semesterId, status: 'REGISTERED' },
          transaction,
        });
        const existingSlots = await getSectionTimetableSlots(wlConcurrent.map((r) => r.sectionId), transaction);
        const hasConflict = newSlots.some((ns) => existingSlots.some((es) => slotsOverlap(ns, es)));
        const adm = await StudentAdmissionRecord.findOne({ where: { studentUserId: wl.studentUserId }, transaction });
        const standing = await getAcademicStanding(wl.studentUserId, transaction);
        const limits = await resolveCreditLimits(adm?.get('degreeId') as number | undefined, standing, transaction);
        const curCredits = wlConcurrent.reduce((s, r) => s + Number(r.credits ?? 0), 0);
        const courseCredits = course?.creditHours ?? reg.credits;

        const okToPromote =
          studentStatus === 'ACTIVE' &&
          clearance.cleared &&
          !alreadyReg &&
          !hasConflict &&
          standing !== 'SUSPENDED' &&
          curCredits + courseCredits <= limits.max;

        if (!okToPromote) {
          await wl.update({ status: 'EXPIRED' }, { transaction });
          continue;
        }

        const promotedReg = await StudentCourseRegistration.create(
          {
            studentUserId: wl.studentUserId,
            studentAdmissionRecordId: adm?.id ?? null,
            semesterId: wl.semesterId,
            courseOfferingId: wl.courseOfferingId,
            sectionId: wl.sectionId,
            courseId: reg.courseId,
            status: 'REGISTERED',
            registrationType: 'REGULAR',
            credits: courseCredits,
            attemptNumber: 1,
            advisorApprovalStatus: settings.advisorApprovalRequired ? 'PENDING' : 'NOT_REQUIRED',
            registeredAt: new Date(),
            createdBy: actorUserId ?? null,
            updatedBy: actorUserId ?? null,
          },
          { transaction },
        );

        await recordHistory(promotedReg.id, null, 'REGISTERED', 'Promoted from waitlist', actorUserId ?? null, transaction);
        await wl.update(
          { status: 'PROMOTED', promotedRegistrationId: promotedReg.id, promotedAt: new Date() },
          { transaction },
        );

        const updatedCount = await StudentCourseRegistration.count({
          where: { sectionId: section.id, status: 'REGISTERED' },
          transaction,
        });
        await section.update({ enrolledCount: updatedCount }, { transaction });

        if (perCredit > 0) {
          await postCharge({
            studentUserId: wl.studentUserId,
            semesterId: wl.semesterId,
            entryType: 'CHARGE',
            amount: Math.round(perCredit * courseCredits * 100) / 100,
            referenceType: 'COURSE_REGISTRATION',
            referenceId: promotedReg.id,
            description: `Waitlist promotion charge for registration #${promotedReg.id}`,
            idempotencyKey: `reg-charge:${promotedReg.id}`,
            postedBy: actorUserId ?? null,
            transaction,
          });
        }

        promotedStudentUserId = wl.studentUserId;
        await audit(
          actorUserId ?? null,
          'WAITLIST_AUTO_PROMOTED',
          'RegistrationWaitlist',
          wl.id,
          { sectionId: section.id, studentUserId: wl.studentUserId, registrationId: promotedReg.id },
          transaction,
        );
        break;
      }
    }

    return {
      message: newStatus === 'DROPPED' ? 'Course dropped successfully' : 'Course withdrawn (grade W recorded)',
      newStatus,
      promotedStudentUserId,
    };
  });
}

export async function withdrawStudentRegistrations(studentUserId: number, actorUserId: number | null, reason: string, transaction: Transaction): Promise<number> {
  const registrations = await StudentCourseRegistration.findAll({ where: { studentUserId, status: 'REGISTERED' }, transaction, lock: transaction.LOCK.UPDATE });
  for (const registration of registrations) {
    await registration.update({ status: 'WITHDRAWN', withdrawnAt: new Date(), grade: 'W', updatedBy: actorUserId }, { transaction });
    await recordHistory(registration.id, 'REGISTERED', 'WITHDRAWN', reason, actorUserId, transaction);
  }
  return registrations.length;
}

export async function cancelWaitlistEntry(waitlistId: number, studentUserId: number, isAdmin = false): Promise<RegistrationWaitlist> {
  return withTransaction(async (tx) => {
    const wl = await RegistrationWaitlist.findByPk(waitlistId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!wl) throw new RegistrationError(404, 'Waitlist entry not found');
    if (!isAdmin && wl.studentUserId !== studentUserId) {
      throw new RegistrationError(403, 'Forbidden');
    }
    if (wl.status !== 'WAITING') {
      throw new RegistrationError(409, `Waitlist entry is already ${wl.status}`);
    }
    return wl.update({ status: 'CANCELLED' }, { transaction: tx });
  });
}

/**
 * Manually promotes a waitlisted entry (Admin/Staff).
 */
export async function promoteWaitlistStudent(waitlistOrRegId: number, actorUserId?: number | null): Promise<StudentCourseRegistration> {
  return withTransaction(async (transaction: Transaction) => {
    const wl = await RegistrationWaitlist.findByPk(waitlistOrRegId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!wl) throw new RegistrationError(404, 'Waitlist entry not found');
    if (wl.status !== 'WAITING') {
      throw new RegistrationError(400, `Waitlist entry is not waiting (current status: ${wl.status})`);
    }
    const offering = await CourseOffering.findByPk(wl.courseOfferingId, { include: [{ model: Course, as: 'course' }], transaction });
    const course = offering?.get('course') as Course | undefined;
    const adm = await StudentAdmissionRecord.findOne({ where: { studentUserId: wl.studentUserId }, transaction });

    const reg = await StudentCourseRegistration.create(
      {
        studentUserId: wl.studentUserId,
        studentAdmissionRecordId: adm?.id ?? null,
        semesterId: wl.semesterId,
        courseOfferingId: wl.courseOfferingId,
        sectionId: wl.sectionId,
        courseId: offering?.courseId ?? 0,
        status: 'REGISTERED',
        registrationType: 'REGULAR',
        credits: course?.creditHours ?? 3,
        attemptNumber: 1,
        registeredAt: new Date(),
        createdBy: actorUserId ?? null,
        updatedBy: actorUserId ?? null,
      },
      { transaction },
    );
    await recordHistory(reg.id, null, 'REGISTERED', 'Manually promoted from waitlist', actorUserId ?? null, transaction);
    await wl.update({ status: 'PROMOTED', promotedRegistrationId: reg.id, promotedAt: new Date() }, { transaction });

    const count = await StudentCourseRegistration.count({ where: { sectionId: wl.sectionId, status: 'REGISTERED' }, transaction });
    await CourseOfferingSection.update({ enrolledCount: count }, { where: { id: wl.sectionId }, transaction });

    await audit(actorUserId ?? null, 'WAITLIST_MANUALLY_PROMOTED', 'RegistrationWaitlist', wl.id, { registrationId: reg.id }, transaction);
    return reg;
  });
}

export async function decideAdvisorApproval(input: {
  registrationId: number;
  decision: 'APPROVE' | 'REJECT';
  notes?: string | null;
  actorUserId: number;
  isAdmin: boolean;
}): Promise<StudentCourseRegistration> {
  return withTransaction(async (tx) => {
    const reg = await StudentCourseRegistration.findByPk(input.registrationId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!reg) throw new RegistrationError(404, 'Registration not found');

    if (!input.isAdmin) {
      const adm = await StudentAdmissionRecord.findOne({ where: { studentUserId: reg.studentUserId }, transaction: tx });
      const cohortId = adm?.get('cohortId') as number | undefined;
      const [emp] = await sequelize.query<{ id: number }>(
        `SELECT e.id FROM teachers_user t JOIN hr_employees e ON e.id = t.employee_id WHERE t.user_id = :uid AND e.status = 'ACTIVE' LIMIT 1`,
        { replacements: { uid: input.actorUserId }, type: QueryTypes.SELECT, transaction: tx },
      );
      if (!emp || !cohortId) throw new RegistrationError(403, 'Not authorized as cohort advisor');
      const advisor = await CohortAdvisor.findOne({ where: { cohortId, employeeId: emp.id, status: 'ACTIVE' }, transaction: tx });
      if (!advisor) throw new RegistrationError(403, 'You are not assigned as an active advisor for this student cohort');
    }

    const nextApproval = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await reg.update(
      {
        advisorApprovalStatus: nextApproval,
        advisorApprovedBy: input.actorUserId,
        advisorApprovedAt: new Date(),
        advisorNotes: input.notes ?? null,
        updatedBy: input.actorUserId,
      },
      { transaction: tx },
    );
    await recordHistory(reg.id, reg.status, reg.status, `Advisor ${nextApproval}: ${input.notes ?? ''}`.trim(), input.actorUserId, tx);
    await audit(input.actorUserId, `REGISTRATION_ADVISOR_${nextApproval}`, 'StudentCourseRegistration', reg.id, { notes: input.notes }, tx);
    return reg;
  });
}

export async function bulkRegisterCohort(input: {
  cohortId: number;
  semesterId: number;
  actorUserId: number;
  periodKey?: string;
}): Promise<{ claimed: boolean; registeredCount: number; skippedCount: number }> {
  const jobKey = input.periodKey ?? `cohort:${input.cohortId}:sem:${input.semesterId}`;
  const claimed = await claimJob('cohort-bulk-register', jobKey);
  if (!claimed) {
    return { claimed: false, registeredCount: 0, skippedCount: 0 };
  }

  const cohort = await ProgrammeCohort.findByPk(input.cohortId);
  if (!cohort) throw new RegistrationError(404, 'Cohort not found');

  const students = await StudentAdmissionRecord.findAll({
    where: { cohortId: input.cohortId },
  });
  const offerings = await CourseOffering.findAll({
    where: {
      semesterId: input.semesterId,
      status: 'OPEN',
      [Op.or]: [{ curriculumVersionId: cohort.curriculumVersionId }, { programId: cohort.programId }],
    },
    include: [{ model: CourseOfferingSection, as: 'sections', where: { status: 'OPEN' }, required: true }],
  });

  let registeredCount = 0;
  let skippedCount = 0;

  for (const s of students) {
    const studentUserId = Number(s.get('studentUserId'));
    for (const off of offerings) {
      const sections = (off.get('sections') as CourseOfferingSection[] | undefined) ?? [];
      const sec = sections[0];
      if (!sec) continue;
      try {
        await registerStudentForCourse({
          studentUserId,
          offeringId: off.id,
          sectionId: sec.id,
          overrideApproved: true,
          overrideReason: `Bulk cohort #${input.cohortId} registration`,
          actorUserId: input.actorUserId,
        });
        registeredCount += 1;
      } catch {
        skippedCount += 1;
      }
    }
  }

  return { claimed: true, registeredCount, skippedCount };
}

export async function updateRegistrationSettings(input: {
  version: number;
  advisorApprovalRequired?: boolean;
  waitlistEnabled?: boolean;
  maxRepeatAttempts?: number;
  dropRefundAfterDeadline?: boolean;
  perCreditFeeAmount?: number;
  updatedBy: number | null;
}): Promise<RegistrationSettings> {
  return withTransaction(async (tx) => {
    const settings = await loadRegistrationSettings(tx);
    const { version, ...changes } = input;
    return updateWithVersion(settings, version, changes, tx);
  });
}

export async function getTeacherSectionsForUser(userId: number) {
  const [emp] = await sequelize.query<{ id: number }>(
    `SELECT e.id FROM teachers_user t JOIN hr_employees e ON e.id = t.employee_id WHERE t.user_id = :userId AND e.status = 'ACTIVE' LIMIT 1`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  if (!emp) return [];
  const assignments = await SectionInstructor.findAll({
    where: { employeeId: emp.id, status: { [Op.ne]: 'CANCELLED' } },
  });
  const sectionIds = assignments.map((a) => Number(a.get('sectionId')));
  if (sectionIds.length === 0) return [];
  return CourseOfferingSection.findAll({
    where: { id: sectionIds },
    include: [{ model: CourseOffering, as: 'offering', include: [{ model: Course, as: 'course' }, { model: Semester, as: 'semester' }] }],
  });
}

export async function assertTeacherOwnsSection(userId: number, sectionId: number): Promise<void> {
  const [emp] = await sequelize.query<{ id: number }>(
    `SELECT e.id FROM teachers_user t JOIN hr_employees e ON e.id = t.employee_id WHERE t.user_id = :userId AND e.status = 'ACTIVE' LIMIT 1`,
    { replacements: { userId }, type: QueryTypes.SELECT },
  );
  if (!emp) throw new RegistrationError(403, 'Active teacher employee record not found');
  const assigned = await SectionInstructor.findOne({
    where: { employeeId: emp.id, sectionId, status: { [Op.ne]: 'CANCELLED' } },
  });
  if (!assigned) throw new RegistrationError(403, 'You are not assigned as an instructor for this section');
}

/**
 * Records a final course grade for a registration attempt.
 */
export async function recordCourseGrade(input: {
  registrationId: number;
  grade: string;
  gradePoints: number;
  isPassing: boolean;
  actorUserId?: number | null;
}): Promise<StudentCourseRegistration> {
  return withTransaction(async (transaction: Transaction) => {
    const reg = await StudentCourseRegistration.findByPk(input.registrationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!reg) throw new RegistrationError(404, 'Registration not found');

    const prevStatus = reg.status;
    const newStatus = input.isPassing ? 'COMPLETED' : 'FAILED';
    await reg.update(
      {
        grade: input.grade.toUpperCase().trim(),
        gradePoints: input.gradePoints,
        isPassing: input.isPassing,
        status: newStatus,
        updatedBy: input.actorUserId ?? null,
      },
      { transaction },
    );

    await recordHistory(reg.id, prevStatus, newStatus, `Grade recorded: ${input.grade}`, input.actorUserId ?? null, transaction);
    await audit(
      input.actorUserId ?? null,
      'COURSE_GRADE_RECORDED',
      'StudentCourseRegistration',
      reg.id,
      { grade: input.grade, gradePoints: input.gradePoints, isPassing: input.isPassing, status: newStatus },
      transaction,
    );

    return reg;
  });
}

/**
 * Evaluates and persists a student's semester progression.
 */
export async function evaluateStudentProgression(studentUserId: number, semesterId: number, actorUserId?: number | null): Promise<StudentSemesterProgression> {
  return withTransaction(async (transaction: Transaction) => {
    const currentRegs = await StudentCourseRegistration.findAll({
      where: { studentUserId, semesterId, status: { [Op.in]: ['COMPLETED', 'FAILED'] } },
      transaction,
    });
    const historicalRegs = await StudentCourseRegistration.findAll({
      where: { studentUserId, semesterId: { [Op.ne]: semesterId }, status: { [Op.in]: ['COMPLETED', 'FAILED'] } },
      transaction,
    });
    const priorProgressions = await StudentSemesterProgression.findAll({
      where: { studentUserId, semesterId: { [Op.ne]: semesterId } },
      order: [['semesterNumber', 'DESC']],
      transaction,
    });
    const lastProgression = priorProgressions[0];
    const prevProbations = lastProgression?.status === 'PROBATION' ? 1 : 0;
    const semesterNumber = (lastProgression?.semesterNumber ?? 0) + 1;

    const today = new Date().toISOString().slice(0, 10);
    const policyRows = await AcademicPolicyVersion.findAll({
      where: { status: 'PUBLISHED', effectiveFrom: { [Op.lte]: today }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }] },
      include: [{ model: AcademicPolicy, as: 'policy', where: { category: { [Op.in]: ['PROMOTION', 'ACADEMIC_PROBATION'] }, isActive: true }, required: true }],
      order: [['effectiveFrom', 'DESC']],
      transaction,
    });
    const promotion = policyRows.find((row) => (row.get('policy') as AcademicPolicy).category === 'PROMOTION');
    const probation = policyRows.find((row) => (row.get('policy') as AcademicPolicy).category === 'ACADEMIC_PROBATION');
    const promotionConfig = promotion?.configuration ?? {};
    const probationConfig = probation?.configuration ?? {};
    const minimumPassingCgpa = Number(promotionConfig.minimumGpa);
    const probationThresholdCgpa = Number(probationConfig.gpaThreshold);
    const suspensionProbationCount = Number(probationConfig.suspensionAfterProbations);
    if (!promotion || !probation || !Number.isFinite(minimumPassingCgpa) || !Number.isFinite(probationThresholdCgpa) || !Number.isFinite(suspensionProbationCount) || suspensionProbationCount <= 0) {
      throw new RegistrationError(409, 'Published effective PROMOTION and ACADEMIC_PROBATION policies with minimumGpa, gpaThreshold and suspensionAfterProbations are required before progression can be evaluated.');
    }

    const evaluation = evaluateSemesterProgression({
      currentSemesterRegistrations: currentRegs.map((r) => ({ courseId: r.courseId, credits: r.credits, grade: r.grade, gradePoints: r.gradePoints, isPassing: r.isPassing, attemptNumber: r.attemptNumber, semesterId: r.semesterId })),
      allHistoricalRegistrations: historicalRegs.map((r) => ({ courseId: r.courseId, credits: r.credits, grade: r.grade, gradePoints: r.gradePoints, isPassing: r.isPassing, attemptNumber: r.attemptNumber, semesterId: r.semesterId })),
      previousConsecutiveProbations: prevProbations,
      minimumPassingCgpa,
      probationThresholdCgpa,
      suspensionProbationCount,
      repeatedCourseRule: (probationConfig.repeatedCourseRule ?? promotionConfig.repeatedCourseRule) as 'REPLACE' | 'AVERAGE' | 'COUNT_ALL' | undefined,
    });

    const admissionRecord = await StudentAdmissionRecord.findOne({ where: { studentUserId }, transaction });
    const [progressionRow] = await StudentSemesterProgression.upsert({
      studentUserId,
      studentAdmissionRecordId: admissionRecord?.id ?? null,
      semesterId,
      semesterNumber,
      creditsAttempted: evaluation.semesterCreditsAttempted,
      creditsEarned: evaluation.semesterCreditsEarned,
      gpa: evaluation.semesterGpa,
      cgpa: evaluation.cumulativeCgpa,
      status: evaluation.status,
      remarks: evaluation.remarks,
      evaluatedAt: new Date(),
      evaluatedBy: actorUserId ?? null,
    }, { transaction });

    await audit(actorUserId ?? studentUserId, 'PROGRESSION_EVALUATED', 'StudentSemesterProgression', progressionRow.id, {
      studentUserId, semesterId, gpa: evaluation.semesterGpa, cgpa: evaluation.cumulativeCgpa, status: evaluation.status,
    }, transaction);

    return progressionRow;
  });
}

/**
 * Checks programme completion for a student against their published curriculum.
 */
export async function checkStudentProgrammeCompletion(studentUserId: number): Promise<ProgrammeCompletionResult> {
  const admissionRecord = await StudentAdmissionRecord.findOne({ where: { studentUserId } });
  if (!admissionRecord) throw new RegistrationError(404, 'Student admission record not found');

  const curriculumAllocations = await CurriculumCourse.findAll({ include: [{ model: Course, as: 'course' }] });
  const curriculumVersionId = admissionRecord.get('curriculumVersionId') as number;
  const semRows = await CurriculumSemester.findAll({ where: { curriculumVersionId }, attributes: ['id'] });
  const semIds = new Set(semRows.map((r) => r.id));

  const curriculumCourses = curriculumAllocations
    .filter((a) => semIds.has(a.curriculumSemesterId))
    .map((a) => {
      const c = (a as unknown as { course?: Course }).course;
      return {
        courseId: a.courseId,
        code: c?.code ?? `C-${a.courseId}`,
        name: c?.name ?? `Course ${a.courseId}`,
        credits: a.creditsOverride ?? c?.creditHours ?? 3,
        isMandatory: a.isMandatory,
        classification: a.classification,
        electiveGroupId: a.electiveGroupId,
      };
    });

  const electiveGroupRows = await CurriculumElectiveGroup.findAll();
  const electiveGroups = electiveGroupRows
    .filter((g) => semIds.has(g.curriculumSemesterId))
    .map((g) => ({
      id: g.id,
      code: g.code,
      name: g.name,
      requiredCredits: g.requiredCredits,
      minimumCourses: g.minimumCourses,
      courseIds: curriculumCourses.filter((c) => c.electiveGroupId === g.id).map((c) => c.courseId),
    }));

  const allRegistrations = await StudentCourseRegistration.findAll({
    where: { studentUserId, status: { [Op.in]: ['COMPLETED', 'FAILED'] } },
  });
  const academicRecord = allRegistrations.map((r) => ({
    courseId: r.courseId, credits: r.credits, gradePoints: r.gradePoints, isPassing: r.isPassing,
  }));

  const progression = await StudentSemesterProgression.findOne({ where: { studentUserId }, order: [['semesterNumber', 'DESC']] });
  const currentCgpa = progression?.cgpa ?? 0;
  const program = await Program.findByPk(admissionRecord.get('programId') as number, {
    include: [{ model: DegreeLevel, as: 'degreeLevel', required: false }],
  });
  const requiredCredits = program?.creditHours ?? 130;

  return evaluateProgrammeCompletion({
    requiredCredits,
    minimumCgpa: program ? programMinimumCgpa(program) : null,
    curriculumCourses,
    electiveGroups,
    academicRecord,
    currentCgpa,
  });
}

export { checkStudentEligibility };
