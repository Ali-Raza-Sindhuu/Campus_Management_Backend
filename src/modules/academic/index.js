import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { parseListQuery } from '../../shared/http/listQuery.js';
import { notFound } from '../../shared/errors/AppError.js';
import * as catalogue from './catalogue.service.js';
import { getAcademicOverview } from './overview.service.js';
import { auditContext, recordInScope, requirePermission } from '../identity/index.js';
import { memoryImageUpload, storePublicFacultyImage } from '../../shared/files/storage.js';
import * as structure from './structure.service.js';
import * as programs from './programs.service.js';
import * as courses from './courses.service.js';
import * as degreeLevels from './degree-levels.service.js';
import * as curricula from './curricula.service.js';
import * as policies from './policies.service.js';
import * as operations from './operations.service.js';
import * as batches from './batches.service.js';
import * as offerings from './offerings.service.js';
import * as scheduling from './scheduling.service.js';
// Programme detail composes data owned by Admissions and Finance through their public exports (docs/01 §2).
import { getProgramAdmission } from '../admissions/index.js';
import { listFeeStructures } from '../finance/index.js';

export const { listFaculties, listPrograms, getProgram, getCatalogueStats } = catalogue;

const code = z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase());
const optionalCode = code.optional();
const programFilters = z.object({
  faculty: optionalCode,
  department: optionalCode,
  level: optionalCode,
  mode: z.enum(['morning', 'evening', 'weekend']).optional(),
  search: z.string().trim().max(80).optional(),
  admissionOpen: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  featured: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
});

export const publicRouter = Router();

publicRouter.get('/faculties', handle(async (_request, response) => ok(response, await catalogue.listFaculties())));

publicRouter.get('/faculties/:code', handle(async (request, response) => {
  const faculty = await catalogue.getFaculty(code.parse(request.params.code));
  if (!faculty) throw notFound('Faculty not found');
  ok(response, faculty);
}));

publicRouter.get('/departments', handle(async (request, response) => {
  const { faculty } = z.object({ faculty: optionalCode }).parse(request.query);
  ok(response, await catalogue.listDepartments({ faculty }));
}));

publicRouter.get('/departments/:code', handle(async (request, response) => {
  const department = await catalogue.getDepartment(code.parse(request.params.code));
  if (!department) throw notFound('Department not found');
  ok(response, department);
}));

publicRouter.get('/degree-levels', handle(async (_request, response) => ok(response, await catalogue.listDegreeLevels())));

publicRouter.get('/programs', handle(async (request, response) => {
  ok(response, await catalogue.listPrograms(programFilters.parse(request.query)));
}));

publicRouter.get('/calendar', handle(async (request, response) => {
  const { term } = z.object({ term: optionalCode }).parse(request.query);
  ok(response, await catalogue.listCalendar({ term }));
}));

publicRouter.get('/programs/:code', handle(async (request, response) => {
  const program = await catalogue.getProgram(code.parse(request.params.code));
  if (!program) throw notFound('Programme not found');
  const { programId, ...rest } = program;
  const [admission, [feeStructure = null]] = await Promise.all([getProgramAdmission(programId), listFeeStructures({ program: rest.code })]);
  ok(response, { ...rest, admission, feeStructure });
}));

/** Admin endpoints — mounted under /api/v1/admin behind requireSession + requirePortal('admin') (app.js). */
export const adminRouter = Router();

adminRouter.get('/academic/overview', requirePermission('academic.programs.view'), handle(async (_request, response) => {
  ok(response, await getAcademicOverview());
}));

/* ---- A-201 Faculties / A-202 Departments (docs/13 §4, docs/03 §5) ---- */

const blankToNull = (schema) => z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? null : value), schema.nullable());
const text = (max) => blankToNull(z.string().trim().max(max, `Use at most ${max} characters`));
const structureCode = z.string().trim().min(2, 'Use at least 2 characters').max(20, 'Use at most 20 characters')
  .regex(/^[A-Za-z0-9-]+$/, 'Letters, numbers and dashes only').transform((value) => value.toUpperCase());
