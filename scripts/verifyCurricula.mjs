import { connectDatabase, disconnectDatabase } from '../dist/db/connection.js';
import { Program, Curriculum, CurriculumVersion, CurriculumSemester, CurriculumCourse, Course } from '../dist/models/index.js';
import { CourseOffering, CourseOfferingSection } from '../dist/models/academicStructure.js';

const base = process.env.QA_API_BASE ?? 'http://localhost:8000/api/v1';
const result = { programmes: [], integrity: { orphanAllocations: 0, orphanOfferings: 0, orphanSections: 0 }, validation: [] };
await connectDatabase();
try {
  const programmes = await Program.findAll({ where: { isActive: true }, include: [{ model: Curriculum, as: 'curricula', include: [{ model: CurriculumVersion, as: 'versions', include: [{ model: CurriculumSemester, as: 'semesters', include: [{ model: CurriculumCourse, as: 'courses', include: [{ model: Course, as: 'course' }] }] }] }] }] });
  for (const programme of programmes) {
    const curricula = programme.get('curricula') ?? [];
    const realCurriculum = curricula.find((curriculum) => curriculum.code === `${programme.code}-CURR-REAL`);
    const versions = (realCurriculum?.get('versions') ?? []).sort((a, b) => b.versionNumber - a.versionNumber);
    const version = versions[0]; const semesters = version?.get('semesters') ?? [];
    const credits = semesters.reduce((total, semester) => total + (semester.get('courses') ?? []).reduce((sum, allocation) => sum + Number(allocation.creditsOverride ?? allocation.get('course')?.creditHours ?? 0), 0), 0);
    result.programmes.push({ code: programme.code, durationSemesters: programme.totalSemesters, targetCredits: programme.creditHours, versionId: version?.id ?? null, status: version?.status ?? null, semesterCount: semesters.length, credits });
  }
  const allocations = await CurriculumCourse.findAll();
  for (const allocation of allocations) {
    const [semester, course] = await Promise.all([CurriculumSemester.findByPk(allocation.curriculumSemesterId), Course.findByPk(allocation.courseId)]);
    if (!semester || !course) result.integrity.orphanAllocations += 1;
  }
  const offerings = await CourseOffering.findAll();
  for (const offering of offerings) {
    const course = await Course.findByPk(offering.courseId);
    if (!course) result.integrity.orphanOfferings += 1;
  }
  const sections = await CourseOfferingSection.findAll();
  for (const section of sections) {
    const offering = await CourseOffering.findByPk(section.offeringId);
    if (!offering) result.integrity.orphanSections += 1;
  }
  const login = await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.ADMIN_EMAIL ?? 'admin@gmail.com', password: process.env.ADMIN_PASSWORD ?? 'demo123@R' }) });
  const loginBody = await login.json(); if (!login.ok) throw new Error(`admin login ${login.status}: ${JSON.stringify(loginBody)}`);
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  for (const programme of result.programmes.filter((item) => item.versionId)) {
    const response = await fetch(`${base}/admin/curriculum-versions/${programme.versionId}/validate`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
    const body = await response.json(); result.validation.push({ programme: programme.code, versionId: programme.versionId, status: response.status, valid: body.data?.valid, totalCredits: body.data?.totalCredits, errors: body.data?.errors ?? [] });
  }
  console.log(JSON.stringify(result, null, 2));
} finally { await disconnectDatabase(); }
