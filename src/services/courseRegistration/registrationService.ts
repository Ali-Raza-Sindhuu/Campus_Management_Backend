import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { AcademicPolicy, AcademicPolicyVersion, Course, CourseCorequisite, CourseEquivalency, CoursePrerequisite, CurriculumCourse, CurriculumElectiveGroup, CurriculumSemester, Program, Semester, User } from '../../models/index.js';
import { CourseOffering, CourseOfferingSection, ProgrammeCohort, ProgrammeStructureRule } from '../../models/academicStructure.js';
import { StudentAdmissionRecord } from '../../models/admissionManagement.js';
import { StudentCourseRegistration, StudentSemesterProgression } from '../../models/studentRegistration.js';
import { checkPrerequisitesAndCorequisites } from './prerequisiteEngine.js';
import { checkCreditHourLoad } from './overloadEngine.js';
import { evaluateProgrammeCompletion, type ProgrammeCompletionResult } from './completionEngine.js';
import { evaluateSemesterProgression } from './progressionEngine.js';
import { audit } from '../admission/auditLog.js';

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
}

export interface RegisterCourseResult {
  registration: StudentCourseRegistration;
  status: 'REGISTERED' | 'WAITLISTED';
  waitlistPosition?: number | null;
  message: string;
}

interface OfferingDetails {
  course?: Course;
  semester?: Semester;
}

/**
 * Validates and executes course registration for a student.
 */