const imageUrl = blankToNull(z.string().trim().max(255).refine((value) => /^https?:\/\//.test(value) || value.startsWith('/'), 'Use a full https:// URL or a site path such as /images/faculty.jpg'));
const roomId = blankToNull(z.coerce.number().int().positive());
const idParam = z.coerce.number().int().positive();
const version = z.coerce.number().int().positive();
const statusFilter = z.enum(['active', 'inactive'], { message: 'Status is active or inactive' });

const facultyBody = z.object({
  code: structureCode,
  name: z.string().trim().min(3, 'Use at least 3 characters').max(190),
  deanName: text(150).optional(),
  deanTitle: text(150).optional(),
  summary: text(300).optional(),
  description: text(5000).optional(),
  heroImageUrl: imageUrl.optional(),
  officeRoomId: roomId.optional(),
  isPublic: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
});

const departmentBody = z.object({
  code: structureCode,
  name: z.string().trim().min(3, 'Use at least 3 characters').max(190),
  facultyId: z.coerce.number({ message: 'Choose a faculty' }).int().positive('Choose a faculty'),
  hodName: text(150).optional(),
  email: blankToNull(z.string().trim().max(190).pipe(z.email('Enter a valid email address'))).optional(),
  phone: blankToNull(z.string().trim().max(40).regex(/^[0-9+()\-\s]+$/, 'Digits, spaces, + ( ) and - only')).optional(),
  summary: text(300).optional(),
  description: text(5000).optional(),
  heroImageUrl: imageUrl.optional(),
  officeRoomId: roomId.optional(),
  isPublic: z.boolean().optional(),
});

const actorOf = (request) => ({ userId: request.auth.userId, context: auditContext(request) });

adminRouter.get('/academic/structure', requirePermission('academic.faculties.view'), handle(async (_request, response) => {
  ok(response, await structure.structureTree());
}));
adminRouter.get('/lookups/faculties', handle(async (_request, response) => ok(response, await structure.facultyLookup())));

adminRouter.get('/academic/faculties', requirePermission('academic.faculties.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: structure.FACULTY_SORTS, defaultSort: 'order', filters: { status: statusFilter } });
  paginated(response, await structure.listFaculties(query), query);
}));
adminRouter.get('/academic/faculties/:id', requirePermission('academic.faculties.view'), handle(async (request, response) => {
  ok(response, await structure.getFaculty(idParam.parse(request.params.id)));
}));
adminRouter.post('/academic/faculties', requirePermission('academic.faculties.create'), handle(async (request, response) => {
  created(response, await structure.createFaculty(facultyBody.parse(request.body), actorOf(request)), 'Faculty created');
}));
const uploadFacultyImage = handle(async (request, response) => {
  ok(response, await storePublicFacultyImage(request.file), 'Faculty hero image uploaded');
});
adminRouter.post('/academic/faculties/hero-image', requirePermission('academic.faculties.create'), memoryImageUpload.single('heroImage'), uploadFacultyImage);
adminRouter.post('/academic/faculties/:id/hero-image', requirePermission('academic.faculties.update'), memoryImageUpload.single('heroImage'), uploadFacultyImage);
adminRouter.patch('/academic/faculties/:id', requirePermission('academic.faculties.update'), handle(async (request, response) => {
  const body = facultyBody.partial().extend({ version }).parse(request.body);
  ok(response, await structure.updateFaculty(idParam.parse(request.params.id), body, actorOf(request)), 'Faculty updated');
}));
for (const [verb, status] of [['activate', 'active'], ['deactivate', 'inactive']]) {
  adminRouter.post(`/academic/faculties/:id/${verb}`, requirePermission('academic.faculties.update'), handle(async (request, response) => {
    ok(response, await structure.setFacultyStatus(idParam.parse(request.params.id), status, actorOf(request)), status === 'active' ? 'Faculty activated' : 'Faculty deactivated');
  }));
  adminRouter.post(`/academic/departments/:id/${verb}`, requirePermission('academic.departments.update'), handle(async (request, response) => {
    ok(response, await structure.setDepartmentStatus(idParam.parse(request.params.id), status, actorOf(request)), status === 'active' ? 'Department activated' : 'Department deactivated');
  }));
}
adminRouter.delete('/academic/faculties/:id', requirePermission('academic.faculties.delete'), handle(async (request, response) => {
  await structure.deleteFaculty(idParam.parse(request.params.id), actorOf(request));
  ok(response, null, 'Faculty deleted');
}));

adminRouter.get('/academic/departments', requirePermission('academic.departments.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, {
    sorts: structure.DEPARTMENT_SORTS, defaultSort: 'faculty',
    filters: { status: statusFilter, facultyId: idParam, faculty: structureCode },
  });
  paginated(response, await structure.listDepartments(query), query);
}));
adminRouter.get('/academic/departments/:id', requirePermission('academic.departments.view'), handle(async (request, response) => {
  const key = z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9-]+$/).parse(request.params.id);
  ok(response, await structure.getDepartmentDetail(key));
}));
adminRouter.get('/academic/departments/:id/activity', requirePermission('academic.departments.view'), handle(async (request, response) => {
  ok(response, await structure.departmentActivity(idParam.parse(request.params.id)));
}));
adminRouter.post('/academic/departments', requirePermission('academic.departments.create'), handle(async (request, response) => {
  created(response, await structure.createDepartment(departmentBody.parse(request.body), actorOf(request)), 'Department created');
}));
adminRouter.patch('/academic/departments/:id', requirePermission('academic.departments.update'), handle(async (request, response) => {
  const body = departmentBody.partial().extend({ version }).parse(request.body);
  ok(response, await structure.updateDepartment(idParam.parse(request.params.id), body, actorOf(request)), 'Department updated');
}));
adminRouter.delete('/academic/departments/:id', requirePermission('academic.departments.delete'), handle(async (request, response) => {
  await structure.deleteDepartment(idParam.parse(request.params.id), actorOf(request));
  ok(response, null, 'Department deleted');
}));

/* ---- A-203 Programmes / A-204 Programme form / A-205 Programme detail (docs/13 §4) ---- */

