import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { Course, CurriculumCourse, CurriculumElectiveGroup, CurriculumSemester, Program, Semester } from '../../../../models/index.js';
import { CourseOffering, ProgrammeCohort } from '../../structure/models/academicStructure.js';
import { notFound, ok, paramId } from '../../../../lib/apiHelpers.js';

/* -------------------------------------------------------------- demand derived from cohorts */
interface Demand { courseId: number; code: string; name: string; credits: number; cohorts: Array<{ cohortId: number; cohortCode: string; programCode: string; curriculumSemesterNumber: number; classification: string; isMandatory: boolean; electiveGroup: string | null }> }

/**
 * Works out which courses a regular term needs: for each planned or active cohort the term index counted
 * from its entry semester gives the curriculum semester the cohort is in, and that semester's courses are
 * the demand. Summer terms are demand-driven (repeat / remedial) and return no curriculum demand.
 */
async function deriveDemand(semester: Semester): Promise<Demand[]> {
  if (semester.termType !== 'REGULAR') return [];
  const regular = await Semester.findAll({ where: { termType: 'REGULAR' }, order: [['startDate', 'ASC'], ['id', 'ASC']] });
  const indexById = new Map(regular.map((item, index) => [item.id, index]));
  const targetIndex = indexById.get(semester.id); if (targetIndex === undefined) return [];
  const cohorts = await ProgrammeCohort.findAll({ where: { status: ['PLANNED', 'ACTIVE'], entrySemesterId: { [Op.ne]: null } }, include: [{ model: Program, as: 'program', attributes: ['id', 'code'] }] });
  const demand = new Map<number, Demand>();
  for (const cohort of cohorts) {
    const entryIndex = indexById.get(cohort.entrySemesterId as number); if (entryIndex === undefined || targetIndex < entryIndex) continue;
    const semesterNumber = cohort.entrySemesterNumber + (targetIndex - entryIndex);
    const planned = await CurriculumSemester.findOne({ where: { curriculumVersionId: cohort.curriculumVersionId, semesterNumber }, include: [{ model: CurriculumCourse, as: 'courses', include: [{ model: Course, as: 'course' }, { model: CurriculumElectiveGroup, as: 'electiveGroup', required: false }] }] });
    if (!planned) continue;
    for (const allocation of (planned.get('courses') as CurriculumCourse[] | undefined) ?? []) {
      const course = allocation.get('course') as Course; const group = allocation.get('electiveGroup') as CurriculumElectiveGroup | null;
      const entry = demand.get(course.id) ?? { courseId: course.id, code: course.code, name: course.name, credits: course.creditHours, cohorts: [] };
      entry.cohorts.push({ cohortId: cohort.id, cohortCode: cohort.code, programCode: (cohort.get('program') as Program).code, curriculumSemesterNumber: semesterNumber, classification: allocation.classification, isMandatory: allocation.isMandatory, electiveGroup: group?.code ?? null });
      demand.set(course.id, entry);
    }
  }
  return [...demand.values()].sort((a, b) => a.code.localeCompare(b.code));
}
export async function offeringSuggestions(request: Request, response: Response): Promise<void> {
  const semester = await Semester.findByPk(paramId(request)); if (!semester) return notFound(response, 'Semester not found');
  const demand = await deriveDemand(semester);
  const existing = new Set((await CourseOffering.findAll({ where: { semesterId: semester.id, offeringPurpose: 'REGULAR' }, attributes: ['courseId'] })).map((row) => row.courseId));
  ok(response, 'Offering suggestions derived from programme cohorts', demand.map((item) => ({ ...item, alreadyOffered: existing.has(item.courseId) })), { note: semester.termType === 'SUMMER' ? 'Summer terms are demand-driven (repeat, remedial, deficiency); add offerings manually.' : undefined });
}