export async function registerStudentForCourse(input: RegisterCourseInput): Promise<RegisterCourseResult> {
  return await sequelize.transaction(async (transaction: Transaction) => {
    // 1. Validate student and active status
    const student = await User.findByPk(input.studentUserId, { transaction });
    if (!student || !student.isActive) {
      throw new RegistrationError(404, 'Student user not found or inactive');
    }

    // Check admission record and active cohort
    const admissionRecord = await StudentAdmissionRecord.findOne({
      where: { studentUserId: input.studentUserId },
      transaction,
    });

    if (admissionRecord) {
      const recStatus = String(admissionRecord.get('status') ?? '');
      if (recStatus === 'WITHDRAWN') {
        throw new RegistrationError(400, 'Student is withdrawn from the university and cannot register for courses.');
      }
      if (recStatus === 'DEFERRED') {
        throw new RegistrationError(400, 'Student admission is currently deferred and cannot register for courses.');
      }
    }

    // Cohort check: must be active
    const cohortId = admissionRecord?.get('cohortId') as number | undefined;
    if (cohortId) {
      const cohort = await ProgrammeCohort.findByPk(cohortId, { transaction });
      if (cohort && cohort.status !== 'ACTIVE') {
        throw new RegistrationError(400, `Student cohort (${cohort.code}) is not active (${cohort.status}).`);
      }
    }

    // 2. Validate offering and section
    const offering = await CourseOffering.findByPk(input.offeringId, {
      include: [
        { model: Course, as: 'course' },
        { model: Semester, as: 'semester' },
      ],
      transaction,
    });
    if (!offering || offering.status !== 'OPEN') {
      throw new RegistrationError(400, 'Course offering is not open for registration');
    }

    const section = await CourseOfferingSection.findOne({
      where: { id: input.sectionId, offeringId: offering.id },
      transaction,
    });
    if (!section || section.status !== 'OPEN') {
      throw new RegistrationError(400, 'Offering section not found or not open');
    }

    const offeringDetails = offering as unknown as OfferingDetails;
    const semester = offeringDetails.semester;
    const course = offeringDetails.course;
    if (!semester || !course) {
      throw new RegistrationError(400, 'Offering semester or course details missing');
    }
    const today = new Date().toISOString().slice(0, 10);
    const hasOverride = Boolean(input.overrideApproved && input.actorUserId && input.overrideReason?.trim());
    if (offering.programId && admissionRecord?.get('programId') !== offering.programId) {
      throw new RegistrationError(403, 'This course offering is not assigned to the student\'s programme.');
    }
    if (!hasOverride && ((offering.registrationStart && today < offering.registrationStart) || (offering.registrationEnd && today > offering.registrationEnd) || (semester.registrationStart && today < semester.registrationStart) || (semester.registrationEnd && today > semester.registrationEnd))) {
      throw new RegistrationError(400, 'Course registration is outside the permitted registration period.');
    }
    const courseCredits = course.creditHours ?? 3;

    // 3. Curriculum check: course must be in student's curriculum (core or approved elective group)
    const curriculumVersionId = admissionRecord?.get('curriculumVersionId') as number | undefined;
    if (curriculumVersionId) {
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

    // 4. Check if student already registered or waitlisted for this course in this semester
    const existingActiveReg = await StudentCourseRegistration.findOne({
      where: {
        studentUserId: input.studentUserId,
        semesterId: semester.id,
        courseId: course.id,
        status: { [Op.in]: ['REGISTERED', 'WAITLISTED'] },
      },
      transaction,
    });
    if (existingActiveReg) {
      throw new RegistrationError(
        409,
        `Student is already ${existingActiveReg.status.toLowerCase()} for ${course.code} in this semester.`,
      );
    }

    // Determine attempt number (for repeats of failed courses)
    const priorAttemptsCount = await StudentCourseRegistration.count({
      where: {
        studentUserId: input.studentUserId,
        courseId: course.id,
      },
      transaction,
    });
    const attemptNumber = priorAttemptsCount + 1;
    const registrationType = attemptNumber > 1 ? (offering.offeringPurpose === 'REMEDIAL' ? 'REMEDIAL' : 'REPEAT') : 'REGULAR';

    // 5. Prerequisite and Corequisite enforcement
    const passedRegs = await StudentCourseRegistration.findAll({
      where: {
        studentUserId: input.studentUserId,
        isPassing: true,
      },
      transaction,
    });
    const passedCourseIds = new Set<number>(passedRegs.map((r) => r.courseId));

    const concurrentRegs = await StudentCourseRegistration.findAll({
      where: {
        studentUserId: input.studentUserId,
        semesterId: semester.id,
        status: 'REGISTERED',
      },
      transaction,
    });
    const concurrentCourseIds = new Set<number>(concurrentRegs.map((r) => r.courseId));

    const prerequisites = await CoursePrerequisite.findAll({
      where: { courseId: course.id },
      include: [{ model: Course, as: 'prerequisiteCourse' }],
      transaction,
    });
    const corequisites = await CourseCorequisite.findAll({
      where: { courseId: course.id },
      include: [{ model: Course, as: 'corequisiteCourse' }],
      transaction,
    });
    const equivalencies = await CourseEquivalency.findAll({
      transaction,
    });

    const prereqInput = {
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
    };

    const prereqResult = checkPrerequisitesAndCorequisites(prereqInput);
    if (!prereqResult.satisfied) {
      throw new RegistrationError(
        400,
        prereqResult.blockers.join(' '),
        prereqResult.blockers,
      );
    }

    // 6. Credit-hour / Overload limits (configurable, effective-dated)
    const currentCredits = concurrentRegs.reduce((sum, r) => sum + r.credits, 0);

    let regularMax = 18;
    let overloadMax = 21;
    let summerMax = 9;

    const degreeId = admissionRecord?.get('degreeId') as number | undefined;
    if (degreeId) {
      const today = new Date().toISOString().slice(0, 10);
      const rule = await ProgrammeStructureRule.findOne({
        where: {
          degreeTypeId: degreeId,
          status: 'PUBLISHED',
          effectiveFrom: { [Op.lte]: today },
          [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }],
        },
        order: [['effectiveFrom', 'DESC']],
        transaction,
      });

      if (rule) {
        if (rule.regularLoadMaximum) regularMax = rule.regularLoadMaximum;
        if (rule.regularLoadExceptionMaximum) overloadMax = rule.regularLoadExceptionMaximum;
        if (rule.summerLoadMaximum) summerMax = rule.summerLoadMaximum;
      }
    }

    const loadCheck = checkCreditHourLoad({
      currentRegisteredCredits: currentCredits,
      newCourseCredits: courseCredits,
      termType: semester.termType,
      maxRegularCredits: regularMax,
      maxOverloadCredits: overloadMax,
      maxSummerCredits: summerMax,
      isOverrideApproved: hasOverride,
      overrideReason: input.overrideReason,
    });

    if (!loadCheck.allowed) {
      throw new RegistrationError(
        400,
        loadCheck.reason ?? 'Credit hour load limit exceeded',
        [loadCheck.reason],
      );
    }

    // 7. Section seat check and waitlisting
    const registeredCount = await StudentCourseRegistration.count({
      where: {
        sectionId: section.id,
        status: 'REGISTERED',
      },
      transaction,
    });

    let regStatus: 'REGISTERED' | 'WAITLISTED' = 'REGISTERED';
    let waitlistPosition: number | null = null;

    if (registeredCount >= section.capacity) {
      if (!input.allowWaitlist) {
        throw new RegistrationError(
          409,
          `Section ${section.sectionCode} is full (capacity ${section.capacity}/${section.capacity}). Waitlist registration is available.`,
        );
      }
      regStatus = 'WAITLISTED';
      const maxPosition = await StudentCourseRegistration.max('waitlist_position', {
        where: { sectionId: section.id, status: 'WAITLISTED' },
        transaction,
      }) as number | null;
      waitlistPosition = (maxPosition ?? 0) + 1;
    }

    const registration = await StudentCourseRegistration.create({
      studentUserId: input.studentUserId,
      studentAdmissionRecordId: admissionRecord?.id ?? null,
      semesterId: semester.id,
      courseOfferingId: offering.id,
      sectionId: section.id,
      courseId: course.id,
      status: regStatus,
      registrationType,
      credits: courseCredits,
      waitlistPosition,
      attemptNumber,
      overrideApproved: hasOverride,
      overrideReason: hasOverride ? input.overrideReason ?? null : null,
      overrideBy: hasOverride ? (input.actorUserId ?? null) : null,
      registeredAt: new Date(),
      createdBy: input.actorUserId ?? null,
      updatedBy: input.actorUserId ?? null,
    }, { transaction });

    await audit(
      input.actorUserId ?? input.studentUserId,
      regStatus === 'REGISTERED' ? 'COURSE_REGISTERED' : 'COURSE_WAITLISTED',
      'StudentCourseRegistration',
      registration.id,
      {
        studentUserId: input.studentUserId,
        courseCode: course.code,
        sectionCode: section.sectionCode,
        status: regStatus,
        attemptNumber,
        credits: courseCredits,
        isOverload: loadCheck.isOverload,
      },
      transaction,
    );

    return {
      registration,
      status: regStatus,
      waitlistPosition,
      message: regStatus === 'REGISTERED'
        ? `Successfully registered for ${course.code} (Section ${section.sectionCode})`
        : `Added to waitlist for ${course.code} (Position ${waitlistPosition})`,
    };
  });
}

