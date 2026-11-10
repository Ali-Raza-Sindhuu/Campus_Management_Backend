import { connectDatabase, disconnectDatabase } from '../dist/db/connection.js';
import { Op } from 'sequelize';
import { AcademicYear, Semester, Curriculum, CurriculumVersion, CurriculumSemester, CurriculumCourse } from '../dist/models/index.js';
import { CourseOffering, CourseOfferingSection } from '../dist/models/academicStructure.js';

const actor = null;
const result = { semesters: { created: 0, reused: 0 }, offerings: { created: 0, reused: 0 }, sections: { created: 0, reused: 0 } };
async function one(Model, where, defaults) { const [row, created] = await Model.findOrCreate({ where, defaults }); return { row, created }; }
await connectDatabase();
try {
  const yearSpecs = [['2026-27-CURR', 'Curriculum Academic Year 2026-2027', '2026-09-01', '2027-08-31'], ['2027-28-CURR', 'Curriculum Academic Year 2027-2028', '2027-09-01', '2028-08-31'], ['2028-29-CURR', 'Curriculum Academic Year 2028-2029', '2028-09-01', '2029-08-31'], ['2029-30-CURR', 'Curriculum Academic Year 2029-2030', '2029-09-01', '2030-08-31']];
  const years = {};
  for (const [code, name, startDate, endDate] of yearSpecs) years[code] = (await one(AcademicYear, { code }, { code, name, startDate, endDate, status: code === '2026-27-CURR' ? 'ACTIVE' : 'UPCOMING', isActive: true, createdBy: actor, updatedBy: actor })).row;
  const termSpecs = [];
  for (let i = 0; i < 8; i += 1) { const yearIndex = Math.floor(i / 2); const fall = i % 2 === 0; const year = 2026 + yearIndex; termSpecs.push([`CURR-${fall ? 'FALL' : 'SPRING'}-${year}`, `${fall ? 'Fall' : 'Spring'} ${fall ? year : year + 1}`, fall ? `${year}-09-01` : `${year + 1}-01-15`, fall ? `${year}-12-31` : `${year + 1}-05-31`, years[yearSpecs[yearIndex][0]].id, fall ? 'FALL' : 'SPRING']); }
  const semesters = [];
  for (const [code, name, startDate, endDate, academicYearId, season] of termSpecs) { const item = await one(Semester, { code }, { academicYearId, code, name, sequenceNumber: semesters.length + 1, termType: 'REGULAR', season, startDate, endDate, registrationStart: startDate, registrationEnd: startDate, teachingStart: startDate, teachingEnd: endDate, status: 'UPCOMING', isActive: true, createdBy: actor, updatedBy: actor }); semesters.push(item.row); result.semesters[item.created ? 'created' : 'reused'] += 1; }
  const programmes = await Curriculum.findAll({ where: { code: { [Op.like]: '%-CURR-REAL' } } });
  for (const curriculum of programmes) {
    const version = (await CurriculumVersion.findOne({ where: { curriculumId: curriculum.id }, order: [['versionNumber', 'DESC']] }));
    if (!version) continue;
    const curriculumSemesters = await CurriculumSemester.findAll({ where: { curriculumVersionId: version.id }, order: [['semesterNumber', 'ASC']] });
    for (const curriculumSemester of curriculumSemesters) {
      const targetSemester = semesters[curriculumSemester.semesterNumber - 1]; if (!targetSemester) continue;
      const allocations = await CurriculumCourse.findAll({ where: { curriculumSemesterId: curriculumSemester.id } });
      for (const allocation of allocations) {
        const purpose = curriculumSemester.semesterNumber === 1 ? 'REGULAR' : 'REGULAR';
        const offering = await one(CourseOffering, { courseId: allocation.courseId, semesterId: targetSemester.id, offeringPurpose: purpose }, { courseId: allocation.courseId, semesterId: targetSemester.id, offeringPurpose: purpose, status: 'OPEN', maximumSections: allocation.courseId % 5 === 0 ? 2 : 1, summerExceptionReason: null, notes: `Generated from ${curriculum.code} semester ${curriculumSemester.semesterNumber}`, createdBy: actor, updatedBy: actor });
        result.offerings[offering.created ? 'created' : 'reused'] += 1;
        const sectionCode = allocation.courseId % 5 === 0 ? 'A' : 'A';
        const section = await one(CourseOfferingSection, { offeringId: offering.row.id, sectionCode }, { offeringId: offering.row.id, sectionCode, capacity: allocation.courseId % 5 === 0 ? 60 : 35, status: 'OPEN' });
        result.sections[section.created ? 'created' : 'reused'] += 1;
        if (allocation.courseId % 5 === 0) { const second = await one(CourseOfferingSection, { offeringId: offering.row.id, sectionCode: 'B' }, { offeringId: offering.row.id, sectionCode: 'B', capacity: 60, status: 'OPEN' }); result.sections[second.created ? 'created' : 'reused'] += 1; }
      }
    }
  }
  console.log(JSON.stringify(result, null, 2));
} finally { await disconnectDatabase(); }
