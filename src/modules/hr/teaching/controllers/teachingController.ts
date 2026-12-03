import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  HrCourseCompetency,
  SectionInstructor,
  HrOverloadRequest,
  ThesisSupervision,
} from '../models/teaching.js';
import { getEmployeeWorkload, assignSectionInstructor } from '../services/teachingService.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { QueryTypes } from 'sequelize';

// ---- TEACHING AREAS & COMPETENCIES ----
export async function listCompetenciesHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rows = await HrCourseCompetency.findAll({ where: { employeeId } });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function proposeCompetencyHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const { courseId } = parseBody(z.object({ courseId: z.number().int().positive() }).strict(), request.body);
  const comp = await HrCourseCompetency.create({
    employeeId,
    courseId,
    status: 'PROPOSED',
  });
  created(response, 'Competency proposed', comp.toJSON());
}

export async function approveCompetencyHandler(request: Request, response: Response): Promise<void> {
  const compId = paramId(request, 'competencyId');
  const comp = await HrCourseCompetency.findByPk(compId);
  if (!comp) throw new HrError('Competency not found', 404);

  await comp.update({
    status: 'APPROVED',
    approvedBy: request.authenticatedUser?.id ?? null,
    approvedAt: new Date(),
  });
  ok(response, 'Competency approved', comp.toJSON());
}

// ---- SECTION INSTRUCTORS ----
export async function listSectionInstructorsHandler(request: Request, response: Response): Promise<void> {
  const sectionId = request.query.sectionId ? Number(request.query.sectionId) : undefined;
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (sectionId) where.sectionId = sectionId;
  if (employeeId) where.employeeId = employeeId;

  const rows = await SectionInstructor.findAll({ where, order: [['startDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function assignInstructorHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      sectionId: z.number().int().positive(),
      employeeId: z.number().int().positive(),
      role: z.enum(['LEAD', 'CO_INSTRUCTOR', 'LAB_INSTRUCTOR', 'TEACHING_ASSISTANT']),
      creditShare: z.number().positive(),
      contactHoursPerWeek: z.number().positive().optional(),
      startDate: z.string().date(),
      overrideReason: z.string().optional(),
    }).strict(),
    request.body
  );

  const result = await assignSectionInstructor({
    ...data,
    actorUserId: request.authenticatedUser?.id ?? null,
  });

  created(response, 'Instructor assigned to section', result);
}

// ---- WORKLOAD & OVERLOAD ----
export async function getWorkloadHandler(request: Request, response: Response): Promise<void> {
  const employeeId = Number(request.query.employeeId);
  const semesterId = Number(request.query.semesterId);
  if (!employeeId || !semesterId) {
    throw new HrError('employeeId and semesterId query parameters are required', 400);
  }

  const result = await getEmployeeWorkload(employeeId, semesterId);
  ok(response, 'OK', result);
}

export async function requestOverloadHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      semesterId: z.number().int().positive(),
      requestedCreditHours: z.number().positive(),
      reason: z.string().min(5),
    }).strict(),
    request.body
  );

  const req = await HrOverloadRequest.create({ ...data, status: 'REQUESTED' });
  created(response, 'Overload requested', req.toJSON());
}

export async function approveOverloadHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const req = await HrOverloadRequest.findByPk(id);
  if (!req) throw new HrError('Overload request not found', 404);

  await req.update({
    status: 'APPROVED',
    decidedBy: request.authenticatedUser?.id ?? null,
    decidedAt: new Date(),
  });

  ok(response, 'Overload approved', req.toJSON());
}

// ---- SUPERVISIONS & ADVISORS ----
export async function listSupervisionsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (employeeId) where.employeeId = employeeId;
  const rows = await ThesisSupervision.findAll({ where });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createSupervisionHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      supervisionRole: z.enum(['SUPERVISOR', 'CO_SUPERVISOR']),
      level: z.enum(['MS_MPHIL', 'PHD']),
      studentUserId: z.number().int().positive().optional(),
      thesisTitle: z.string().min(1),
      startDate: z.string().date(),
      creditHoursPerSemester: z.number().positive().optional(),
    }).strict(),
    request.body
  );

  const sup = await ThesisSupervision.create({ ...data, status: 'ACTIVE' });
  created(response, 'Thesis supervision created', sup.toJSON());
}

// ---- OPERATIONAL UNASSIGNED SECTIONS VIEW ----
export async function getUnassignedSectionsHandler(_request: Request, response: Response): Promise<void> {
  const hasAcademic = await sequelize.getQueryInterface().tableExists('course_offering_sections');
  if (!hasAcademic) {
    ok(response, 'Academic module not installed', []);
    return;
  }

  const rows = await sequelize.query(
    `SELECT cos.id AS section_id, cos.section_name, co.id AS offering_id, c.code AS course_code, c.name AS course_name
     FROM course_offering_sections cos
     JOIN course_offerings co ON co.id = cos.offering_id
     JOIN courses c ON c.id = co.course_id
     LEFT JOIN section_instructors si ON si.section_id = cos.id AND si.status IN ('PLANNED','CONFIRMED')
     WHERE si.id IS NULL`,
    { type: QueryTypes.SELECT }
  ).catch(() => []);

  ok(response, 'OK', rows);
}
