import type { Request, Response } from 'express';
import { buildCourseOutline, evaluateVersionCompliance } from '../services/courseOutline.js';
import { fail, notFound, ok, optionalQueryId, paramId } from '../../../../lib/apiHelpers.js';

/** Admin: complete outline of a programme (any curriculum version), with HEC compliance, pathways and cohorts. */
export async function adminCourseOutline(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId') ?? paramId(request, 'id'); if (!programId) return fail(response, 'Invalid programme id');
  const versionId = optionalQueryId(request.query.versionId);
  const outline = await buildCourseOutline(programId, { versionId });
  if (!outline) return notFound(response, 'Programme not found');
  if (versionId && !outline.selectedVersion) return notFound(response, 'Curriculum version not found for this programme');
  ok(response, 'Programme course outline retrieved', outline);
}

/** Public: outline of the published curriculum only. Internal rule notes, compliance findings and cohorts are not exposed. */
export async function publicCourseOutline(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId') ?? paramId(request, 'id'); if (!programId) return fail(response, 'Invalid programme id');
  const outline = await buildCourseOutline(programId, { publishedOnly: true, versionId: optionalQueryId(request.query.versionId) });
  if (!outline) return notFound(response, 'Programme not found');
  const rule = outline.structureRule as Record<string, unknown> | null;
  const pathways = outline.pathways as { incoming: Array<Record<string, unknown>>; outgoing: Array<Record<string, unknown>> };
  const pick = (row: Record<string, unknown>) => ({ pathwayType: row.pathwayType, fromProgram: row.fromProgram ?? null, fromQualification: row.fromQualification, toProgram: row.toProgram ?? null, entrySemesterNumber: row.entrySemesterNumber, exitAfterSemesterNumber: row.exitAfterSemesterNumber, minimumCgpa: row.minimumCgpa, maximumTransferCreditHours: row.maximumTransferCreditHours });
  const record = outline.program as Record<string, unknown>;
  if (record.isPublic !== true || record.isActive !== true || record.programmeStatus !== 'ACTIVE') {
    return notFound(response, 'Programme not found');
  }
  const department = record.department as Record<string, unknown> | null;
  const degree = record.degree as Record<string, unknown> | null;
  const academicUnit = department?.academicUnit as Record<string, unknown> | null;
  const degreeType = degree?.degreeType as Record<string, unknown> | null;
  const publicProgram = {
    id: record.id, code: record.code, name: record.name, shortName: record.shortName, hecCode: record.hecCode,
    academicLevel: record.academicLevel, studyMode: record.studyMode, minimumPercentage: record.minimumPercentage,
    allowedShifts: record.allowedShifts, description: record.description, duration: record.duration,
    creditHours: record.creditHours, totalSemesters: record.totalSemesters, minimumSemesters: record.minimumSemesters,
    maximumSemesters: record.maximumSemesters, durationValue: record.durationValue, durationUnit: record.durationUnit,
    totalContactHours: record.totalContactHours, approvedIntakeCapacity: record.approvedIntakeCapacity,
    defaultSectionCapacity: record.defaultSectionCapacity, isCreditBearing: record.isCreditBearing,
    entryRequirement: record.entryRequirement, accreditationBody: record.accreditationBody,
    programmeStatus: record.programmeStatus, deliveryMode: record.deliveryMode, intakeTerms: record.intakeTerms,
    department: department ? { id: department.id, code: department.code, name: department.name, shortName: department.shortName } : null,
    faculty: academicUnit ? { id: academicUnit.id, code: academicUnit.code, name: academicUnit.name, shortName: academicUnit.shortName } : null,
    degree: degree ? { id: degree.id, name: degree.name, abbreviation: degree.abbreviation, typicalDuration: degree.typicalDuration } : null,
    degreeType: degreeType ? { id: degreeType.id, code: degreeType.code, name: degreeType.name, awardLevel: degreeType.awardLevel } : null,
  };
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