/**
 * Drops a course registration and automatically promotes the next waitlisted student if a seat opened.
 */
export async function dropStudentCourse(registrationId: number, actorUserId?: number | null): Promise<{ message: string; promotedStudentUserId?: number | null }> {
  return await sequelize.transaction(async (transaction: Transaction) => {
    const reg = await StudentCourseRegistration.findByPk(registrationId, { transaction });
    if (!reg) throw new RegistrationError(404, 'Course registration not found');
    if (['DROPPED', 'WITHDRAWN'].includes(reg.status)) {
      throw new RegistrationError(400, `Registration is already ${reg.status.toLowerCase()}`);
    }

    const wasRegistered = reg.status === 'REGISTERED';
    const sectionId = reg.sectionId;
    await reg.update({
      status: 'DROPPED',
      droppedAt: new Date(),
      updatedBy: actorUserId ?? null,
    }, { transaction });

    await audit(actorUserId ?? reg.studentUserId, 'COURSE_DROPPED', 'StudentCourseRegistration', reg.id, {
      sectionId,
      wasRegistered,
    }, transaction);

    // If dropped seat was an active seat, promote the next waitlisted student
    let promotedStudentUserId: number | null = null;
    if (wasRegistered) {
      const nextWaitlisted = await StudentCourseRegistration.findOne({
        where: {
          sectionId,
          status: 'WAITLISTED',
        },
        order: [['waitlist_position', 'ASC']],
        transaction,
      });

      if (nextWaitlisted) {
        await nextWaitlisted.update({
          status: 'REGISTERED',
          waitlistPosition: null,
          updatedBy: actorUserId ?? null,
        }, { transaction });

        promotedStudentUserId = nextWaitlisted.studentUserId;
        await audit(actorUserId ?? null, 'WAITLIST_AUTO_PROMOTED', 'StudentCourseRegistration', nextWaitlisted.id, {
          sectionId,
          studentUserId: nextWaitlisted.studentUserId,
        }, transaction);
      }
    }

    return {
      message: 'Course dropped successfully',
      promotedStudentUserId,
    };
  });
}

