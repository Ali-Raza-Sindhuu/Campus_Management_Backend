import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import {
  AcademicCalendarEvent,
  Course,
  CourseCorequisite,
  CourseEquivalency,
  CoursePrerequisite,
  CurriculumCourse,
  CurriculumSemester,
  GradingSystemVersion,
  Semester,
  User,
} from '../../../../models/index.js';
import {
  CourseOffering,
  CourseOfferingSection,
  ProgrammeCohort,
  ProgrammeStructureRule,
} from '../../structure/models/academicStructure.js';
import { StudentAdmissionRecord } from '../../../admissions/index.js';
import {
  RegistrationSettings,
  StudentCourseRegistration,
  StudentSemesterProgression,
} from '../models/studentRegistration.js';
import { getFeeClearance, type FeeClearanceResult } from '../../../finance/index.js';
import { getStudentStatus } from '../../../../services/studentStatus.js';
import { getActiveHolds } from '../../../admissions/student-records/services/holdService.js';
import { checkCreditHourLoad } from './overloadEngine.js';
import { checkPrerequisitesAndCorequisites } from './prerequisiteEngine.js';
import { resolveGradingScheme } from '../../assessment/services/gradingSchemeService.js';

export type AcademicStanding = 'GOOD' | 'PROBATION' | 'SUSPENDED';

export interface TimetableSlotSummary {
  id: number;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  classType: string;
  roomId: number;
  sectionId: number;
}

export interface WindowState {
  registrationOpen: boolean;
  addDropOpen: boolean;
  registrationStartsAt: Date | null;
  registrationEndsAt: Date | null;
  addDropStartsAt: Date | null;
  addDropEndsAt: Date | null;
  serverTime: Date;
}

export interface EligibilityResult {
  eligible: boolean;
  reasons: string[];
  studentStatus: string | null;
  feeClearance: FeeClearanceResult;
  standing: AcademicStanding;
  windows: WindowState;
  cohortId: number | null;
  programId: number | null;
  curriculumVersionId: number | null;
  credits: {
    current: number;
    min: number;
    max: number;
    overloadMax: number;
  };
}

/**
 * Clean hook for Day 5 progression/standing integration.
 * Reads latest StudentSemesterProgression if present; defaults to 'GOOD'.
 */
export async function getAcademicStanding(
  studentUserId: number,
  transaction?: Transaction,
): Promise<AcademicStanding> {
  const sisStanding = await import('../../../admissions/student-records/services/standingService.js');
  const authoritative = await sisStanding.latestStanding(studentUserId, transaction);
  if (authoritative !== 'GOOD') return authoritative === 'SUSPENSION_REVIEW' || authoritative === 'DISMISSAL_REVIEW' ? 'SUSPENDED' : authoritative === 'PROBATION' ? 'PROBATION' : 'GOOD';
  const latest = await StudentSemesterProgression.findOne({
    where: { studentUserId },
    order: [['semesterNumber', 'DESC']],
    transaction,
  });
  if (!latest) return 'GOOD';
  if (latest.status === 'SUSPENDED') return 'SUSPENDED';
  if (latest.status === 'PROBATION') return 'PROBATION';
  return 'GOOD';
}

export async function loadRegistrationSettings(transaction?: Transaction): Promise<RegistrationSettings> {
  let row = await RegistrationSettings.findOne({ order: [['id', 'ASC']], transaction });
  if (!row) {
    try {
      row = await RegistrationSettings.create(
        {
          advisorApprovalRequired: false,
          waitlistEnabled: true,
          maxRepeatAttempts: 3,
          dropRefundAfterDeadline: false,
          perCreditFeeAmount: 0,
          version: 0,
        },
        { transaction },
      );
    } catch {
      row = await RegistrationSettings.findOne({ order: [['id', 'ASC']], transaction });
    }
  }
  if (!row) throw new Error('Unable to initialize registration_settings');
  return row;
}

export async function getServerNow(transaction?: Transaction): Promise<Date> {
  const [row] = await sequelize.query<{ now: Date | string }>('SELECT NOW() AS now', {
    type: QueryTypes.SELECT,
    transaction,
  });
  return row?.now ? new Date(row.now) : new Date();
}