const ploItem = z.object({
  id: z.coerce.number().int().positive().optional(),
  code: z.string().trim().min(2, 'e.g. PLO1').max(10).regex(/^[A-Za-z0-9-]+$/, 'Letters, numbers and dashes only').transform((value) => value.toUpperCase()),
  statement: z.string().trim().min(10, 'Write the outcome as a full sentence').max(500),
});
const programBody = z.object({
  code: structureCode,
  name: z.string().trim().min(3, 'Use at least 3 characters').max(190),
  shortName: z.string().trim().min(1).max(40),
  departmentId: z.coerce.number({ message: 'Choose a department' }).int().positive('Choose a department'),
  degreeLevelId: z.coerce.number({ message: 'Choose a degree level' }).int().positive('Choose a degree level'),
  durationYears: z.coerce.number().min(0.5).max(10),
  totalSemesters: z.coerce.number().int().min(1).max(20),
  totalCreditHours: z.coerce.number().int().min(1).max(999),
  minCgpaGraduation: z.coerce.number().min(0).max(4).optional(),
  mode: z.enum(['morning', 'evening', 'weekend']).optional(),
  summary: text(300).optional(),
  description: text(5000).optional(),
  careerProspects: z.array(z.string().trim().min(1).max(500)).optional(),
  heroImageUrl: imageUrl.optional(),
  isFeatured: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  plos: z.array(ploItem).max(20, 'Use at most 20 PLOs').optional(),
}); // `status` is not accepted here (stripped): it changes only through POST …/activate|suspend|discontinue (rule R7).
const programModes = z.enum(['morning', 'evening', 'weekend']);
const programStatuses = z.enum(['draft', 'active', 'suspended', 'discontinued']);

adminRouter.get('/lookups/departments', handle(async (_request, response) => ok(response, await programs.departmentLookup())));
// Degree levels (docs/03 `academic/degree-levels`) — part of programme structure, so guarded by academic.programs.*.
const degreeLevelBody = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/, 'Letters, digits and hyphens only').transform((value) => value.toUpperCase()),
  name: z.string().trim().min(3).max(120),
  hecLevel: z.coerce.number().int().min(10).max(22).nullable().optional(),
  minYears: z.coerce.number().int().min(1).max(10),
  maxYears: z.coerce.number().int().min(1).max(12),
  minCreditHours: z.coerce.number().int().min(1).max(400),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
});
adminRouter.get('/academic/degree-levels', requirePermission('academic.programs.view'), handle(async (_request, response) => ok(response, await degreeLevels.listDegreeLevels())));
adminRouter.post('/academic/degree-levels', requirePermission('academic.programs.create'), handle(async (request, response) => created(response, await degreeLevels.createDegreeLevel(degreeLevelBody.parse(request.body), actorOf(request)), 'Degree level created')));
adminRouter.patch('/academic/degree-levels/:id', requirePermission('academic.programs.update'), handle(async (request, response) => ok(response, await degreeLevels.updateDegreeLevel(idParam.parse(request.params.id), degreeLevelBody.partial().parse(request.body), actorOf(request)), 'Degree level updated')));
adminRouter.delete('/academic/degree-levels/:id', requirePermission('academic.programs.delete'), handle(async (request, response) => {
  await degreeLevels.deleteDegreeLevel(idParam.parse(request.params.id), actorOf(request));
  ok(response, null, 'Degree level deleted');
}));
adminRouter.get('/lookups/degree-levels', handle(async (_request, response) => ok(response, await programs.degreeLevelLookup())));

adminRouter.get('/academic/programs', requirePermission('academic.programs.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, {
    sorts: programs.PROGRAM_SORTS, defaultSort: 'name',
    filters: { status: programStatuses, faculty: optionalCode, department: optionalCode, level: optionalCode, mode: programModes },
  });
  paginated(response, await programs.listPrograms(query), query);
}));
adminRouter.get('/academic/programs/:id', requirePermission('academic.programs.view'), handle(async (request, response) => {
  ok(response, await programs.getProgramDetail(idParam.parse(request.params.id)));
}));
adminRouter.get('/academic/programs/:id/activity', requirePermission('academic.programs.view'), handle(async (request, response) => {
  ok(response, await programs.programActivity(idParam.parse(request.params.id)));
}));
adminRouter.post('/academic/programs', requirePermission('academic.programs.create'), handle(async (request, response) => {
  created(response, await programs.createProgram(programBody.parse(request.body), actorOf(request)), 'Programme created');
}));
adminRouter.patch('/academic/programs/:id', requirePermission('academic.programs.update'), handle(async (request, response) => {
  const body = programBody.partial().extend({ version }).parse(request.body);
  ok(response, await programs.updateProgram(idParam.parse(request.params.id), body, actorOf(request)), 'Programme updated');
}));
for (const [verb, status] of [['activate', 'active'], ['suspend', 'suspended'], ['discontinue', 'discontinued']]) {
  adminRouter.post(`/academic/programs/:id/${verb}`, requirePermission('academic.programs.update'), handle(async (request, response) => {
    ok(response, await programs.setProgramStatus(idParam.parse(request.params.id), status, actorOf(request)), `Programme ${verb}d`);
  }));
}
adminRouter.delete('/academic/programs/:id', requirePermission('academic.programs.delete'), handle(async (request, response) => {
  await programs.deleteProgram(idParam.parse(request.params.id), actorOf(request));
  ok(response, null, 'Programme deleted');
}));

