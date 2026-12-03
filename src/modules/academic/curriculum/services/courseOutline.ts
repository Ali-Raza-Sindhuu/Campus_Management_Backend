import { Op } from 'sequelize';
import { AcademicUnit, Course, CourseCategory, CourseCorequisite, CoursePrerequisite, Curriculum, CurriculumCourse, CurriculumElectiveGroup, CurriculumSemester, CurriculumVersion, Degree, DegreeLevel, DegreeType, Department, Program } from '../../../../models/index.js';
import { ProgrammeCohort, ProgrammePathway, ProgrammeStructureRule } from '../../structure/models/academicStructure.js';
import { evaluateHecCompliance, formatCreditNotation, type ComplianceCourse, type ComplianceResult, type ComplianceRule, type ComplianceSemester } from '../../structure/services/hecCompliance.js';
import { degreeTypeCodeForLevel } from '../../structure/services/academicDegreeLevel.js';
import { effectiveProgramMinimumCgpa } from '../../structure/services/programMinimumCgpa.js';

const today = (): string => new Date().toISOString().slice(0, 10);

export function toComplianceRule(rule: ProgrammeStructureRule): ComplianceRule {
  return {
    code: rule.code, name: rule.name, enforcementMode: rule.enforcementMode, assessmentSystem: rule.assessmentSystem,
    minimumRegularSemesters: rule.minimumRegularSemesters, maximumRegularSemesters: rule.maximumRegularSemesters, maximumCompletionSemesters: rule.maximumCompletionSemesters,
    minimumCreditHours: rule.minimumCreditHours, maximumCreditHours: rule.maximumCreditHours, generalEducationMinimumCredits: rule.generalEducationMinimumCredits, generalEducationCompletionSemester: rule.generalEducationCompletionSemester,
    majorMinimumCredits: rule.majorMinimumCredits, majorMaximumCredits: rule.majorMaximumCredits, interdisciplinaryMinimumCredits: rule.interdisciplinaryMinimumCredits,
    courseworkMinimumCredits: rule.courseworkMinimumCredits, thesisMinimumCredits: rule.thesisMinimumCredits, capstoneCredits: rule.capstoneCredits, internshipCredits: rule.internshipCredits,
    regularLoadMinimum: rule.regularLoadMinimum, regularLoadMaximum: rule.regularLoadMaximum, regularLoadExceptionMaximum: rule.regularLoadExceptionMaximum,
    summerLoadMaximum: rule.summerLoadMaximum, summerRegularCoursesAllowed: rule.summerRegularCoursesAllowed, minimumGraduationCgpa: rule.minimumGraduationCgpa,
  };
}

/** The published rule that applies to a programme's degree type on the given date (defaults to today). */
export async function resolveStructureRule(program: Program, asOf: string = today()): Promise<ProgrammeStructureRule | null> {
  const degree = program.degreeId ? await Degree.findByPk(program.degreeId) : null;
  let degreeTypeId = degree?.degreeTypeId ?? null;
  let level = program.degreeLevelId ? await DegreeLevel.findByPk(program.degreeLevelId) : null;
  if (!degreeTypeId) {
    const code = level ? degreeTypeCodeForLevel(level.code) : null;
    const degreeType = code ? await DegreeType.findOne({ where: { code, isActive: true } }) : null;
    degreeTypeId = degreeType?.id ?? null;
  }
  if (!degreeTypeId) return null;
  if (!level) {
    const degreeType = await DegreeType.findByPk(degreeTypeId);
    const awardLevelCodes: Record<string, string> = {
      SHORT_COURSE: 'CERT',
      CERTIFICATE: 'CERT',
      DIPLOMA: 'DIP',
      POST_GRADUATE_DIPLOMA: 'DIP',
      ASSOCIATE_DEGREE: 'ADP',
      BACHELOR: 'BS',
      MASTER: 'MS',
      MPHIL: 'MPHIL',
      DOCTORATE: 'PHD',
    };
    const typeCodes: Record<string, string> = {
      ADP: 'ADP', BS: 'BS', BS4: 'BS', BS5: 'BS', MS: 'MS', MPHIL: 'MPHIL', PHD: 'PHD',
      CERTIFICATE: 'CERT', SHORT_COURSE: 'CERT', DIPLOMA: 'DIP', PGD: 'DIP',
    };
    const code = degreeType
      ? typeCodes[degreeType.code.toUpperCase()] ?? (degreeType.awardLevel ? awardLevelCodes[degreeType.awardLevel] : undefined)
      : undefined;
    level = code ? await DegreeLevel.findOne({ where: { code } }) : null;
  }
  const rule = await ProgrammeStructureRule.findOne({
    where: { degreeTypeId, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: asOf }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: asOf } }] },
    order: [['effectiveFrom', 'DESC']],
  });
  if (rule) {
    rule.setDataValue(
      'minimumGraduationCgpa',
      effectiveProgramMinimumCgpa(program.minGraduationCgpa, level?.minGraduationCgpa),
    );
  }
  return rule;
}