export async function resolveWindowStatus(semesterId: number, transaction?: Transaction): Promise<WindowState> {
  const now = await getServerNow(transaction);
  const events = await AcademicCalendarEvent.findAll({
    where: {
      semesterId,
      windowType: { [Op.in]: ['REGISTRATION', 'ADD_DROP'] },
    },
    order: [['startsAt', 'ASC']],
    transaction,
  });

  const regWin =
    events.find((e) => e.windowType === 'REGISTRATION' && e.startsAt <= now && e.endsAt >= now) ??
    events.find((e) => e.windowType === 'REGISTRATION');
  const addDropWin =
    events.find((e) => e.windowType === 'ADD_DROP' && e.startsAt <= now && e.endsAt >= now) ??
    events.find((e) => e.windowType === 'ADD_DROP');

  return {
    registrationOpen: Boolean(regWin && regWin.startsAt <= now && regWin.endsAt >= now),
    addDropOpen: Boolean(addDropWin && addDropWin.startsAt <= now && addDropWin.endsAt >= now),
    registrationStartsAt: regWin?.startsAt ?? null,
    registrationEndsAt: regWin?.endsAt ?? null,
    addDropStartsAt: addDropWin?.startsAt ?? null,
    addDropEndsAt: addDropWin?.endsAt ?? null,
    serverTime: now,
  };
}

export async function getSectionTimetableSlots(
  sectionIds: number[],
  transaction?: Transaction,
): Promise<TimetableSlotSummary[]> {
  if (sectionIds.length === 0) return [];
  return sequelize.query<TimetableSlotSummary>(
    `SELECT ats.id, ats.day_of_week AS dayOfWeek, ats.start_time AS startTime, ats.end_time AS endTime,
            ats.class_type AS classType, ats.room_id AS roomId, si.section_id AS sectionId
     FROM academic_timetable_slots ats
     JOIN section_instructors si ON si.id = ats.section_instructor_id
     WHERE si.section_id IN (:sectionIds)
       AND ats.status <> 'CANCELLED'
       AND si.status <> 'CANCELLED'`,
    {
      replacements: { sectionIds },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
}

export function slotsOverlap(a: TimetableSlotSummary, b: TimetableSlotSummary): boolean {
  if (a.dayOfWeek !== b.dayOfWeek) return false;
  return a.startTime < b.endTime && b.startTime < a.endTime;
}

export async function resolveCreditLimits(
  degreeId: number | null | undefined,
  standing: AcademicStanding,
  transaction?: Transaction,
  studentUserId?: number,
): Promise<{ min: number; max: number; overloadMax: number; summerMax: number }> {
  let min = 9;
  let max = 18;
  let overloadMax = 21;
  let summerMax = 9;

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
      if (rule.regularLoadMinimum) min = rule.regularLoadMinimum;
      if (rule.regularLoadMaximum) max = rule.regularLoadMaximum;
      if (rule.regularLoadExceptionMaximum) overloadMax = rule.regularLoadExceptionMaximum;
      if (rule.summerLoadMaximum) summerMax = rule.summerLoadMaximum;
    }
  }

  if (standing === 'PROBATION') {
    max = Math.min(max, Math.max(min, 12));
    overloadMax = max;
    if (studentUserId) {
      const sisStanding = await import('../../../admissions/student-records/services/standingService.js');
      max = await sisStanding.probationCreditLimit(studentUserId, max, transaction);
      overloadMax = Math.min(overloadMax, max);
    }
  }

  return { min, max, overloadMax, summerMax };
}

export async function resolveGradingRulesForProgram(
  programId: number | null | undefined,
  admissionSessionId: number | null | undefined,
  transaction?: Transaction,
): Promise<{ version: GradingSystemVersion | null; passingGrades: Set<string> }> {
  if (!programId) return { version: null, passingGrades: new Set() };
  const scheme = await resolveGradingScheme({ programId, admissionSessionId }, transaction);
  return {
    version: scheme.version,
    passingGrades: new Set(scheme.entries.filter((scale) => scale.isPassing).map((scale) => scale.grade.toUpperCase().trim())),
  };
}

