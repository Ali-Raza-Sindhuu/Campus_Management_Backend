import type { Request, Response } from 'express';
import { z } from 'zod';
import { Course, Semester } from '../../../../models/index.js';
import { CourseOffering, CourseOfferingSection } from '../../structure/models/academicStructure.js';
import { StudentCourseRegistration, StudentSemesterProgression } from '../models/studentRegistration.js';
import { actorId, conflict, fail, idSchema, notFound, ok, paramId } from '../../../../lib/apiHelpers.js';
import {
  checkStudentProgrammeCompletion,
  dropStudentCourse,
  evaluateStudentProgression,
  promoteWaitlistStudent,
  recordCourseGrade,
  registerStudentForCourse,
  decideAdvisorApproval,
  RegistrationError,
  registerStudentForCoursesBulk,
} from '../services/registrationService.js';

const studentRegisterSchema = z.object({
  offeringId: idSchema,
  sectionId: idSchema,
  allowWaitlist: z.boolean().optional(),
}).strict();

const adminRegisterSchema = z.object({
  studentUserId: idSchema,
  offeringId: idSchema,
  sectionId: idSchema,
  allowWaitlist: z.boolean().optional(),
  overrideApproved: z.boolean().optional(),
  overrideReason: z.string().trim().max(1000).optional(),
}).strict();

const gradeSchema = z.object({
  grade: z.string().trim().min(1).max(10),
  gradePoints: z.coerce.number().min(0).max(4),
  isPassing: z.boolean(),
}).strict();

const evaluateProgressionSchema = z.object({
  semesterId: idSchema,
}).strict();

interface SectionWithCounts {
  id: number;
  offeringId: number;
  sectionCode: string;
  capacity: number;
  status: string;
  enrolledCount: number;
  waitlistCount: number;
  availableSeats: number;
}

/**
 * Browse available offerings for registration in a semester.
 */
export async function browseOfferings(request: Request, response: Response): Promise<void> {
  const semesterId = paramId(request, 'semesterId') ?? (request.query.semesterId ? Number(request.query.semesterId) : undefined);
  if (!semesterId) return fail(response, 'semesterId is required');

  const offerings = await CourseOffering.findAll({
    where: { semesterId, status: 'OPEN' },
    include: [
      { model: Course, as: 'course' },
      {
        model: CourseOfferingSection,
        as: 'sections',
        where: { status: 'OPEN' },
        required: false,
      },
    ],
  });

  const sectionIds: number[] = [];
  for (const offering of offerings) {
    const sections = (offering.get('sections') as CourseOfferingSection[] | undefined) ?? [];
    for (const section of sections) sectionIds.push(section.id);
  }

  const registrations = await StudentCourseRegistration.findAll({
    where: {
      sectionId: sectionIds,
      status: ['REGISTERED', 'WAITLISTED'],
    },
  });

  const regMap = new Map<number, { registered: number; waitlisted: number }>();
  for (const reg of registrations) {
    if (!regMap.has(reg.sectionId)) regMap.set(reg.sectionId, { registered: 0, waitlisted: 0 });
    const stats = regMap.get(reg.sectionId)!;
    if (reg.status === 'REGISTERED') stats.registered += 1;
    else if (reg.status === 'WAITLISTED') stats.waitlisted += 1;
  }

  const result = offerings.map((offering) => {
    const raw = offering.toJSON() as Record<string, unknown>;
    const sections = (offering.get('sections') as CourseOfferingSection[] | undefined) ?? [];
    const formattedSections: SectionWithCounts[] = sections.map((sec) => {
      const stats = regMap.get(sec.id) ?? { registered: 0, waitlisted: 0 };
      return {
        id: sec.id,
        offeringId: sec.offeringId,
        sectionCode: sec.sectionCode,
        capacity: sec.capacity,
        status: sec.status,
        enrolledCount: stats.registered,
        waitlistCount: stats.waitlisted,
        availableSeats: Math.max(0, sec.capacity - stats.registered),
      };
    });
    raw.sections = formattedSections;
    return raw;
  });

  ok(response, 'Available course offerings retrieved', result);
}