/**
 * Manually promotes a waitlisted registration (for staff/admin use).
 */
export async function promoteWaitlistStudent(registrationId: number, actorUserId?: number | null): Promise<StudentCourseRegistration> {
  return await sequelize.transaction(async (transaction: Transaction) => {
    const reg = await StudentCourseRegistration.findByPk(registrationId, { transaction });
    if (!reg) throw new RegistrationError(404, 'Waitlist registration not found');
    if (reg.status !== 'WAITLISTED') {
      throw new RegistrationError(400, `Registration is not waitlisted (current status: ${reg.status})`);
    }

    await reg.update({
      status: 'REGISTERED',
      waitlistPosition: null,
      updatedBy: actorUserId ?? null,
    }, { transaction });

    await audit(actorUserId ?? null, 'WAITLIST_MANUALLY_PROMOTED', 'StudentCourseRegistration', reg.id, {
      studentUserId: reg.studentUserId,
      sectionId: reg.sectionId,
    }, transaction);

    return reg;
  });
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
  return await sequelize.transaction(async (transaction: Transaction) => {
    const reg = await StudentCourseRegistration.findByPk(input.registrationId, { transaction });
    if (!reg) throw new RegistrationError(404, 'Registration not found');

    const newStatus = input.isPassing ? 'COMPLETED' : 'FAILED';
    await reg.update({
      grade: input.grade.toUpperCase().trim(),
      gradePoints: input.gradePoints,
      isPassing: input.isPassing,
      status: newStatus,
      updatedBy: input.actorUserId ?? null,
    }, { transaction });

    await audit(input.actorUserId ?? null, 'COURSE_GRADE_RECORDED', 'StudentCourseRegistration', reg.id, {
      grade: input.grade,
      gradePoints: input.gradePoints,
      isPassing: input.isPassing,
      status: newStatus,
    }, transaction);

    return reg;
  });
}

/**
 * Evaluates and persists a student's semester progression.
 */