/* ---- A-206 Course catalogue (docs/13 §4) ---- */
const courseTypes = z.enum(['core', 'elective', 'general', 'thesis', 'project', 'internship']);
const courseStatuses = z.enum(['active', 'inactive']);
const courseCode = z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase());
const cloItem = z.object({ id: z.coerce.number().int().positive().optional(), code: z.string().trim().min(2, 'e.g. CLO1').max(10).regex(/^[A-Za-z0-9-]+$/, 'Letters, numbers and dashes only'), statement: z.string().trim().min(1).max(500), bloomLevel: z.string().trim().max(30).optional().nullable(), mappedPlos: z.array(idParam).max(50).optional() });
const prerequisiteItem = z.object({ courseId: idParam, minGrade: z.string().trim().max(5).transform((value) => value.toUpperCase()).optional().nullable(), ruleGroup: z.coerce.number().int().min(1).max(99).default(1) });
const courseBody = z.object({
  code: courseCode,
  title: z.string().trim().min(3).max(190),
  departmentId: idParam,
  creditHoursTheory: z.coerce.number().int().min(0).max(20),
  creditHoursLab: z.coerce.number().int().min(0).max(20).default(0),
  contactHours: z.coerce.number().int().min(0).max(60).default(0),
  courseType: courseTypes,
  level: z.string().trim().max(30).optional().nullable(),
  description: text(5000).optional(),
  status: courseStatuses.optional(),
  clos: z.array(cloItem).max(30).optional(),
  prerequisites: z.array(prerequisiteItem).max(30).optional(),
  equivalents: z.array(idParam).max(30).optional(),
});
const courseFilterType = z.enum(['core', 'elective', 'general', 'thesis', 'project', 'internship']);
adminRouter.get('/lookups/courses', handle(async (request, response) => {
  const { search } = z.object({ search: z.string().trim().max(80).optional() }).parse(request.query);
  ok(response, await courses.courseLookup(search));
}));
adminRouter.get('/lookups/program-plos', handle(async (request, response) => {
  const { search } = z.object({ search: z.string().trim().max(80).optional() }).parse(request.query);
  ok(response, await courses.ploLookup(search));
}));
adminRouter.get('/academic/courses', requirePermission('academic.courses.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: courses.COURSE_SORTS, defaultSort: 'title', filters: { status: courseStatuses, department: structureCode, type: courseFilterType } });
  paginated(response, await courses.listCourses(query), query);
}));
adminRouter.get('/academic/courses/prerequisite-map', requirePermission('academic.courses.view'), handle(async (request, response) => {
  const query = z.object({ department: optionalCode, search: z.string().trim().max(80).optional() }).parse(request.query);
  ok(response, await courses.prerequisiteMap(query));
}));
adminRouter.get('/academic/courses/:id', requirePermission('academic.courses.view'), handle(async (request, response) => {
  ok(response, await courses.getCourse(idParam.parse(request.params.id)));
}));
adminRouter.post('/academic/courses', requirePermission('academic.courses.create'), handle(async (request, response) => {
  const body = courseBody.refine((value) => value.creditHoursTheory + (value.creditHoursLab ?? 0) > 0, { path: ['creditHoursTheory'], message: 'Theory or lab credit hours must be greater than zero' }).parse(request.body);
  created(response, await courses.createCourse(body, actorOf(request)), 'Course created');
}));
adminRouter.patch('/academic/courses/:id', requirePermission('academic.courses.update'), handle(async (request, response) => {
  ok(response, await courses.updateCourse(idParam.parse(request.params.id), courseBody.partial().extend({ version }).parse(request.body), actorOf(request)), 'Course updated');
}));
for (const [verb, status] of [['activate', 'active'], ['deactivate', 'inactive']]) {
  adminRouter.post(`/academic/courses/:id/${verb}`, requirePermission('academic.courses.update'), handle(async (request, response) => {
    ok(response, await courses.setCourseStatus(idParam.parse(request.params.id), status, actorOf(request)), `Course ${verb}d`);
  }));
}
adminRouter.delete('/academic/courses/:id', requirePermission('academic.courses.delete'), handle(async (request, response) => {
  await courses.deleteCourse(idParam.parse(request.params.id), actorOf(request));
  ok(response, null, 'Course deleted');
}));

/* ---- A-207/A-208 Curricula and builder ---- */
const curriculumStatuses = z.enum(['draft', 'submitted', 'approved', 'active', 'retired']);
const curriculumBody = z.object({ code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase()),
  name: z.string().trim().min(3).max(190), programId: idParam, effectiveFromBatchYear: z.coerce.number().int().min(2000).max(2200), totalCreditHours: z.coerce.number().int().min(1).max(999).optional() });