export async function checkStudentEligibility(input: {
  studentUserId: number;
  semesterId: number;
  transaction?: Transaction;
}): Promise<EligibilityResult> {
  const { studentUserId, semesterId, transaction } = input;
  const reasons: string[] = [];

  const student = await User.findByPk(studentUserId, { transaction });
  if (!student || !student.isActive) {
    reasons.push('Student user account is missing or inactive.');
  }

  const studentStatus = await getStudentStatus(studentUserId, transaction);
  if (studentStatus !== 'ACTIVE') {
    reasons.push(
      studentStatus
        ? `Student status ${studentStatus} does not permit course registration.`
        : 'Student status has not been established.',
    );
  }
  const holds = await getActiveHolds(studentUserId, transaction);
  for (const hold of holds.filter((row) => [1, true, '1'].includes(row.blocks_registration))) reasons.push(`Active ${hold.hold_type} hold blocks course registration: ${hold.reason}`);

  const feeClearance = await getFeeClearance(studentUserId, semesterId, transaction);
  if (!feeClearance.cleared) {
    reasons.push(
      `Fee clearance required (due: ${feeClearance.dueAmount}, overdue challans: ${feeClearance.overdueChallans}).`,
    );
  }

  const admissionRecord = await StudentAdmissionRecord.findOne({
    where: { studentUserId },
    transaction,
  });

  const cohortId = (admissionRecord?.get('cohortId') as number | null | undefined) ?? null;
  let curriculumVersionId = (admissionRecord?.get('curriculumVersionId') as number | null | undefined) ?? null;
  if (cohortId) {
    const cohort = await ProgrammeCohort.findByPk(cohortId, { transaction });
    if (cohort) {
      if (cohort.status !== 'ACTIVE') {
        reasons.push(`Cohort ${cohort.code} is not active (${cohort.status}).`);
      }
      if (!curriculumVersionId) curriculumVersionId = cohort.curriculumVersionId;
    }
  }

  const standing = await getAcademicStanding(studentUserId, transaction);
  if (standing === 'SUSPENDED') {
    reasons.push('Student is academically suspended.');
  }

  const windows = await resolveWindowStatus(semesterId, transaction);
  if (!windows.registrationOpen && !windows.addDropOpen) {
    reasons.push('Registration and add/drop windows are currently closed.');
  }

  const concurrentRegs = await StudentCourseRegistration.findAll({
    where: { studentUserId, semesterId, status: 'REGISTERED' },
    transaction,
  });
  const currentCredits = concurrentRegs.reduce((sum, r) => sum + Number(r.credits ?? 0), 0);
  const degreeId = (admissionRecord?.get('degreeId') as number | null | undefined) ?? null;
  const limits = await resolveCreditLimits(degreeId, standing, transaction, studentUserId);

  return {
    eligible: reasons.length === 0,
    reasons,
    studentStatus,
    feeClearance,
    standing,
    windows,
    cohortId,
    programId: (admissionRecord?.get('programId') as number | null | undefined) ?? null,
    curriculumVersionId,
    credits: {
      current: currentCredits,
      min: limits.min,
      max: limits.max,
      overloadMax: limits.overloadMax,
    },
  };
}

