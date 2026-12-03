import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  HrQualification,
  HrExperience,
  HrPublication,
  HrProfessionalRegistration,
  HrResearchProfile,
  HrEligibilityRule,
  HrSupervisionRule,
} from '../models/qualifications.js';
import { evaluateEmployeeEligibility, createEligibilityOverride } from '../../recruitment/services/eligibilityService.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

// ---- QUALIFICATIONS ----
export async function listQualificationsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rows = await HrQualification.findAll({ where: { employeeId }, order: [['endYear', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

const qualificationSchema = z.object({
  level: z.enum(['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC', 'CERTIFICATE']),
  degreeTitle: z.string().min(1).max(150),
  fieldOfStudy: z.string().min(1).max(150),
  disciplineGroup: z.enum(['GENERAL', 'ENGINEERING_IT_COMPUTING', 'LAW', 'ARTS_DESIGN', 'ALLIED_HEALTH', 'ARCHITECTURE']).optional(),
  institution: z.string().min(1).max(180),
  country: z.string().length(2).optional(),
  yearsOfEducation: z.number().int().min(10).max(30).optional(),
  startYear: z.number().int().min(1950).optional(),
  endYear: z.number().int().min(1950),
  division: z.enum(['FIRST', 'SECOND', 'THIRD', 'NOT_APPLICABLE']).optional(),
  cgpa: z.number().min(0).max(5).optional(),
  cgpaScale: z.number().min(0).max(5).optional(),
  hecRecognized: z.boolean().optional(),
  relevantToDiscipline: z.boolean().optional(),
  equivalenceRequired: z.boolean().optional(),
  equivalenceCertificateNumber: z.string().optional(),
  equivalenceDate: z.string().date().optional(),
  documentId: z.number().int().positive().nullable().optional(),
}).strict();

export async function createQualificationHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(qualificationSchema, request.body);
  const qual = await HrQualification.create({ ...data, employeeId, verificationStatus: 'PENDING' });
  await audit(request.authenticatedUser?.id ?? null, 'HR_QUALIFICATION_CREATED', 'HrQualification', qual.id as number, { employeeId });
  created(response, 'Qualification added', qual.toJSON());
}

export async function verifyQualificationHandler(request: Request, response: Response): Promise<void> {
  const qualId = paramId(request, 'qualId');
  const { action } = parseBody(z.object({ action: z.enum(['VERIFY', 'REJECT']) }).strict(), request.body);
  const qual = await HrQualification.findByPk(qualId);
  if (!qual) throw new HrError('Qualification not found', 404);

  const status = action === 'VERIFY' ? 'VERIFIED' : 'REJECTED';
  await qual.update({
    verificationStatus: status,
    verifiedBy: request.authenticatedUser?.id ?? null,
    verifiedAt: new Date(),
  });

  ok(response, `Qualification ${status.toLowerCase()}`, qual.toJSON());
}

// ---- EXPERIENCES ----
export async function listExperiencesHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rows = await HrExperience.findAll({ where: { employeeId }, order: [['startDate', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createExperienceHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(
    z.object({
      employer: z.string().min(1).max(180),
      roleTitle: z.string().min(1).max(150),
      experienceType: z.enum(['TEACHING', 'RESEARCH', 'INDUSTRY', 'ADMINISTRATIVE']),
      startDate: z.string().date(),
      endDate: z.string().date().nullable().optional(),
    }).strict(),
    request.body
  );

  const exp = await HrExperience.create({ ...data, employeeId });
  created(response, 'Experience added', exp.toJSON());
}

// ---- PUBLICATIONS ----
export async function listPublicationsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rows = await HrPublication.findAll({ where: { employeeId }, order: [['publicationYear', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createPublicationHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(
    z.object({
      title: z.string().min(1).max(255),
      venue: z.string().min(1).max(200),
      publicationYear: z.number().int().min(1950),
      publicationType: z.enum(['JOURNAL', 'CONFERENCE', 'BOOK', 'CHAPTER', 'PATENT', 'OTHER']),
      indexing: z.string().optional(),
      hecRecognized: z.boolean().optional(),
      authorshipPosition: z.enum(['FIRST', 'CORRESPONDING', 'CO_AUTHOR', 'OTHER']),
      doi: z.string().optional(),
      countsTowardsCriteria: z.boolean().optional(),
    }).strict(),
    request.body
  );

  const pub = await HrPublication.create({ ...data, employeeId });
  created(response, 'Publication added', pub.toJSON());
}

export async function getResearchProfileHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const profile = await HrResearchProfile.findOne({ where: { employeeId } });
  ok(response, 'OK', profile?.toJSON() ?? null);
}

export async function putResearchProfileHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(z.object({
    orcid: z.string().regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/).nullable().optional(),
    scholarUrl: z.string().url().max(255).nullable().optional(),
    scopusId: z.string().max(50).nullable().optional(),
  }).strict(), request.body);
  const [profile] = await HrResearchProfile.findOrCreate({ where: { employeeId }, defaults: { employeeId } });
  await profile.update(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_RESEARCH_PROFILE_UPDATED', 'HrResearchProfile', profile.id as number, { employeeId });
  ok(response, 'Research profile updated', profile.toJSON());
}

// ---- REGISTRATIONS ----
export async function listRegistrationsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rows = await HrProfessionalRegistration.findAll({ where: { employeeId } });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createRegistrationHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(
    z.object({
      body: z.string().min(1).max(100),
      number: z.string().min(1).max(80),
      issueDate: z.string().date().optional(),
      expiryDate: z.string().date().optional(),
    }).strict(),
    request.body
  );

  const reg = await HrProfessionalRegistration.create({ ...data, employeeId });
  created(response, 'Professional registration added', reg.toJSON());
}

// ---- ELIGIBILITY EVALUATION & OVERRIDES ----
export async function getEligibilityHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const rank = String(request.query.rank || 'ASSISTANT_PROFESSOR');
  const group = String(request.query.disciplineGroup || 'GENERAL');

  const result = await evaluateEmployeeEligibility(employeeId, rank, group);
  ok(response, 'OK', result);
}

export async function postEligibilityOverrideHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const { ruleId, targetRank, reason } = parseBody(
    z.object({
      ruleId: z.number().int().positive(),
      targetRank: z.string().min(1),
      reason: z.string().min(5),
    }).strict(),
    request.body
  );

  const override = await createEligibilityOverride(
    employeeId,
    null,
    ruleId,
    targetRank,
    reason,
    request.authenticatedUser?.id ?? null
  );

  await audit(request.authenticatedUser?.id ?? null, 'HR_ELIGIBILITY_OVERRIDE_GRANTED', 'HrEligibilityOverride', override.id as number, { employeeId, targetRank });
  created(response, 'Eligibility override granted', override);
}

// ---- RULES CONFIG ----
export async function listEligibilityRulesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrEligibilityRule.findAll({ order: [['effectiveFrom', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function listSupervisionRulesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrSupervisionRule.findAll({ order: [['effectiveFrom', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}
