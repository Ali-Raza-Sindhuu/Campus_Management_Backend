import type { Request, Response } from 'express';
import { z } from 'zod';
import { fail, ok, paramId, actorId } from '../../../../lib/apiHelpers.js';
import * as service from '../services/academicAssessmentResultService.js';
import { MarksCsvFormatError, parseAssessmentMarksCsv } from '../services/assessmentMarksCsv.js';
const component = z.object({ type: z.string().trim().min(1).max(30), title: z.string().trim().min(1).max(150), weightPercent: z.coerce.number().positive().max(100), maxMarks: z.coerce.number().positive() }).strict();
const marks = z.object({ registrationId: z.coerce.number().int().positive(), marks: z.coerce.number().min(0).nullable() }).strict();
const invoke = async (_request: Request, response: Response, fn: () => Promise<unknown>): Promise<void> => { try { ok(response, 'Academic operation completed', await fn()); } catch (e) { const x = e as { message?: string; status?: number }; fail(response, x.message ?? 'Academic operation failed', [], x.status ?? 500); } };
const queryBoolean = (value: unknown): boolean | null => {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
};
export const listComponents = (r: Request, s: Response) => invoke(r, s, () => service.listAssessmentComponents(paramId(r, 'sectionId') ?? 0));
export const listRoster = (r: Request, s: Response) => invoke(r, s, () => service.listAssessmentRoster(
  paramId(r, 'sectionId') ?? 0,
  actorId(r) ?? 0,
  ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER', 'DEPARTMENT_HEAD', 'FACULTY_DEAN'].includes(r.authenticatedRole?.name ?? ''),
));
export const listSectionResults = (r: Request, s: Response) => invoke(r, s, () => service.listResultsBySection(paramId(r, 'sectionId') ?? 0));
export const listResultApprovalQueue = (_r: Request, s: Response) => invoke(_r, s, () => service.listResultApprovalQueue());
export const searchStudents = (r: Request, s: Response) => {
  const parsed = z.string().trim().min(2).max(120).safeParse(r.query.q);
  if (!parsed.success) return fail(s, 'Student search must contain between 2 and 120 characters.');
  return invoke(r, s, () => service.searchAcademicStudents(parsed.data));
};
export const listAmendments = (r: Request, s: Response) => invoke(r, s, () => service.listResultAmendments());
export const createComponent = (r: Request, s: Response) => { const p = component.safeParse(r.body); if (!p.success) return fail(s, 'Invalid assessment component', p.error.issues); return invoke(r, s, () => service.createAssessmentComponent(paramId(r, 'sectionId') ?? 0, p.data, actorId(r) ?? 0)); };
export const updateComponent = (r: Request, s: Response) => { const p = component.partial().safeParse(r.body); if (!p.success) return fail(s, 'Invalid assessment component', p.error.issues); return invoke(r, s, () => service.updateAssessmentComponent(paramId(r, 'componentId') ?? 0, p.data)); };
export const deleteComponent = (r: Request, s: Response) => invoke(r, s, async () => { await service.deleteAssessmentComponent(paramId(r, 'componentId') ?? 0); return null; });
export const enterMarks = (r: Request, s: Response) => { const p = marks.safeParse(r.body); if (!p.success) return fail(s, 'Invalid marks', p.error.issues); return invoke(r, s, () => service.enterMarks(paramId(r, 'componentId') ?? 0, p.data.registrationId, p.data.marks, actorId(r) ?? 0, ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER'].includes(r.authenticatedRole?.name ?? ''))); };
export const enterTeacherMarks = (r: Request, s: Response) => { const p = marks.safeParse(r.body); if (!p.success) return fail(s, 'Invalid marks', p.error.issues); return invoke(r, s, () => service.enterMarks(paramId(r, 'componentId') ?? 0, p.data.registrationId, p.data.marks, actorId(r) ?? 0, false)); };
export const importMarks = async (r: Request, s: Response): Promise<void> => {
  const componentId = paramId(r, 'componentId');
  if (!componentId) return fail(s, 'Assessment component id is required');
  const file = r.file;
  if (!file || !file.originalname.toLowerCase().endsWith('.csv')) return fail(s, 'A CSV file is required', [], 400);
  const dryRun = queryBoolean(r.query.dryRun);
  const partial = queryBoolean(r.query.partial);
  if (dryRun === null || partial === null) return fail(s, 'dryRun and partial must be true or false', [], 400);

  let parsed: ReturnType<typeof parseAssessmentMarksCsv>;
  try {
    parsed = parseAssessmentMarksCsv(file.buffer);
  } catch (caught) {
    if (caught instanceof MarksCsvFormatError) return fail(s, caught.message, [], 400);
    throw caught;
  }

  try {
    const report = await service.importAssessmentMarks(
      componentId,
      parsed.identifierType,
      parsed.rows,
      actorId(r) ?? 0,
      ['SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER'].includes(r.authenticatedRole?.name ?? ''),
      { dryRun, partial },
    );
    if (!dryRun && !partial && report.errors.length) {
      return fail(s, 'Marks import validation failed; no rows were saved', report, 422);
    }
    ok(s, dryRun ? 'Marks import preview completed' : 'Marks import completed', report);
  } catch (caught) {
    const failure = caught as { message?: string; status?: number };
    fail(s, failure.message ?? 'Marks import failed', [], failure.status ?? 500);
  }
};
export const computeResults = (r: Request, s: Response) => invoke(r, s, () => service.computeResults(paramId(r, 'sectionId') ?? 0, actorId(r) ?? 0));
export const transitionResult = (r: Request, s: Response) => { const next = z.enum(['SUBMITTED', 'APPROVED', 'PUBLISHED']).safeParse(r.body?.status); if (!next.success) return fail(s, 'A valid result status is required'); return invoke(r, s, () => service.transitionResult(paramId(r, 'resultId') ?? 0, next.data, actorId(r) ?? 0)); };
export const getTranscript = (r: Request, s: Response) => invoke(r, s, () => service.transcript(Number(r.params.studentId) || actorId(r) || 0));
export const getDegreeAudit = (r: Request, s: Response) => invoke(r, s, () => service.degreeAudit(Number(r.params.studentId) || actorId(r) || 0));
export const requestAmendment = (r: Request, s: Response) => { const p = z.object({ proposedTotalMarks: z.coerce.number().min(0).max(100), reason: z.string().trim().min(1).max(5000) }).strict().safeParse(r.body); if (!p.success) return fail(s, 'Invalid amendment request', p.error.issues); return invoke(r, s, () => service.requestAmendment(paramId(r, 'resultId') ?? 0, p.data.proposedTotalMarks, p.data.reason, actorId(r) ?? 0)); };
export const decideAmendment = (r: Request, s: Response) => { const p = z.object({ approve: z.boolean(), note: z.string().trim().min(1).max(5000) }).strict().safeParse(r.body); if (!p.success) return fail(s, 'A decision and note are required', p.error.issues); return invoke(r, s, () => service.decideAmendment(paramId(r, 'amendmentId') ?? 0, p.data.approve, p.data.note, actorId(r) ?? 0)); };
