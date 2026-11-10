import type { Request, Response } from 'express';
import { buildCourseOutline, evaluateVersionCompliance } from '../services/courseOutline.js';
import { fail, notFound, ok, optionalQueryId, paramId } from '../lib/apiHelpers.js';

/** Admin: complete outline of a programme (any curriculum version), with HEC compliance, pathways and cohorts. */
export async function adminCourseOutline(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId'); if (!programId) return fail(response, 'Invalid programme id');
  const versionId = optionalQueryId(request.query.versionId);
  const outline = await buildCourseOutline(programId, { versionId });
  if (!outline) return notFound(response, 'Programme not found');
  if (versionId && !outline.selectedVersion) return notFound(response, 'Curriculum version not found for this programme');
  ok(response, 'Programme course outline retrieved', outline);
}

/** Public: outline of the published curriculum only. Internal rule notes, compliance findings and cohorts are not exposed. */
export async function publicCourseOutline(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId'); if (!programId) return fail(response, 'Invalid programme id');
  const outline = await buildCourseOutline(programId, { publishedOnly: true, versionId: optionalQueryId(request.query.versionId) });
  if (!outline) return notFound(response, 'Programme not found');
  const rule = outline.structureRule as Record<string, unknown> | null;
  const pathways = outline.pathways as { incoming: Array<Record<string, unknown>>; outgoing: Array<Record<string, unknown>> };
  const pick = (row: Record<string, unknown>) => ({ pathwayType: row.pathwayType, fromProgram: row.fromProgram ?? null, fromQualification: row.fromQualification, toProgram: row.toProgram ?? null, entrySemesterNumber: row.entrySemesterNumber, exitAfterSemesterNumber: row.exitAfterSemesterNumber, minimumCgpa: row.minimumCgpa, maximumTransferCreditHours: row.maximumTransferCreditHours });
  const program = outline.program as Record<string, unknown>;
  const { createdBy: _c, updatedBy: _u, ...publicProgram } = program;
  void _c; void _u;
  ok(response, 'Programme course outline retrieved', {
    program: publicProgram,
    structure: rule ? { code: rule.code, name: rule.name, entryQualification: rule.entryQualification, assessmentSystem: rule.assessmentSystem, minimumGraduationCgpa: rule.minimumGraduationCgpa } : null,
    versions: outline.versions, selectedVersion: outline.selectedVersion, totals: outline.totals,
    pathways: { incoming: pathways.incoming.map(pick), outgoing: pathways.outgoing.map(pick) },
  });
}

/** Admin: HEC compliance of one curriculum version against the structure rule of its programme's degree type. */
export async function versionHecCompliance(request: Request, response: Response): Promise<void> {
  const versionId = paramId(request); if (!versionId) return fail(response, 'Invalid curriculum version id');
  const result = await evaluateVersionCompliance(versionId); if (!result) return notFound(response, 'Curriculum version not found');
  ok(response, 'HEC compliance evaluated', result.compliance, { rule: result.rule ? { id: result.rule.id, code: result.rule.code, name: result.rule.name, sourceNote: result.rule.sourceNote } : null });
}