const versionTree = [
  { model: Curriculum, as: 'curriculum' },
  { model: CurriculumSemester, as: 'semesters', include: [{ model: CurriculumElectiveGroup, as: 'electiveGroups' }, { model: CurriculumCourse, as: 'courses', include: [{ model: Course, as: 'course', include: [{ model: CourseCategory, as: 'category', required: false }, { model: Department, as: 'department', required: false }] }, { model: CurriculumElectiveGroup, as: 'electiveGroup', required: false }] }] },
];

export function complianceSemestersFor(version: CurriculumVersion): ComplianceSemester[] {
  const semesters = (version.get('semesters') as CurriculumSemester[] | undefined) ?? [];
  return semesters.map((semester) => ({
    semesterNumber: semester.semesterNumber, name: semester.name, typicalSeason: semester.typicalSeason,
    electiveGroups: ((semester.get('electiveGroups') as CurriculumElectiveGroup[] | undefined) ?? []).map((group) => ({ id: group.id, requiredCredits: group.requiredCredits })),
    courses: ((semester.get('courses') as CurriculumCourse[] | undefined) ?? []).flatMap((allocation): ComplianceCourse[] => {
      const course = allocation.get('course') as Course | undefined;
      return course ? [{ courseId: course.id, classification: allocation.classification, credits: allocation.creditsOverride ?? course.creditHours, electiveGroupId: allocation.electiveGroupId, courseType: course.courseType }] : [];
    }),
  }));
}

/** Evaluates a curriculum version against the HEC structure rule that applies to its programme. */
export async function evaluateVersionCompliance(versionId: number): Promise<{ compliance: ComplianceResult; rule: ProgrammeStructureRule | null } | null> {
  const version = await CurriculumVersion.findByPk(versionId, { include: versionTree });
  if (!version) return null;
  const curriculum = version.get('curriculum') as Curriculum;
  const program = await Program.findByPk(curriculum.programId);
  if (!program) return null;
  const rule = await resolveStructureRule(program, version.effectiveFrom);
  const compliance = evaluateHecCompliance({ program: { totalSemesters: program.totalSemesters, creditHours: program.creditHours }, rule: rule ? toComplianceRule(rule) : null, semesters: complianceSemestersFor(version) });
  return { compliance, rule };
}

export interface OutlineOptions { versionId?: number; publishedOnly?: boolean }