export async function evaluateStudentProgression(studentUserId: number, semesterId: number, actorUserId?: number | null): Promise<StudentSemesterProgression> {
  return await sequelize.transaction(async (transaction: Transaction) => {
    const currentRegs = await StudentCourseRegistration.findAll({
      where: {
        studentUserId,
        semesterId,
        status: { [Op.in]: ['COMPLETED', 'FAILED'] },
      },
      transaction,
    });

    const historicalRegs = await StudentCourseRegistration.findAll({
      where: {
        studentUserId,
        semesterId: { [Op.ne]: semesterId },
        status: { [Op.in]: ['COMPLETED', 'FAILED'] },
      },
      transaction,
    });

    // Check prior consecutive probations
    const priorProgressions = await StudentSemesterProgression.findAll({
      where: { studentUserId, semesterId: { [Op.ne]: semesterId } },
      order: [['semesterNumber', 'DESC']],
      transaction,
    });
    const lastProgression = priorProgressions[0];
    const prevProbations = lastProgression?.status === 'PROBATION' ? 1 : 0;
    const semesterNumber = (lastProgression?.semesterNumber ?? 0) + 1;

    const today = new Date().toISOString().slice(0, 10);
    const policyRows = await AcademicPolicyVersion.findAll({ where: { status: 'PUBLISHED', effectiveFrom: { [Op.lte]: today }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }] }, include: [{ model: AcademicPolicy, as: 'policy', where: { category: { [Op.in]: ['PROMOTION', 'ACADEMIC_PROBATION'] }, isActive: true }, required: true }], order: [['effectiveFrom', 'DESC']], transaction });
    const promotion = policyRows.find((row) => (row.get('policy') as AcademicPolicy).category === 'PROMOTION');
    const probation = policyRows.find((row) => (row.get('policy') as AcademicPolicy).category === 'ACADEMIC_PROBATION');
    const promotionConfig = promotion?.configuration ?? {};
    const probationConfig = probation?.configuration ?? {};
    const minimumPassingCgpa = Number(promotionConfig.minimumGpa);
    const probationThresholdCgpa = Number(probationConfig.gpaThreshold);
    const suspensionProbationCount = Number(probationConfig.suspensionAfterProbations);
    if (!promotion || !probation || !Number.isFinite(minimumPassingCgpa) || !Number.isFinite(probationThresholdCgpa) || !Number.isFinite(suspensionProbationCount) || suspensionProbationCount <= 0) throw new RegistrationError(409, 'Published effective PROMOTION and ACADEMIC_PROBATION policies with minimumGpa, gpaThreshold and suspensionAfterProbations are required before progression can be evaluated.');
    const evaluation = evaluateSemesterProgression({
      currentSemesterRegistrations: currentRegs.map((r) => ({
        courseId: r.courseId,
        credits: r.credits,
        grade: r.grade,
        gradePoints: r.gradePoints,
        isPassing: r.isPassing,
        attemptNumber: r.attemptNumber,
        semesterId: r.semesterId,
      })),
      allHistoricalRegistrations: historicalRegs.map((r) => ({
        courseId: r.courseId,
        credits: r.credits,
        grade: r.grade,
        gradePoints: r.gradePoints,
        isPassing: r.isPassing,
        attemptNumber: r.attemptNumber,
        semesterId: r.semesterId,
      })),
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
      studentUserId,
      semesterId,
      gpa: evaluation.semesterGpa,
      cgpa: evaluation.cumulativeCgpa,
      status: evaluation.status,
    }, transaction);

    return progressionRow;
  });
}

/**
 * Checks programme completion for a student against their published curriculum.
 */
export async function checkStudentProgrammeCompletion(studentUserId: number): Promise<ProgrammeCompletionResult> {
  const admissionRecord = await StudentAdmissionRecord.findOne({
    where: { studentUserId },
  });

  if (!admissionRecord) {
    throw new RegistrationError(404, 'Student admission record not found');
  }

  // Get all curriculum courses
  const curriculumAllocations = await CurriculumCourse.findAll({
    include: [{ model: Course, as: 'course' }],
  });

  const curriculumVersionId = admissionRecord.get('curriculumVersionId') as number;
  const semRows = await CurriculumSemester.findAll({
    where: { curriculumVersionId },
    attributes: ['id'],
  });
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

  // Elective groups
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

  // Academic record
  const allRegistrations = await StudentCourseRegistration.findAll({
    where: {
      studentUserId,
      status: { [Op.in]: ['COMPLETED', 'FAILED'] },
    },
  });

  const academicRecord = allRegistrations.map((r) => ({
    courseId: r.courseId,
    credits: r.credits,
    gradePoints: r.gradePoints,
    isPassing: r.isPassing,
  }));

  // Compute current CGPA
  const progression = await StudentSemesterProgression.findOne({
    where: { studentUserId },
    order: [['semesterNumber', 'DESC']],
  });
  const currentCgpa = progression?.cgpa ?? 0;

  // Published required credits
  const programId = admissionRecord.get('programId') as number;
  const program = await Program.findByPk(programId);
  const requiredCredits = program?.creditHours ?? 130;

  return evaluateProgrammeCompletion({
    requiredCredits,
    minimumCgpa: 2.0,
    curriculumCourses,
    electiveGroups,
    academicRecord,
    currentCgpa,
  });
}