const curriculumCourse = z.object({ courseId: idParam, semesterNumber: z.coerce.number().int().min(1).max(20), courseCategory: z.enum(['core','major_elective','gen_ed','interdisciplinary']), electiveGroupIndex: z.number().int().min(0).nullable().optional() });
const curriculumPlan = z.object({ version, courses: z.array(curriculumCourse).max(300), electiveGroups: z.array(z.object({ name: z.string().trim().min(2).max(120), minCredits: z.coerce.number().int().min(0).max(999), minCourses: z.coerce.number().int().min(0).max(30) })).max(50) });
adminRouter.get('/lookups/programs', handle(async (_request, response) => ok(response, await curricula.curriculumProgramLookup())));
adminRouter.get('/academic/curricula', requirePermission('academic.curricula.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: curricula.CURRICULUM_SORTS, defaultSort: 'program', filters: { status: curriculumStatuses, program: structureCode } });
  paginated(response, await curricula.listCurricula(query), query);
}));
adminRouter.get('/academic/curricula/:id', requirePermission('academic.curricula.view'), handle(async (request, response) => ok(response, await curricula.getCurriculum(idParam.parse(request.params.id)))));
adminRouter.post('/academic/curricula', requirePermission('academic.curricula.create'), handle(async (request, response) => created(response, await curricula.createCurriculum(curriculumBody.parse(request.body), actorOf(request)), 'Curriculum created')));
adminRouter.patch('/academic/curricula/:id', requirePermission('academic.curricula.update'), handle(async (request, response) => ok(response, await curricula.updateCurriculum(idParam.parse(request.params.id), curriculumBody.partial().extend({ version }).parse(request.body), actorOf(request)), 'Curriculum updated')));
adminRouter.put('/academic/curricula/:id/courses', requirePermission('academic.curricula.update'), handle(async (request, response) => ok(response, await curricula.saveCurriculumPlan(idParam.parse(request.params.id), curriculumPlan.parse(request.body), actorOf(request)), 'Curriculum plan saved')));
adminRouter.post('/academic/curricula/:id/clone', requirePermission('academic.curricula.create'), handle(async (request, response) => {
  const body = z.object({ code: curriculumBody.shape.code, name: curriculumBody.shape.name, effectiveFromBatchYear: curriculumBody.shape.effectiveFromBatchYear }).parse(request.body);
  created(response, await curricula.cloneCurriculum(idParam.parse(request.params.id), body, actorOf(request)), 'Curriculum cloned');
}));
// C9: returning a submitted scheme is a reviewer's act, so it needs the approve permission and a note.
const PAST = { submit: 'submitted', return: 'returned to draft', approve: 'approved', activate: 'activated', retire: 'retired' };
for (const [action, permission] of [['submit','academic.curricula.update'],['return','academic.curricula.approve'],['approve','academic.curricula.approve'],['activate','academic.curricula.update'],['retire','academic.curricula.update']]) {
  // RS5: approving and returning are open to the Dean for the programmes of their faculty; the other steps are not scoped.
  adminRouter.post(`/academic/curricula/:id/${action}`, requirePermission(permission, { scoped: permission === 'academic.curricula.approve' }), recordInScope('Curriculum'), handle(async (request, response) => {
    const { note } = z.object({ note: z.string().trim().max(500).optional() }).parse(request.body ?? {});
    ok(response, await curricula.transitionCurriculum(idParam.parse(request.params.id), action, actorOf(request), { note }), `Curriculum ${PAST[action]}`);
  }));
}
adminRouter.get('/academic/curricula/:id/versions', requirePermission('academic.curricula.view'), handle(async (request, response) => ok(response, await curricula.siblingCurricula(idParam.parse(request.params.id)))));
adminRouter.get('/academic/curricula/:id/compare/:otherId', requirePermission('academic.curricula.view'), handle(async (request, response) => {
  ok(response, await curricula.compareCurricula(idParam.parse(request.params.id), idParam.parse(request.params.otherId)));
}));
adminRouter.delete('/academic/curricula/:id', requirePermission('academic.curricula.delete'), handle(async (request, response) => { await curricula.deleteCurriculum(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Curriculum deleted'); }));

/* ---- A-209 Grading schemes and academic policies ---- */
const gradeBand = z.object({ letter: z.string().trim().min(1).max(5), minPercent: z.coerce.number().min(0).max(100), maxPercent: z.coerce.number().min(0).max(100), gradePoint: z.coerce.number().min(0).max(4), isPassing: z.boolean() });
const gradingSchemeBody = z.object({ code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase()), name: z.string().trim().min(3).max(120), isDefault: z.boolean().default(false), bands: z.array(gradeBand).min(1).max(30) });
const policyItem = z.object({ code: z.enum(policies.POLICY_CODES), value: z.unknown(), effectiveFrom: z.iso.date() });
adminRouter.get('/academic/grading-schemes', requirePermission('academic.policies.view'), handle(async (_request, response) => ok(response, await policies.listGradingSchemes())));
adminRouter.post('/academic/grading-schemes', requirePermission('academic.policies.create'), handle(async (request, response) => created(response, await policies.createGradingScheme(gradingSchemeBody.parse(request.body), actorOf(request)), 'Grading scheme created')));
adminRouter.patch('/academic/grading-schemes/:id', requirePermission('academic.policies.update'), handle(async (request, response) => ok(response, await policies.updateGradingScheme(idParam.parse(request.params.id), gradingSchemeBody.extend({ version }).parse(request.body), actorOf(request)), 'Grading scheme updated')));
adminRouter.get('/academic/policies', requirePermission('academic.policies.view'), handle(async (_request, response) => ok(response, await policies.listPolicies())));
adminRouter.put('/academic/policies', requirePermission('academic.policies.update'), handle(async (request, response) => ok(response, await policies.savePolicies(z.array(policyItem).max(30).parse(request.body), actorOf(request)), 'Academic policies saved')));

/* ---- A-221/A-222 academic years, terms and calendar ---- */
const termStatuses = z.enum(['planned','registration','in_progress','exams','result_pending','closed']);
const termTypes = z.enum(['fall','spring','summer']);
const termDate = z.iso.date().nullable().optional();
const termBody = z.object({ academicYearId: idParam, code: structureCode, name: z.string().trim().min(2).max(80), termType: termTypes,
  startsOn: z.iso.date(), endsOn: z.iso.date(), classesStartOn: termDate, classesEndOn: termDate, midtermStart: termDate, midtermEnd: termDate, finalStart: termDate, finalEnd: termDate, resultPublishOn: termDate });
const eventCategories = z.enum(['holiday','exam','registration','event','deadline']);
const eventBody = z.object({ title: z.string().trim().min(3).max(190), category: eventCategories, startsOn: z.iso.date(), endsOn: termDate, termId: roomId, isPublic: z.boolean().default(true), description: text(500).optional() });
adminRouter.get('/academic/years', requirePermission('academic.terms.view'), handle(async (_request, response) => ok(response, await operations.listAcademicYears())));
const yearBody = z.object({ code: z.string().trim().min(4).max(20), startsOn: z.iso.date(), endsOn: z.iso.date() });
adminRouter.post('/academic/years', requirePermission('academic.terms.create'), handle(async (request, response) => {
  created(response, await operations.createAcademicYear(yearBody.parse(request.body), actorOf(request)), 'Academic year created');
}));
adminRouter.patch('/academic/years/:id', requirePermission('academic.terms.update'), handle(async (request, response) => {
  ok(response, await operations.updateAcademicYear(idParam.parse(request.params.id), yearBody.partial().parse(request.body), actorOf(request)), 'Academic year updated');
}));
for (const action of ['make-current', 'close']) {
  adminRouter.post(`/academic/years/:id/${action}`, requirePermission('academic.terms.update'), handle(async (request, response) => {
    ok(response, await operations.transitionAcademicYear(idParam.parse(request.params.id), action, actorOf(request)), action === 'close' ? 'Academic year closed' : 'Academic year is now current');
  }));
}
adminRouter.delete('/academic/years/:id', requirePermission('academic.terms.delete'), handle(async (request, response) => {
  await operations.deleteAcademicYear(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Academic year deleted');
}));
adminRouter.get('/academic/terms', requirePermission('academic.terms.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: operations.TERM_SORTS, defaultSort: 'starts', filters: { status: termStatuses, type: termTypes } });
  paginated(response, await operations.listTerms(query), query);
}));
adminRouter.post('/academic/terms', requirePermission('academic.terms.create'), handle(async (request, response) => created(response, await operations.createTerm(termBody.parse(request.body), actorOf(request)), 'Term created')));
// Fixed 2026-12-17: the body is parsed (it used to pass the schema object itself, so no edit ever applied).
adminRouter.get('/academic/terms/:id', requirePermission('academic.terms.view'), handle(async (request, response) => ok(response, await operations.getTerm(idParam.parse(request.params.id)))));
adminRouter.patch('/academic/terms/:id', requirePermission('academic.terms.update'), handle(async (request, response) => {
  const body = termBody.omit({ academicYearId: true, code: true }).partial().extend({ version }).parse(request.body);
  ok(response, await operations.updateTerm(idParam.parse(request.params.id), body, actorOf(request)), 'Term updated');
}));
const TERM_DONE = { 'open-registration': 'Registration opened', 'start-classes': 'Classes started', 'begin-exams': 'Examinations begun', 'publish-results': 'Results stage started', close: 'Term closed' };
for (const action of Object.keys(TERM_DONE)) {
  adminRouter.post(`/academic/terms/:id/${action}`, requirePermission('academic.terms.update'), handle(async (request, response) => ok(response, await operations.transitionTerm(idParam.parse(request.params.id), action, actorOf(request)), TERM_DONE[action])));
}
adminRouter.delete('/academic/terms/:id', requirePermission('academic.terms.delete'), handle(async (request, response) => {
  await operations.deleteTerm(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Term deleted');
}));
adminRouter.get('/academic/calendar-events', requirePermission('academic.calendar.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: operations.EVENT_SORTS, defaultSort: 'date', filters: { category: eventCategories, term: optionalCode, from: z.iso.date(), to: z.iso.date() } });
  paginated(response, await operations.listCalendarEvents(query), query);
}));
adminRouter.post('/academic/calendar-events', requirePermission('academic.calendar.create'), handle(async (request, response) => created(response, await operations.createCalendarEvent(eventBody.parse(request.body), actorOf(request)), 'Calendar event created')));
adminRouter.patch('/academic/calendar-events/:id', requirePermission('academic.calendar.update'), handle(async (request, response) => ok(response, await operations.updateCalendarEvent(idParam.parse(request.params.id), eventBody.partial().parse(request.body), actorOf(request)), 'Calendar event updated')));
adminRouter.post('/academic/calendar-events/:id/publish', requirePermission('academic.calendar.publish'), handle(async (request, response) => { await operations.publishCalendarEvent(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Calendar event published'); }));
adminRouter.delete('/academic/calendar-events/:id', requirePermission('academic.calendar.delete'), handle(async (request, response) => { await operations.deleteCalendarEvent(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Calendar event deleted'); }));

/* ---- A-223 Batches ---- */
const batchBody = z.object({ code: structureCode, name: z.string().trim().min(2).max(120), programId: idParam, curriculumId: idParam, intakeTermId: idParam, expectedGraduationTermId: roomId.optional() });
const batchSectionBody = z.object({ code: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase()), capacity: z.coerce.number().int().min(1).max(500), advisorEmployeeId: idParam.nullable().optional(), shift: z.string().trim().max(20).optional().nullable() });
adminRouter.get('/lookups/batches', requirePermission('academic.batches.view', { scoped: true }), handle(async (request, response) => ok(response, await batches.batchLookups(request.scope))));
adminRouter.get('/lookups/curricula', requirePermission('academic.curricula.view'), handle(async (request, response) => {
  const { programId, intakeYear } = z.object({ programId: idParam.optional(), intakeYear: z.coerce.number().int().min(2000).max(2200).optional() }).parse(request.query);
  ok(response, await batches.curriculumLookup(programId, intakeYear));
}));
adminRouter.get('/lookups/terms', requirePermission('academic.terms.view'), handle(async (_request, response) => ok(response, await batches.termLookup())));
adminRouter.get('/academic/batches', requirePermission('academic.batches.view', { scoped: true }), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: batches.BATCH_SORTS, defaultSort: 'intake', filters: { program: structureCode, status: z.string().trim().max(30) } });
  paginated(response, await batches.listBatches(query, request.scope), query);
}));
adminRouter.get('/academic/batches/:id', requirePermission('academic.batches.view', { scoped: true }), recordInScope('Batch'), handle(async (request, response) => ok(response, await batches.getBatch(idParam.parse(request.params.id)))));
adminRouter.post('/academic/batches', requirePermission('academic.batches.create'), handle(async (request, response) => created(response, await batches.createBatch(batchBody.parse(request.body), actorOf(request)), 'Batch created')));
adminRouter.patch('/academic/batches/:id', requirePermission('academic.batches.update'), handle(async (request, response) => ok(response, await batches.updateBatch(idParam.parse(request.params.id), batchBody.partial().extend({ version }).parse(request.body), actorOf(request)), 'Batch updated')));
adminRouter.post('/academic/batches/:id/sections', requirePermission('academic.batches.update'), handle(async (request, response) => created(response, await batches.createBatchSection(idParam.parse(request.params.id), batchSectionBody.parse(request.body), actorOf(request)), 'Batch section created')));
adminRouter.patch('/academic/batches/:id/sections/:sectionId', requirePermission('academic.batches.update'), handle(async (request, response) => {
  ok(response, await batches.updateBatchSection(idParam.parse(request.params.id), idParam.parse(request.params.sectionId), batchSectionBody.partial().parse(request.body), actorOf(request)), 'Batch section updated');
}));
adminRouter.delete('/academic/batches/:id/sections/:sectionId', requirePermission('academic.batches.update'), handle(async (request, response) => {
  await batches.deleteBatchSection(idParam.parse(request.params.id), idParam.parse(request.params.sectionId), actorOf(request)); ok(response, null, 'Batch section deleted');
}));
adminRouter.delete('/academic/batches/:id', requirePermission('academic.batches.delete'), handle(async (request, response) => { await batches.deleteBatch(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Batch deleted'); }));

/* ---- A-224 Course offerings ---- */
const offeringStatuses = z.enum(['planned','open','closed','cancelled']);
const offeringQuery = z.object({ termId: idParam });
const offeringCreateBody = z.object({ termId: idParam, courseId: idParam, offeredForBatchId: roomId.optional(), createSections: z.boolean().default(false) });
// S2: the semester is worked out per batch from its intake; `semesterNumber` only overrides it.
const generationBody = z.object({ termId: idParam, batchIds: z.array(idParam).min(1).max(100), semesterNumber: z.coerce.number().int().min(1).max(20).optional(),
  createSections: z.boolean().default(false), courseIds: z.array(z.string().regex(/^\d+:\d+$/)).max(500).optional() });
adminRouter.get('/academic/course-offerings', requirePermission('academic.course-offerings.view', { scoped: true }), handle(async (request, response) => {
  const { termId } = offeringQuery.parse(request.query);
  const query = parseListQuery(request.query, { sorts: offerings.OFFERING_SORTS, defaultSort: 'course', filters: { termId: idParam, status: offeringStatuses, department: structureCode, batch: structureCode } });
  paginated(response, await offerings.listOfferings({ ...query, filters: { ...query.filters, termId } }, request.scope), query);
}));
adminRouter.post('/academic/course-offerings/generate/preview', requirePermission('academic.course-offerings.create'), handle(async (request, response) => ok(response, await offerings.previewOfferings(generationBody.parse(request.body)))));
adminRouter.post('/academic/course-offerings/generate', requirePermission('academic.course-offerings.create'), handle(async (request, response) => created(response, await offerings.generateOfferings(generationBody.parse(request.body), actorOf(request)), 'Course offerings generated')));
adminRouter.post('/academic/course-offerings', requirePermission('academic.course-offerings.create'), handle(async (request, response) => created(response, await offerings.createOffering(offeringCreateBody.parse(request.body), actorOf(request)), 'Course offering created')));
const OFFERING_DONE = { open: 'Offering opened', close: 'Offering closed', cancel: 'Offering cancelled' };
for (const action of ['open','close','cancel']) {
  adminRouter.post(`/academic/course-offerings/:id/${action}`, requirePermission('academic.course-offerings.update'), handle(async (request, response) => ok(response, await offerings.setOfferingStatus(idParam.parse(request.params.id), action, actorOf(request)), OFFERING_DONE[action])));
}
adminRouter.delete('/academic/course-offerings/:id', requirePermission('academic.course-offerings.delete'), handle(async (request, response) => { await offerings.deleteOffering(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Offering deleted'); }));

/* ---- A-225/A-226 class sections and timetable ---- */
const sectionStatuses = z.enum(['planned','active','cancelled']);
const sectionCode = z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9-]+$/, 'Letters, numbers and dashes only').transform((value) => value.toUpperCase());
const sectionBody = z.object({ courseOfferingId: idParam, code: sectionCode, batchSectionId: roomId.optional(), maxSeats: z.coerce.number().int().min(1).max(500), instructorEmployeeId: roomId.optional(), coInstructorEmployeeId: roomId.optional(), gradingSchemeId: roomId.optional(), delivery: z.enum(['onsite','online','hybrid']).default('onsite') });
// S10: status changes only through the offering (open) or cancel; it is not a form field.
const sectionUpdateBody = z.object({ code: sectionCode.optional(), maxSeats: z.coerce.number().int().min(1).max(500).optional(), instructorEmployeeId: roomId.nullable().optional(), coInstructorEmployeeId: roomId.nullable().optional(), gradingSchemeId: roomId.nullable().optional(), delivery: z.enum(['onsite','online','hybrid']).optional(), version });
adminRouter.get('/academic/class-sections', requirePermission('academic.class-sections.view', { scoped: true }), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: scheduling.SECTION_SORTS, defaultSort: 'course', filters: { termId: idParam, department: structureCode, instructorId: idParam, status: sectionStatuses, unassignedOnly: z.enum(['true','false']).transform((value) => value === 'true'), unscheduledOnly: z.enum(['true','false']).transform((value) => value === 'true') } });
  paginated(response, await scheduling.listClassSections(query, request.scope), query);
}));
adminRouter.get('/academic/class-sections/lookups/instructors', requirePermission('academic.class-sections.view', { scoped: true }), handle(async (_request,response)=>ok(response,await scheduling.listFacultyEmployees())));
adminRouter.post('/academic/class-sections', requirePermission('academic.class-sections.create'), handle(async (request, response) => created(response, await scheduling.createClassSection(sectionBody.parse(request.body), actorOf(request)), 'Class section created')));
adminRouter.patch('/academic/class-sections/:id', requirePermission('academic.class-sections.update', { scoped: true }), recordInScope('Class section'), handle(async (request, response) => ok(response, await scheduling.updateClassSection(idParam.parse(request.params.id), sectionUpdateBody.parse(request.body), actorOf(request)), 'Class section updated')));
adminRouter.get('/academic/class-sections/:id', requirePermission('academic.class-sections.view', { scoped: true }), recordInScope('Class section'), handle(async (request, response) => ok(response, await scheduling.getClassSection(idParam.parse(request.params.id)))));
adminRouter.post('/academic/class-sections/:id/cancel', requirePermission('academic.class-sections.update', { scoped: true }), recordInScope('Class section'), handle(async (request, response) => ok(response, await scheduling.cancelClassSection(idParam.parse(request.params.id), actorOf(request)), 'Class section cancelled')));
adminRouter.delete('/academic/class-sections/:id', requirePermission('academic.class-sections.delete'), handle(async (request, response) => { await scheduling.deleteClassSection(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Class section deleted'); }));
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time');
adminRouter.get('/academic/teaching-periods', requirePermission('academic.timetable.view'), handle(async (_request, response) => ok(response, await scheduling.listTeachingPeriods())));
adminRouter.post('/academic/teaching-periods', requirePermission('academic.timetable.update'), handle(async (request, response) => created(response, await scheduling.createTeachingPeriod(z.object({ code: structureCode, startTime: clock, endTime: clock }).parse(request.body), actorOf(request)), 'Class period added')));
adminRouter.delete('/academic/teaching-periods/:id', requirePermission('academic.timetable.update'), handle(async (request, response) => ok(response, await scheduling.deleteTeachingPeriod(idParam.parse(request.params.id), actorOf(request)), 'Class period deleted')));
const slotBody = z.object({ classSectionId: idParam, dayOfWeek: z.coerce.number().int().min(1, 'Monday is 1').max(6, 'Teaching days are Monday to Saturday'), startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/), endTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/), roomId: idParam, slotType: z.enum(['lecture','lab','tutorial']).default('lecture') }).refine((value) => value.startTime < value.endTime, { path: ['endTime'], message: 'End time must be after start time' });
adminRouter.get('/academic/timetable', requirePermission('academic.timetable.view'), handle(async (request, response) => {
  const query = z.object({ termId: idParam, view: z.enum(['department','batch','room','instructor']).optional(), viewId: z.string().trim().max(30).optional() }).parse(request.query);
  ok(response, await scheduling.listTimetable(query));
}));
adminRouter.get('/academic/timetable/free-rooms', requirePermission('academic.timetable.view'), handle(async (request, response) => {
  const input = z.object({ classSectionId: idParam, dayOfWeek: z.coerce.number().int().min(1).max(6), startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/), endTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/), slotType: z.enum(['lecture','lab','tutorial']).default('lecture') }).parse(request.query);
  ok(response, await scheduling.freeRooms(input));
}));
adminRouter.post('/academic/timetable-slots', requirePermission('academic.timetable.update'), handle(async (request, response) => created(response, await scheduling.createTimetableSlot(slotBody.parse(request.body), actorOf(request)), 'Timetable slot created')));
adminRouter.delete('/academic/timetable-slots/:id', requirePermission('academic.timetable.update'), handle(async (request, response) => { await scheduling.deleteTimetableSlot(idParam.parse(request.params.id), actorOf(request)); ok(response, null, 'Timetable slot deleted'); }));
adminRouter.get('/academic/timetable/validate', requirePermission('academic.timetable.view'), handle(async (request, response) => { const { termId } = z.object({ termId: idParam }).parse(request.query); ok(response, await scheduling.validateTimetable(termId)); }));
adminRouter.post('/academic/timetable/publish', requirePermission('academic.timetable.publish'), handle(async (request, response) => { const { termId } = z.object({ termId: idParam }).parse(request.body); ok(response, await scheduling.publishTimetable(termId, actorOf(request)), 'Timetable published'); }));
adminRouter.get('/academic/workload', requirePermission('academic.class-sections.view', { scoped: true }), handle(async (request, response) => { const { termId } = z.object({ termId: idParam }).parse(request.query); ok(response, await scheduling.workloadSummary(termId, request.scope)); }));