export async function getStudentOfferingsWithFlags(
  studentUserId: number,
  semesterId: number,
) {
  const eligibility = await checkStudentEligibility({ studentUserId, semesterId });
  const semester = await Semester.findByPk(semesterId);
  if (!semester) throw new Error('Semester not found');

  const offerings = await CourseOffering.findAll({
    where: {
      semesterId,
      status: 'OPEN',
      ...(eligibility.programId ? { [Op.or]: [{ programId: eligibility.programId }, { programId: null }] } : {}),
    },
    include: [
      { model: Course, as: 'course' },
      { model: CourseOfferingSection, as: 'sections', where: { status: 'OPEN' }, required: false },
    ],
  });

  // Curriculum filter
  let allowedCourseIds: Set<number> | null = null;
  if (eligibility.curriculumVersionId) {
    const semRows = await CurriculumSemester.findAll({
      where: { curriculumVersionId: eligibility.curriculumVersionId },
      attributes: ['id'],
    });
    const semIds = semRows.map((s) => s.id);
    if (semIds.length > 0) {
      const ccs = await CurriculumCourse.findAll({ where: { curriculumSemesterId: semIds } });
      allowedCourseIds = new Set(ccs.map((c) => c.courseId));
    }
  }

  const validOfferings = offerings.filter((o) => {
    if (o.curriculumVersionId && eligibility.curriculumVersionId && o.curriculumVersionId !== eligibility.curriculumVersionId) {
      return false;
    }
    if (allowedCourseIds && o.offeringPurpose === 'REGULAR' && !allowedCourseIds.has(o.courseId)) {
      return false;
    }
    return true;
  });

  const allRegs = await StudentCourseRegistration.findAll({ where: { studentUserId } });
  const passedCourseIds = new Set(allRegs.filter((r) => r.status === 'COMPLETED' && r.isPassing).map((r) => r.courseId));
  const currentRegs = allRegs.filter((r) => r.semesterId === semesterId && r.status === 'REGISTERED');
  const concurrentCourseIds = new Set(currentRegs.map((r) => r.courseId));
  const currentSectionIds = currentRegs.map((r) => r.sectionId);
  const currentSlots = await getSectionTimetableSlots(currentSectionIds);

  const allSectionIds = validOfferings.flatMap((o) =>
    ((o.get('sections') as CourseOfferingSection[] | undefined) ?? []).map((s) => s.id),
  );
  const candidateSlots = await getSectionTimetableSlots(allSectionIds);
  const slotsBySection = new Map<number, TimetableSlotSummary[]>();
  for (const s of candidateSlots) {
    if (!slotsBySection.has(s.sectionId)) slotsBySection.set(s.sectionId, []);
    slotsBySection.get(s.sectionId)!.push(s);
  }

  const equivalencies = await CourseEquivalency.findAll();

  const items = [];
  for (const offering of validOfferings) {
    const course = offering.get('course') as Course;
    const sections = (offering.get('sections') as CourseOfferingSection[] | undefined) ?? [];

    const [prereqs, coreqs] = await Promise.all([
      CoursePrerequisite.findAll({
        where: { courseId: offering.courseId },
        include: [{ model: Course, as: 'prerequisiteCourse' }],
      }),
      CourseCorequisite.findAll({
        where: { courseId: offering.courseId },
        include: [{ model: Course, as: 'corequisiteCourse' }],
      }),
    ]);

    const prereqCheck = checkPrerequisitesAndCorequisites({
      courseId: offering.courseId,
      passedCourseIds,
      concurrentCourseIds,
      prerequisites: prereqs.map((p) => {
        const pc = p.get('prerequisiteCourse') as Course | undefined;
        return {
          courseId: p.courseId,
          prerequisiteCourseId: p.prerequisiteCourseId,
          isMandatory: p.isMandatory,
          prereqCode: pc?.code,
          prereqName: pc?.name,
        };
      }),
      corequisites: coreqs.map((c) => {
        const cc = c.get('corequisiteCourse') as Course | undefined;
        return {
          courseId: c.courseId,
          corequisiteCourseId: c.corequisiteCourseId,
          isMandatory: c.isMandatory,
          coreqCode: cc?.code,
          coreqName: cc?.name,
        };
      }),
      equivalencies: equivalencies.map((e) => ({
        courseId: e.courseId,
        equivalentCourseId: e.equivalentCourseId,
        equivalencyType: e.equivalencyType,
      })),
    });

    const loadCheck = checkCreditHourLoad({
      currentRegisteredCredits: eligibility.credits.current,
      newCourseCredits: course?.creditHours ?? 3,
      termType: semester.termType,
      maxRegularCredits: eligibility.credits.max,
      maxOverloadCredits: eligibility.credits.overloadMax,
      maxSummerCredits: 9,
      isOverrideApproved: false,
    });

    items.push({
      ...offering.toJSON(),
      alreadyRegistered: concurrentCourseIds.has(offering.courseId),
      alreadyPassed: passedCourseIds.has(offering.courseId),
      unmetPrerequisites: prereqCheck.blockers,
      creditLimitExceeded: !loadCheck.allowed,
      sections: sections.map((sec) => {
        const secSlots = slotsBySection.get(sec.id) ?? [];
        const conflictingSlots = secSlots.filter((cs) => currentSlots.some((cur) => slotsOverlap(cs, cur)));
        return {
          ...sec.toJSON(),
          seatsLeft: Math.max(0, sec.capacity - Number(sec.enrolledCount ?? 0)),
          hasTimeConflict: conflictingSlots.length > 0,
          conflictingSlots,
          timetableSlots: secSlots,
        };
      }),
    });
  }

  return { eligibility, offerings: items };
}
