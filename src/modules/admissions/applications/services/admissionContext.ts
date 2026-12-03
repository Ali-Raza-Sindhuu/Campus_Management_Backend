import type { Transaction } from 'sequelize';
import { AcademicRecord, AdmissionApplication, AdmissionSession, Degree, DegreeLevel, DegreeType, Department, Program, ProgramAdmissionSession, Semester } from '../../../../models/index.js';
import { degreeTypeCodeForLevel } from '../../../academic/index.js';

/** Everything the admission services need to know about one application, loaded once. */
export interface AdmissionContext {
  application: AdmissionApplication; offering: ProgramAdmissionSession; session: AdmissionSession; program: Program; department: Department | null; degree: Degree | null; degreeType: DegreeType | null;
  intakeSemester: Semester | null; classesStartDate: string | null; awardLevel: string | null; profile: Record<string, unknown>; guardian: Record<string, unknown>; dateOfBirth: string | null; bestPercentage: number | null; hasPendingResult: boolean; hasForeignQualification: boolean;
}
export const profileOf = (application: AdmissionApplication): Record<string, unknown> => (application.applicantProfile ?? {}) as Record<string, unknown>;
export const normalizeCnic = (value: unknown): string => String(value ?? '').replace(/\D/g, '');
export const normalizePassport = (value: unknown): string => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Latest qualification (by passing year) is the merit basis; the highest percentage breaks ties. */
export function bestPercentageOf(records: AcademicRecord[]): number | null {
  const scored = records.map((record) => ({ year: Number(record.get('passingYear') ?? 0), percentage: record.get('percentage') == null ? null : Number(record.get('percentage')) })).filter((entry) => entry.percentage != null) as Array<{ year: number; percentage: number }>;
  if (!scored.length) return null;
  scored.sort((a, b) => b.year - a.year || b.percentage - a.percentage);
  return scored[0].percentage;
}

export async function loadContext(applicationId: number, transaction?: Transaction): Promise<AdmissionContext | null> {
  const application = await AdmissionApplication.findByPk(applicationId, { include: [{ model: AcademicRecord, as: 'academicRecords' }], transaction });
  if (!application) return null;
  const [offering, session] = await Promise.all([ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction }), AdmissionSession.findByPk(application.admissionSessionId, { transaction })]);
  if (!offering || !session) return null;
  const program = await Program.findByPk(offering.programId, { transaction }) as Program;
  const [department, degree, degreeLevel] = await Promise.all([
    Department.findByPk(program.departmentId, { transaction }),
    program.degreeId ? Degree.findByPk(program.degreeId, { transaction }) : Promise.resolve(null),
    program.degreeLevelId ? DegreeLevel.findByPk(program.degreeLevelId, { transaction }) : Promise.resolve(null),
  ]);
  const legacyDegreeTypeCode = degreeLevel ? degreeTypeCodeForLevel(degreeLevel.code) : null;
  const degreeType = degree?.degreeTypeId
    ? await DegreeType.findByPk(degree.degreeTypeId, { transaction })
    : legacyDegreeTypeCode
      ? await DegreeType.findOne({ where: { code: legacyDegreeTypeCode, isActive: true }, transaction })
      : null;
  const intakeSemester = session.intakeSemesterId ? await Semester.findByPk(session.intakeSemesterId, { transaction }) : null;
  const records = (application.get('academicRecords') as AcademicRecord[] | undefined) ?? [];
  const profile = profileOf(application);
  const hasPendingResult = records.some((record) => record.resultStatus === 'AWAITED');
  return {
    application, offering, session, program, department, degree, degreeType, intakeSemester, classesStartDate: intakeSemester ? (intakeSemester.teachingStart ?? intakeSemester.startDate) : null,
    awardLevel: degreeType?.awardLevel ?? null, profile, guardian: (application.applicantGuardian ?? {}) as Record<string, unknown>, dateOfBirth: typeof profile.dateOfBirth === 'string' ? profile.dateOfBirth : null,
    bestPercentage: bestPercentageOf(records), hasPendingResult, hasForeignQualification: records.some((record) => /a[- ]?level|o[- ]?level|ib|foreign|cambridge|edexcel|sat|ap\b/i.test(`${record.get('board') ?? ''} ${record.get('qualificationLevel') ?? ''}`)) || application.applicantType === 'INTERNATIONAL',
  };
}
export const todayIso = (): string => new Date().toISOString().slice(0, 10);