export async function buildCourseOutline(programId: number, options: OutlineOptions = {}): Promise<Record<string, unknown> | null> {
  const program = await Program.findByPk(programId, { include: [{ model: Department, as: 'department', include: [{ model: AcademicUnit, as: 'academicUnit', required: false }] }, { model: Degree, as: 'degree', include: [{ model: DegreeType, as: 'degreeType', required: false }] }] });
  if (!program) return null;
  if (options.publishedOnly) {
    const department = program.get('department') as Department | null;
    const degree = program.get('degree') as Degree | null;
    const academicUnit = department?.get('academicUnit') as AcademicUnit | null | undefined;
    const degreeType = degree?.get('degreeType') as DegreeType | null | undefined;
    if (!program.isActive || program.programmeStatus !== 'ACTIVE' || !department?.isActive || !degree?.isActive || (academicUnit && !academicUnit.isActive) || (degreeType && !degreeType.isActive)) return null;
  }
  const curricula = await Curriculum.findAll({ where: { programId, ...(options.publishedOnly ? { isActive: true } : {}) }, include: [{ model: CurriculumVersion, as: 'versions', where: options.publishedOnly ? { status: 'PUBLISHED' } : undefined, required: false }], order: [['name', 'ASC']] });
  const allVersions = curricula.flatMap((curriculum) => ((curriculum.get('versions') as CurriculumVersion[] | undefined) ?? []).map((version) => ({ curriculum, version })));
  const asOf = today();
  const effective = (entry: { version: CurriculumVersion }): boolean => entry.version.status === 'PUBLISHED' && entry.version.effectiveFrom <= asOf && (!entry.version.effectiveUntil || entry.version.effectiveUntil >= asOf);
  let selected = options.versionId ? allVersions.find((entry) => entry.version.id === options.versionId) : allVersions.filter(effective).sort((a, b) => b.version.effectiveFrom.localeCompare(a.version.effectiveFrom))[0] ?? allVersions.filter((entry) => entry.version.status === 'PUBLISHED').sort((a, b) => b.version.versionNumber - a.version.versionNumber)[0];
  if (!selected && !options.publishedOnly && !options.versionId) selected = [...allVersions].sort((a, b) => b.version.versionNumber - a.version.versionNumber)[0];
  const rule = await resolveStructureRule(program, selected?.version.effectiveFrom ?? asOf);
  const [incoming, outgoing] = await Promise.all([
    ProgrammePathway.findAll({ where: { toProgramId: programId, isActive: true }, include: [{ model: Program, as: 'fromProgram', required: true, where: { isActive: true, programmeStatus: 'ACTIVE' }, attributes: ['id', 'code', 'name'] }], order: [['pathwayType', 'ASC']] }),
    ProgrammePathway.findAll({ where: { fromProgramId: programId, isActive: true }, include: [{ model: Program, as: 'toProgram', required: true, where: { isActive: true, programmeStatus: 'ACTIVE' }, attributes: ['id', 'code', 'name'] }], order: [['pathwayType', 'ASC']] }),
  ]);
  const base = {
    program: program.toJSON(),
    structureRule: rule ? rule.toJSON() : null,
    versions: allVersions.map(({ curriculum, version }) => ({ id: version.id, curriculumId: curriculum.id, curriculumCode: curriculum.code, curriculumName: curriculum.name, versionNumber: version.versionNumber, name: version.name, status: version.status, effectiveFrom: version.effectiveFrom, effectiveUntil: version.effectiveUntil })),
    pathways: { incoming: incoming.map((row) => row.toJSON()), outgoing: outgoing.map((row) => row.toJSON()) },
  };
  if (!selected) return { ...base, selectedVersion: null, totals: null, compliance: null };

  const version = await CurriculumVersion.findByPk(selected.version.id, { include: versionTree }) as CurriculumVersion;
  const semesterRows = ((version.get('semesters') as CurriculumSemester[] | undefined) ?? []).sort((a, b) => a.semesterNumber - b.semesterNumber);
  const courseIds = [...new Set(semesterRows.flatMap((semester) => ((semester.get('courses') as CurriculumCourse[] | undefined) ?? []).map((allocation) => allocation.courseId)))];
  const [prerequisites, corequisites] = courseIds.length ? await Promise.all([
    CoursePrerequisite.findAll({ where: { courseId: courseIds }, include: [{ model: Course, as: 'prerequisiteCourse', attributes: ['id', 'code', 'name'] }] }),
    CourseCorequisite.findAll({ where: { courseId: courseIds }, include: [{ model: Course, as: 'corequisiteCourse', attributes: ['id', 'code', 'name'] }] }),
  ]) : [[], []];
  const complianceSemesters = complianceSemestersFor(version);
  const compliance = evaluateHecCompliance({ program: { totalSemesters: program.totalSemesters, creditHours: program.creditHours }, rule: rule ? toComplianceRule(rule) : null, semesters: complianceSemesters });
  const semesterCredits = new Map(compliance.totals.semesterCredits.map((item) => [item.semesterNumber, item.credits]));
  const semesters = semesterRows.map((semester) => {
    const allocations = ((semester.get('courses') as CurriculumCourse[] | undefined) ?? []).sort((a, b) => a.displayOrder - b.displayOrder);
    const groups = (semester.get('electiveGroups') as CurriculumElectiveGroup[] | undefined) ?? [];
    return {
      semesterNumber: semester.semesterNumber, name: semester.name, typicalSeason: semester.typicalSeason,
      minimumCredits: semester.minimumCredits, maximumCredits: semester.maximumCredits, recommendedCredits: semester.recommendedCredits, plannedCredits: semesterCredits.get(semester.semesterNumber) ?? 0,
      courses: allocations.map((allocation) => {
        const course = allocation.get('course') as Course; const group = allocation.get('electiveGroup') as CurriculumElectiveGroup | null;
        const credits = allocation.creditsOverride ?? course.creditHours;
        return {
          allocationId: allocation.id, courseId: course.id, code: course.code, name: course.name, credits, creditNotation: allocation.creditsOverride ? String(credits) : formatCreditNotation(course.creditHours, course.theoryCreditHours, course.practicalCreditHours, course.isCreditBearing),
          theoryCreditHours: course.theoryCreditHours, practicalCreditHours: course.practicalCreditHours, contactHoursPerWeek: course.contactHoursPerWeek, courseType: course.courseType, gradingMode: course.gradingMode, isSummerEligible: course.isSummerEligible,
          classification: allocation.classification, isMandatory: allocation.isMandatory, category: (course.get('category') as CourseCategory | null)?.name ?? null, department: (course.get('department') as Department | null)?.code ?? null,
          electiveGroup: group ? { id: group.id, code: group.code, name: group.name } : null,
          prerequisites: prerequisites.filter((row) => row.courseId === course.id).map((row) => { const other = row.get('prerequisiteCourse') as Course; return { courseId: other.id, code: other.code, name: other.name, minimumGrade: row.minimumGrade, isMandatory: row.isMandatory }; }),
          corequisites: corequisites.filter((row) => row.courseId === course.id).map((row) => { const other = row.get('corequisiteCourse') as Course; return { courseId: other.id, code: other.code, name: other.name, isMandatory: row.isMandatory }; }),
        };
      }),
      electiveGroups: groups.map((group) => ({ id: group.id, code: group.code, name: group.name, minimumCourses: group.minimumCourses, maximumCourses: group.maximumCourses, requiredCredits: group.requiredCredits, courseCodes: allocations.filter((allocation) => allocation.electiveGroupId === group.id).map((allocation) => (allocation.get('course') as Course).code) })),
    };
  });
  const cohorts = options.publishedOnly ? [] : await ProgrammeCohort.findAll({ where: { programId, curriculumVersionId: version.id }, order: [['code', 'ASC']] });
  return {
    ...base,
    selectedVersion: { id: version.id, curriculumId: selected.curriculum.id, curriculumCode: selected.curriculum.code, versionNumber: version.versionNumber, name: version.name, status: version.status, effectiveFrom: version.effectiveFrom, effectiveUntil: version.effectiveUntil, semesters },
    totals: compliance.totals, compliance,
    ...(options.publishedOnly ? {} : { cohorts: cohorts.map((row) => row.toJSON()) }),
  };
}