/**
 * Student registers for a course offering section.
 */
export async function studentRegisterCourse(request: Request, response: Response): Promise<void> {
  const studentUserId = request.authenticatedUser?.id;
  if (!studentUserId) return fail(response, 'Unauthorized', [], 401);

  const parsed = studentRegisterSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid registration input', parsed.error.issues);

  try {
    const result = await registerStudentForCourse({
      studentUserId,
      offeringId: parsed.data.offeringId,
      sectionId: parsed.data.sectionId,
      allowWaitlist: parsed.data.allowWaitlist,
      actorUserId: studentUserId,
    });
    ok(response, result.message, result, {}, 201);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      if (error.status === 409) return conflict(response, error.message);
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

/**
 * Admin registers a student with optional authorized overload override.
 */
export async function adminRegisterCourse(request: Request, response: Response): Promise<void> {
  const parsed = adminRegisterSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid admin registration input', parsed.error.issues);

  try {
    const result = await registerStudentForCourse({
      studentUserId: parsed.data.studentUserId,
      offeringId: parsed.data.offeringId,
      sectionId: parsed.data.sectionId,
      allowWaitlist: parsed.data.allowWaitlist,
      overrideApproved: parsed.data.overrideApproved,
      overrideReason: parsed.data.overrideReason,
      actorUserId: actorId(request),
    });
    ok(response, result.message, result, {}, 201);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      if (error.status === 409) return conflict(response, error.message);
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

export async function bulkAdminRegisterCourses(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    studentUserId: idSchema,
    sections: z.array(z.object({
      offeringId: idSchema,
      sectionId: idSchema,
      allowWaitlist: z.boolean().optional(),
    }).strict()).min(1).max(20),
    overrideApproved: z.boolean().optional(),
    overrideReason: z.string().trim().max(1000).optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid bulk registration input', parsed.error.issues);
  try {
    const result = await registerStudentForCoursesBulk({
      ...parsed.data,
      actorUserId: actorId(request),
    });
    ok(response, 'Bulk registration completed', result);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      if (error.status === 409) return conflict(response, error.message);
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

/**
 * Drop a course registration.
 */
export async function dropCourse(request: Request, response: Response): Promise<void> {
  const regId = paramId(request);
  if (!regId) return fail(response, 'Registration ID is required');

  const reg = await StudentCourseRegistration.findByPk(regId);
  if (!reg) return notFound(response, 'Registration not found');

  const currentUserId = request.authenticatedUser?.id;
  const isAdmin = ['SUPER_ADMIN', 'ADMIN'].includes(request.authenticatedRole?.name ?? '');
  if (!isAdmin && reg.studentUserId !== currentUserId) {
    return fail(response, 'Forbidden', [], 403);
  }

  try {
    const result = await dropStudentCourse(regId, actorId(request));
    ok(response, result.message, result);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

export async function decideRegistrationAdvisorApproval(request: Request, response: Response): Promise<void> {
  const registrationId = paramId(request, 'id');
  const parsed = z.object({ decision: z.enum(['APPROVE', 'REJECT']), notes: z.string().trim().max(2000).nullable().optional() }).strict().safeParse(request.body);
  if (!registrationId || !parsed.success) return fail(response, 'Invalid advisor decision', parsed.success ? [] : parsed.error.issues);
  try {
    const result = await decideAdvisorApproval({ registrationId, decision: parsed.data.decision, notes: parsed.data.notes, actorUserId: actorId(request) ?? 0, isAdmin: ['SUPER_ADMIN', 'ADMIN'].includes(request.authenticatedRole?.name ?? '') });
    ok(response, 'Advisor decision recorded', result);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) return fail(response, error.message, error.errors, error.status);
    throw error;
  }
}

/**
 * Promote waitlisted student (Admin/Staff only).
 */
export async function promoteWaitlist(request: Request, response: Response): Promise<void> {
  const regId = paramId(request);
  if (!regId) return fail(response, 'Registration ID is required');

  try {
    const reg = await promoteWaitlistStudent(regId, actorId(request));
    ok(response, 'Waitlisted student successfully promoted to registered', reg);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

/**
 * Record a course grade.
 */
export async function submitCourseGrade(request: Request, response: Response): Promise<void> {
  const regId = paramId(request);
  if (!regId) return fail(response, 'Registration ID is required');

  const parsed = gradeSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid grade data', parsed.error.issues);

  try {
    const reg = await recordCourseGrade({
      registrationId: regId,
      grade: parsed.data.grade,
      gradePoints: parsed.data.gradePoints,
      isPassing: parsed.data.isPassing,
      actorUserId: actorId(request),
    });
    ok(response, 'Course grade recorded', reg);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

/**
 * List student registrations.
 */
export async function listStudentRegistrations(request: Request, response: Response): Promise<void> {
  let studentUserId = request.authenticatedUser?.id;
  const isAdmin = ['SUPER_ADMIN', 'ADMIN'].includes(request.authenticatedRole?.name ?? '');

  if (isAdmin && request.params.studentId) {
    studentUserId = Number(request.params.studentId);
  }

  if (!studentUserId) return fail(response, 'Unauthorized', [], 401);

  const semesterId = request.query.semesterId ? Number(request.query.semesterId) : undefined;
  const rows = await StudentCourseRegistration.findAll({
    where: {
      studentUserId,
      ...(semesterId ? { semesterId } : {}),
    },
    include: [
      { model: Course, as: 'course' },
      { model: Semester, as: 'semester' },
      { model: CourseOfferingSection, as: 'section' },
    ],
    order: [['semesterId', 'DESC'], ['attemptNumber', 'ASC']],
  });

  ok(response, 'Student registrations retrieved', rows);
}

/**
 * Evaluate progression for a student in a semester.
 */
export async function evaluateProgression(request: Request, response: Response): Promise<void> {
  const studentUserId = paramId(request, 'studentId') ?? request.authenticatedUser?.id;
  if (!studentUserId) return fail(response, 'Student ID is required');

  const parsed = evaluateProgressionSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid semester input', parsed.error.issues);

  try {
    const progression = await evaluateStudentProgression(studentUserId, parsed.data.semesterId, actorId(request));
    ok(response, 'Semester progression evaluated', progression);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}

/**
 * List progressions for a student.
 */
export async function listStudentProgressions(request: Request, response: Response): Promise<void> {
  let studentUserId = request.authenticatedUser?.id;
  const isAdmin = ['SUPER_ADMIN', 'ADMIN'].includes(request.authenticatedRole?.name ?? '');
  if (isAdmin && request.params.studentId) {
    studentUserId = Number(request.params.studentId);
  }
  if (!studentUserId) return fail(response, 'Unauthorized', [], 401);

  const rows = await StudentSemesterProgression.findAll({
    where: { studentUserId },
    include: [{ model: Semester, as: 'semester' }],
    order: [['semesterNumber', 'ASC']],
  });

  ok(response, 'Student progressions retrieved', rows);
}

/**
 * Check programme completion status.
 */
export async function checkCompletion(request: Request, response: Response): Promise<void> {
  let studentUserId = request.authenticatedUser?.id;
  const isAdmin = ['SUPER_ADMIN', 'ADMIN'].includes(request.authenticatedRole?.name ?? '');
  if (isAdmin && request.params.studentId) {
    studentUserId = Number(request.params.studentId);
  }
  if (!studentUserId) return fail(response, 'Unauthorized', [], 401);

  try {
    const completion = await checkStudentProgrammeCompletion(studentUserId);
    ok(response, 'Programme completion check evaluated', completion);
  } catch (error: unknown) {
    if (error instanceof RegistrationError) {
      return fail(response, error.message, error.errors, error.status);
    }
    throw error;
  }
}
