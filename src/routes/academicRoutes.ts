import { Router } from 'express';
import {
  adminAcademicUnits,
  adminDegreeTypes,
  adminDegrees,
  adminDepartments,
  adminPrograms,
  adminSessions,
  adminSessionPrograms,
  createAcademicUnit,
  deleteAcademicUnit,
  deleteDepartment,
  createDegreeType,
  createDegree,
  createDepartment,
  createProgram,
  createSession,
  createSessionProgram,
  getAcademicUnit,
  publicDegrees,
  publicDepartments,
  publicFaculties,
  publicPrograms,
  publicSessionPrograms,
  publicSessions,
  updateAcademicUnit,
  updateDegreeType,
  updateDegree,
  updateDepartment,
  updateProgram,
  updateSession,
  updateSessionProgram,
} from '../controllers/academicController.js';
import {
  archiveSpecialization,
  approveAcademicCurriculum,
  createSpecialization,
  listSpecializations,
  updateSpecialization,
} from '../controllers/academicStructureWorkflowController.js';
import {
  adminCalendarEvents,
  createCalendarEvent,
  getCalendarEvent,
  publicCalendarEvents,
  updateCalendarEvent,
  currentWindows,
} from '../controllers/academicCalendarController.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';
import {
  adminCourseCategories,
  adminCourses,
  createCourse,
  createCourseCategory,
  createCorequisite,
  createEquivalency,
  createPrerequisite,
  deleteCorequisite,
  deleteEquivalency,
  deletePrerequisite,
  getCourse,
  updateCourse,
  updateCourseCategory,
} from '../controllers/courseController.js';
import {
  approveVersion,
  createCurriculum,
  createCurriculumCourse,
  createCurriculumSemester,
  createElectiveGroup,
  createVersion,
  deleteCurriculumCourse,
  deleteCurriculumSemester,
  deleteElectiveGroup,
  getCurriculum,
  getVersion,
  listCurricula,
  listVersions,
  publishVersion,
  rejectVersion,
  submitVersion,
  updateCurriculum,
  updateCurriculumCourse,
  updateCurriculumSemester,
  updateElectiveGroup,
  updateVersion,
  cloneVersion,
  validateCurriculumVersion,
  archiveVersion,
} from '../controllers/curriculumController.js';
import {
  approveGradingVersion,
  approvePolicyVersion,
  createGradeScale,
  createGradingSystem,
  createGradingVersion,
  createPolicy,
  createPolicyVersion,
  deleteGradeScale,
  getGradingSystem,
  getGradingVersion,
  getPolicy,
  getPolicyVersion,
  listGradingSystems,
  listGradingVersions,
  listPolicies,
  listPolicyVersions,
  rejectVersion as rejectGradingOrPolicyVersion,
  submitGradingVersion,
  submitPolicyVersion,
  updateGradeScale,
  updateGradingSystem,
  updatePolicy,
  publishGradingVersion,
  publishPolicyVersion,
  archiveGradingVersion,
  archivePolicyVersion,
} from '../controllers/gradingPolicyController.js';
import {
  createProgrammeGradingAssignment,
  endProgrammeGradingAssignment,
  listProgrammeGradingAssignments,
} from '../controllers/gradingAssignmentController.js';

import {
  academicStructureOverview,
  createCohort,
  createPathway,
  createStructureRule,
  deletePathway,
  getCohort,
  getStructureRule,
  listCohorts,
  listPathways,
  listStructureRules,
  updateCohort,
  listCohortSections,
  getCohortSection,
  createCohortSection,
  updateCohortSection,
  deleteCohortSection,
  updatePathway,
  updateStructureRule,
} from '../controllers/academicStructureController.js';
import {
  createOffering,
  createSection,
  listSections,
  closeSection,
  cancelSection,
  deleteOffering,
  deleteSection,
  generateOfferings,
  openOffering,
  closeOffering,
  getOffering,
  listOfferings,
  offeringSuggestions,
  updateOffering,
  updateSection,
} from '../controllers/courseOfferingController.js';
import {
  archiveRequirement,
  createRequirement,
  deleteRequirement,
  listRequirements,
  publishRequirement,
  updateRequirement,
  validateRequirements,
} from '../controllers/programmeRequirementController.js';
import {
  adminCourseOutline,
  publicCourseOutline,
  versionHecCompliance,
} from '../controllers/courseOutlineController.js';
import {
  cancelTimetableSlot,
  createAcademicRoom,
  createTimetableSlot,
  listAcademicBuildings,
  createAcademicBuilding,
  updateAcademicBuilding,
  archiveAcademicBuilding,
  getInstitutionProfile,
  listAcademicRooms,
  listTimetableSlots,
  updateAcademicRoom,
  updateInstitutionProfile,
  updateTimetableSlot,
  validateTimetableDraft,
} from '../controllers/academicSchedulingController.js';
import { academicLookup, academicSidebarBadges, listAcademicResource } from '../controllers/academicModuleController.js';
import { requireAcademicResourcePermission } from '../middlewares/hrPermissions.js';
import { requirePermission } from '../middlewares/hrPermissions.js';
import {
  advanceBatchResource,
  closeBatchResource,
  createBatchResource,
  deleteBatchResource,
  getBatchRegistrationPlanResource,
  getBatchResource,
  listBatchStudentsResource,
  listBatchesResource,
  lookupBatchesResource,
  updateBatchResource,
} from '../controllers/batchController.js';
import {
  getCurrentTermResource,
  getTermCalendarResource,
  getUpcomingCalendarResource,
  lookupTermsResource,
} from '../controllers/academicCalendarSupportController.js';
import {
  beginTermExams,
  beginTermGrading,
  closeTerm,
  createTermResource,
  deleteTermResource,
  getTermResource,
  listTermsResource,
  openTermRegistration,
  setCurrentTermResource,
  startTerm,
  updateTermResource,
} from '../controllers/termController.js';
import {
  closeAcademicYearResource,
  createAcademicYearResource,
  deleteAcademicYearResource,
  getAcademicYearResource,
  listAcademicYearsResource,
  lookupAcademicYearsResource,
  setCurrentAcademicYearResource,
  updateAcademicYearResource,
} from '../controllers/academicYearController.js';
import {
  addPrerequisiteRelationship,
  getCourseDependents,
  getCoursePrerequisiteChain,
  getCoursePrerequisites,
  listPrerequisiteRelationships,
  removePrerequisiteRelationship,
  updatePrerequisiteRelationship,
} from '../controllers/prerequisiteController.js';
import {
  archiveCourseCatalog,
  createCourseCatalog,
  createCourseOutcome,
  deleteCourseCatalog,
  deleteCourseOutcome,
  getCourse as getCourseCatalog,
  listCourses as listCoursesCatalog,
  listCourseOutcomes,
  lookupCourses,
  reorderCourseOutcomes,
  updateCourseCatalog,
  updateCourseOutcome,
} from '../controllers/courseCatalogController.js';
import {
  activateCurriculumResource,
  addCurriculumItemResource,
  addCurriculumElectiveGroup,
  approveCurriculumResource,
  bulkSaveCurriculumItems,
  cloneCurriculumResource,
  createCurriculumResource,
  deleteCurriculumElectiveGroup,
  deleteCurriculumItemResource,
  deleteCurriculumResource,
  getCurriculumResource,
  getCurriculumSummary,
  listCurriculaResource,
  lookupCurricula,
  retireCurriculumResource,
  updateCurriculumElectiveGroup,
  updateCurriculumItemResource,
  updateCurriculumResource,
} from '../controllers/curriculumControllerV2.js';
import {
  archiveDegreeLevel,
  createDegreeLevel,
  deleteDegreeLevel,
  getDegreeLevel,
  listDegreeLevels,
  lookupDegreeLevels,
  updateDegreeLevel,
} from '../controllers/degreeLevelController.js';
import {
  createProgram as createProgramRecord,
  deleteProgram as archiveProgramRecord,
  getActiveDegreeLevelRule,
  getProgram as getProgramRecord,
  listPrograms,
  updateProgram as updateProgramRecord,
  updateProgramStatus,
} from '../controllers/programController.js';

const router = Router();
router.get('/public/departments', publicDepartments);
router.get('/public/faculties', publicFaculties);
router.get('/public/degrees', publicDegrees);
router.get('/public/programs', publicPrograms);
router.get('/public/admission-sessions', publicSessions);
router.get('/public/admission-sessions/:id/programs', publicSessionPrograms);
router.get('/public/academic-calendar-events', publicCalendarEvents);
router.get('/academic/windows/current', currentWindows);
const admin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];
const academicAdmin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER', 'FACULTY_DEAN', 'DEPARTMENT_HEAD')];
const academicCrud = (permission: string) => [...academicAdmin, requirePermission(permission)];
router.get('/admin/academic/sidebar-badges', ...academicAdmin, academicSidebarBadges);
router.get('/admin/academic/lookups/:resource', ...academicAdmin, requireAcademicResourcePermission('view'), academicLookup);

// Chunk 1: academic structure and curriculum workflows.
router.get('/admin/academic/programs', ...academicCrud('academic.program.view'), listPrograms);
router.get('/admin/academic/programs/:id', ...academicCrud('academic.program.view'), getProgramRecord);
router.post('/admin/academic/programs', ...academicCrud('academic.program.create'), createProgramRecord);
router.put('/admin/academic/programs/:id', ...academicCrud('academic.program.update'), updateProgramRecord);
router.patch('/admin/academic/programs/:id/status', ...academicCrud('academic.program.update'), updateProgramStatus);
router.delete('/admin/academic/programs/:id', ...academicCrud('academic.program.delete'), archiveProgramRecord);
router.patch('/admin/academic/programs/:id', ...academicCrud('academic.program.update'), updateProgram);
router.get('/admin/academic/degree-levels/lookup', ...academicCrud('academic.degree_level.view'), lookupDegreeLevels);
router.get('/admin/academic/degree-levels', ...academicCrud('academic.degree_level.view'), listDegreeLevels);
router.get('/admin/academic/degree-levels/:id', ...academicCrud('academic.degree_level.view'), getDegreeLevel);
router.post('/admin/academic/degree-levels', ...academicCrud('academic.degree_level.create'), createDegreeLevel);
router.put('/admin/academic/degree-levels/:id', ...academicCrud('academic.degree_level.update'), updateDegreeLevel);
router.patch('/admin/academic/degree-levels/:id/archive', ...academicCrud('academic.degree_level.delete'), archiveDegreeLevel);
router.delete('/admin/academic/degree-levels/:id', ...academicCrud('academic.degree_level.delete'), deleteDegreeLevel);
router.get('/admin/academic/degree-levels/:id/active-rule', ...academicCrud('academic.degree_level.view'), getActiveDegreeLevelRule);
router.get('/admin/academic/academic-years/lookup', ...academicCrud('academic.academic_year.view'), lookupAcademicYearsResource);
router.get('/admin/academic/academic-years', ...academicCrud('academic.academic_year.view'), listAcademicYearsResource);
router.get('/admin/academic/academic-years/:id', ...academicCrud('academic.academic_year.view'), getAcademicYearResource);
router.post('/admin/academic/academic-years', ...academicCrud('academic.academic_year.create'), createAcademicYearResource);
router.put('/admin/academic/academic-years/:id', ...academicCrud('academic.academic_year.update'), updateAcademicYearResource);
router.patch('/admin/academic/academic-years/:id', ...academicCrud('academic.academic_year.update'), updateAcademicYearResource);
router.post('/admin/academic/academic-years/:id/set-current', ...academicCrud('academic.academic_year.update'), setCurrentAcademicYearResource);
router.post('/admin/academic/academic-years/:id/close', ...academicCrud('academic.academic_year.update'), closeAcademicYearResource);
router.delete('/admin/academic/academic-years/:id', ...academicCrud('academic.academic_year.delete'), deleteAcademicYearResource);
router.get('/admin/academic/terms/lookup', ...academicCrud('academic.term.view'), lookupTermsResource);
router.get('/admin/academic/terms/current', ...academicCrud('academic.term.view'), getCurrentTermResource);
router.get('/admin/academic/terms', ...academicCrud('academic.term.view'), listTermsResource);
router.get('/admin/academic/terms/:id', ...academicCrud('academic.term.view'), getTermResource);
router.get('/admin/academic/terms/:id/calendar', ...academicCrud('academic.term.view'), getTermCalendarResource);
router.post('/admin/academic/terms', ...academicCrud('academic.term.create'), createTermResource);
router.put('/admin/academic/terms/:id', ...academicCrud('academic.term.update'), updateTermResource);
router.patch('/admin/academic/terms/:id', ...academicCrud('academic.term.update'), updateTermResource);
router.delete('/admin/academic/terms/:id', ...academicCrud('academic.term.delete'), deleteTermResource);
router.post('/admin/academic/terms/:id/set-current', ...academicCrud('academic.term.update'), setCurrentTermResource);
router.post('/admin/academic/terms/:id/open-registration', ...academicCrud('academic.term.transition'), openTermRegistration);
router.post('/admin/academic/terms/:id/start', ...academicCrud('academic.term.transition'), startTerm);
router.post('/admin/academic/terms/:id/begin-exams', ...academicCrud('academic.term.transition'), beginTermExams);
router.post('/admin/academic/terms/:id/begin-grading', ...academicCrud('academic.term.transition'), beginTermGrading);
router.post('/admin/academic/terms/:id/close', ...academicCrud('academic.term.transition'), closeTerm);
router.get('/admin/academic/calendar/upcoming', ...academicCrud('academic.term.view'), getUpcomingCalendarResource);
router.get('/admin/academic/batches/lookup', ...academicCrud('academic.batch.view'), lookupBatchesResource);
router.get('/admin/academic/batches', ...academicCrud('academic.batch.view'), listBatchesResource);
router.post('/admin/academic/batches', ...academicCrud('academic.batch.create'), createBatchResource);
router.get('/admin/academic/batches/:id', ...academicCrud('academic.batch.view'), getBatchResource);
router.put('/admin/academic/batches/:id', ...academicCrud('academic.batch.update'), updateBatchResource);
router.patch('/admin/academic/batches/:id', ...academicCrud('academic.batch.update'), updateBatchResource);
router.post('/admin/academic/batches/:id/advance-semester', ...academicCrud('academic.batch.update'), advanceBatchResource);
router.post('/admin/academic/batches/:id/close', ...academicCrud('academic.batch.update'), closeBatchResource);
router.delete('/admin/academic/batches/:id', ...academicCrud('academic.batch.delete'), deleteBatchResource);
router.get('/admin/academic/batches/:id/students', ...academicCrud('academic.batch.view'), listBatchStudentsResource);
router.get('/admin/academic/batches/:id/registration-plan', ...academicCrud('academic.batch.view'), getBatchRegistrationPlanResource);
router.get('/admin/academic/courses/lookup', ...academicCrud('academic.course.view'), lookupCourses);
router.get('/admin/academic/courses', ...academicCrud('academic.course.view'), listCoursesCatalog);
router.get('/admin/academic/courses/:id', ...academicCrud('academic.course.view'), getCourseCatalog);
router.post('/admin/academic/courses', ...academicCrud('academic.course.create'), createCourseCatalog);
router.put('/admin/academic/courses/:id', ...academicCrud('academic.course.update'), updateCourseCatalog);
router.patch('/admin/academic/courses/:id', ...academicCrud('academic.course.update'), updateCourseCatalog);
router.patch('/admin/academic/courses/:id/archive', ...academicCrud('academic.course.update'), archiveCourseCatalog);
router.delete('/admin/academic/courses/:id', ...academicCrud('academic.course.delete'), deleteCourseCatalog);
router.get('/admin/academic/courses/:courseId/outcomes', ...academicCrud('academic.course.view'), listCourseOutcomes);
router.post('/admin/academic/courses/:courseId/outcomes', ...academicCrud('academic.course.update'), createCourseOutcome);
router.put('/admin/academic/courses/:courseId/outcomes/reorder', ...academicCrud('academic.course.update'), reorderCourseOutcomes);
router.put('/admin/academic/courses/:courseId/outcomes/:outcomeId', ...academicCrud('academic.course.update'), updateCourseOutcome);
router.patch('/admin/academic/courses/:courseId/outcomes/:outcomeId', ...academicCrud('academic.course.update'), updateCourseOutcome);
router.delete('/admin/academic/courses/:courseId/outcomes/:outcomeId', ...academicCrud('academic.course.update'), deleteCourseOutcome);
router.get('/admin/academic/prerequisites', ...academicCrud('academic.prerequisite.view'), listPrerequisiteRelationships);
router.post('/admin/academic/prerequisites', ...academicCrud('academic.prerequisite.create'), addPrerequisiteRelationship);
router.put('/admin/academic/prerequisites/:id', ...academicCrud('academic.prerequisite.update'), updatePrerequisiteRelationship);
router.patch('/admin/academic/prerequisites/:id', ...academicCrud('academic.prerequisite.update'), updatePrerequisiteRelationship);
router.delete('/admin/academic/prerequisites/:id', ...academicCrud('academic.prerequisite.delete'), removePrerequisiteRelationship);
router.get('/admin/academic/courses/:courseId/prerequisites', ...academicCrud('academic.prerequisite.view'), getCoursePrerequisites);
router.get('/admin/academic/courses/:courseId/dependents', ...academicCrud('academic.prerequisite.view'), getCourseDependents);
router.get('/admin/academic/courses/:courseId/prerequisite-chain', ...academicCrud('academic.prerequisite.view'), getCoursePrerequisiteChain);
router.get('/admin/academic/curricula/lookup', ...academicCrud('academic.curriculum.view'), lookupCurricula);
router.get('/admin/academic/curricula', ...academicCrud('academic.curriculum.view'), listCurriculaResource);
router.post('/admin/academic/curricula', ...academicCrud('academic.curriculum.create'), createCurriculumResource);
router.get('/admin/academic/curricula/:id', ...academicCrud('academic.curriculum.view'), getCurriculumResource);
router.put('/admin/academic/curricula/:id', ...academicCrud('academic.curriculum.update'), updateCurriculumResource);
router.patch('/admin/academic/curricula/:id', ...academicCrud('academic.curriculum.update'), updateCurriculumResource);
router.delete('/admin/academic/curricula/:id', ...academicCrud('academic.curriculum.delete'), deleteCurriculumResource);
router.put('/admin/academic/curricula/:id/items', ...academicCrud('academic.curriculum.update'), bulkSaveCurriculumItems);
router.post('/admin/academic/curricula/:id/items', ...academicCrud('academic.curriculum.update'), addCurriculumItemResource);
router.put('/admin/academic/curricula/:id/items/:itemId', ...academicCrud('academic.curriculum.update'), updateCurriculumItemResource);
router.patch('/admin/academic/curricula/:id/items/:itemId', ...academicCrud('academic.curriculum.update'), updateCurriculumItemResource);
router.delete('/admin/academic/curricula/:id/items/:itemId', ...academicCrud('academic.curriculum.update'), deleteCurriculumItemResource);
router.post('/admin/academic/curricula/:id/elective-groups', ...academicCrud('academic.curriculum.update'), addCurriculumElectiveGroup);
router.put('/admin/academic/curricula/:id/elective-groups/:groupId', ...academicCrud('academic.curriculum.update'), updateCurriculumElectiveGroup);
router.patch('/admin/academic/curricula/:id/elective-groups/:groupId', ...academicCrud('academic.curriculum.update'), updateCurriculumElectiveGroup);
router.delete('/admin/academic/curricula/:id/elective-groups/:groupId', ...academicCrud('academic.curriculum.update'), deleteCurriculumElectiveGroup);
router.get('/admin/academic/curricula/:id/summary', ...academicCrud('academic.curriculum.view'), getCurriculumSummary);
router.post('/admin/academic/curricula/:id/approve', ...academicCrud('academic.curriculum.approve'), approveCurriculumResource);
router.post('/admin/academic/curricula/:id/activate', ...academicCrud('academic.curriculum.update'), activateCurriculumResource);
router.post('/admin/academic/curricula/:id/retire', ...academicCrud('academic.curriculum.update'), retireCurriculumResource);
router.post('/admin/academic/curricula/:id/clone', ...academicCrud('academic.curriculum.create'), cloneCurriculumResource);
router.get('/admin/academic/specializations', ...academicCrud('academic.specialization.view'), listSpecializations);
router.post('/admin/academic/specializations', ...academicCrud('academic.specialization.create'), createSpecialization);
router.patch('/admin/academic/specializations/:id', ...academicCrud('academic.specialization.update'), updateSpecialization);
router.delete('/admin/academic/specializations/:id', ...academicCrud('academic.specialization.delete'), archiveSpecialization);
router.post('/admin/academic/curriculum-versions/:versionId/approve', ...academicCrud('academic.curriculum.approve'), approveAcademicCurriculum);
router.get('/admin/academic/:resource', ...academicAdmin, requireAcademicResourcePermission('view'), listAcademicResource);
router.get('/admin/institution/profile', ...admin, getInstitutionProfile);
router.put('/admin/institution/profile', ...admin, updateInstitutionProfile);
router.get('/admin/academic/rooms', ...academicAdmin, listAcademicRooms);
router.post('/admin/academic/rooms', ...academicAdmin, createAcademicRoom);
router.patch('/admin/academic/rooms/:id', ...academicAdmin, updateAcademicRoom);
router.get('/admin/academic/timetable', ...academicAdmin, listTimetableSlots);
router.post('/admin/academic/timetable', ...academicAdmin, createTimetableSlot);
router.post('/admin/academic/timetable/validate', ...academicAdmin, validateTimetableDraft);
router.patch('/admin/academic/timetable/:id', ...academicAdmin, updateTimetableSlot);
router.delete('/admin/academic/timetable/:id', ...academicAdmin, cancelTimetableSlot);
router.get('/admin/academic/buildings', ...academicCrud('academic.room.view'), listAcademicBuildings);
router.post('/admin/academic/buildings', ...academicCrud('academic.room.create'), createAcademicBuilding);
router.patch('/admin/academic/buildings/:id', ...academicCrud('academic.room.update'), updateAcademicBuilding);
router.delete('/admin/academic/buildings/:id', ...academicCrud('academic.room.delete'), archiveAcademicBuilding);
router.get('/admin/calendar-events', ...admin, adminCalendarEvents);
router.get('/admin/calendar-events/:id', ...admin, getCalendarEvent);
router.post('/admin/calendar-events', ...admin, createCalendarEvent);
router.patch('/admin/calendar-events/:id', ...admin, updateCalendarEvent);
router.get('/admin/course-categories', ...admin, adminCourseCategories);
router.post('/admin/course-categories', ...admin, createCourseCategory);
router.patch('/admin/course-categories/:id', ...admin, updateCourseCategory);
router.get('/admin/courses', ...admin, adminCourses);
router.get('/admin/courses/:id', ...admin, getCourse);
router.post('/admin/courses', ...admin, createCourse);
router.patch('/admin/courses/:id', ...admin, updateCourse);
router.post('/admin/courses/:id/prerequisites', ...admin, createPrerequisite);
router.delete('/admin/course-prerequisites/:id', ...admin, deletePrerequisite);
router.post('/admin/courses/:id/corequisites', ...admin, createCorequisite);
router.delete('/admin/course-corequisites/:id', ...admin, deleteCorequisite);
router.post('/admin/courses/:id/equivalencies', ...admin, createEquivalency);
router.delete('/admin/course-equivalencies/:id', ...admin, deleteEquivalency);
router.get('/admin/programs/:programId/curricula', ...admin, listCurricula);
router.post('/admin/programs/:programId/curricula', ...admin, createCurriculum);
router.get('/admin/curricula/:id', ...admin, getCurriculum);
router.patch('/admin/curricula/:id', ...admin, updateCurriculum);
router.get('/admin/curricula/:id/versions', ...admin, listVersions);
router.post('/admin/curricula/:id/versions', ...admin, createVersion);
router.get('/admin/curriculum-versions/:id', ...admin, getVersion);
router.patch('/admin/curriculum-versions/:id', ...admin, updateVersion);
router.post('/admin/curriculum-versions/:id/clone', ...admin, cloneVersion);
router.post('/admin/curriculum-versions/:id/semesters', ...admin, createCurriculumSemester);
router.patch('/admin/curriculum-semesters/:id', ...admin, updateCurriculumSemester);
router.delete('/admin/curriculum-semesters/:id', ...admin, deleteCurriculumSemester);
router.post('/admin/curriculum-semesters/:id/elective-groups', ...admin, createElectiveGroup);
router.patch('/admin/curriculum-elective-groups/:id', ...admin, updateElectiveGroup);
router.delete('/admin/curriculum-elective-groups/:id', ...admin, deleteElectiveGroup);
router.post('/admin/curriculum-semesters/:id/courses', ...admin, createCurriculumCourse);
router.patch('/admin/curriculum-courses/:id', ...admin, updateCurriculumCourse);
router.delete('/admin/curriculum-courses/:id', ...admin, deleteCurriculumCourse);
router.post('/admin/curriculum-versions/:id/validate', ...admin, validateCurriculumVersion);
router.post('/admin/curriculum-versions/:id/submit', ...admin, submitVersion);
router.post('/admin/curriculum-versions/:id/approve', ...admin, approveVersion);
router.post('/admin/curriculum-versions/:id/reject', ...admin, rejectVersion);
router.post('/admin/curriculum-versions/:id/publish', ...admin, publishVersion);
router.post('/admin/curricula/versions/:id/archive', ...admin, archiveVersion);
router.post('/admin/curriculum-versions/:id/archive', ...admin, archiveVersion);
router.get('/admin/grading-systems', ...admin, listGradingSystems);
router.post('/admin/grading-systems', ...admin, createGradingSystem);
router.get('/admin/grading-systems/:id', ...admin, getGradingSystem);
router.patch('/admin/grading-systems/:id', ...admin, updateGradingSystem);
router.get('/admin/grading-systems/:id/versions', ...admin, listGradingVersions);
router.post('/admin/grading-systems/:id/versions', ...admin, createGradingVersion);
router.get('/admin/grading-versions/:id', ...admin, getGradingVersion);
router.post('/admin/grading-versions/:id/grade-scales', ...admin, createGradeScale);
router.patch('/admin/grade-scales/:id', ...admin, updateGradeScale);
router.delete('/admin/grade-scales/:id', ...admin, deleteGradeScale);
router.post('/admin/grading-versions/:id/submit', ...admin, submitGradingVersion);
router.post('/admin/grading-versions/:id/approve', ...admin, approveGradingVersion);
router.post('/admin/grading-versions/:id/reject', ...admin, rejectGradingOrPolicyVersion);
router.post('/admin/grading-versions/:id/publish', ...admin, publishGradingVersion);
router.post('/admin/grading-versions/:id/archive', ...admin, archiveGradingVersion);
router.get('/admin/programmes/:programId/grading-assignments', ...admin, listProgrammeGradingAssignments);
router.post('/admin/programmes/:programId/grading-assignments', ...admin, createProgrammeGradingAssignment);
router.patch('/admin/grading-assignments/:id/end', ...admin, endProgrammeGradingAssignment);
router.get('/admin/academic-policies', ...admin, listPolicies);
router.post('/admin/academic-policies', ...admin, createPolicy);
router.get('/admin/academic-policies/:id', ...admin, getPolicy);
router.patch('/admin/academic-policies/:id', ...admin, updatePolicy);
router.get('/admin/academic-policies/:id/versions', ...admin, listPolicyVersions);
router.post('/admin/academic-policies/:id/versions', ...admin, createPolicyVersion);
router.get('/admin/academic-policy-versions/:id', ...admin, getPolicyVersion);
router.post('/admin/academic-policy-versions/:id/submit', ...admin, submitPolicyVersion);
router.post('/admin/academic-policy-versions/:id/approve', ...admin, approvePolicyVersion);
router.post('/admin/academic-policy-versions/:id/reject', ...admin, rejectGradingOrPolicyVersion);
router.post('/admin/academic-policy-versions/:id/publish', ...admin, publishPolicyVersion);
router.post('/admin/academic-policy-versions/:id/archive', ...admin, archivePolicyVersion);
router.get('/admin/academic-units', ...admin, adminAcademicUnits);
router.get('/admin/academic-units/:id', ...admin, getAcademicUnit);
router.post('/admin/academic-units', ...admin, createAcademicUnit);
router.patch('/admin/academic-units/:id', ...admin, updateAcademicUnit);
router.delete('/admin/academic-units/:id', ...admin, deleteAcademicUnit);
router.get('/admin/degree-types', ...admin, adminDegreeTypes);
router.post('/admin/degree-types', ...admin, createDegreeType);
router.patch('/admin/degree-types/:id', ...admin, updateDegreeType);
router.post('/admin/departments', ...admin, createDepartment);
router.post('/admin/degrees', ...admin, createDegree);
router.post('/admin/programs', ...admin, createProgram);
router.post('/admin/admission-sessions', ...admin, createSession);
router.post(
  '/admin/admission-sessions/:sessionId/programs/:programId',
  ...admin,
  createSessionProgram
);
router.get('/admin/departments', ...admin, adminDepartments);
router.get('/admin/degree-levels', ...academicCrud('academic.degree_level.view'), lookupDegreeLevels);
router.get('/admin/degree-levels/:id/active-rule', ...academicCrud('academic.degree_level.view'), getActiveDegreeLevelRule);
router.get('/admin/degrees', ...admin, adminDegrees);
router.get('/admin/programs', ...admin, adminPrograms);
router.get('/admin/admission-sessions', ...admin, adminSessions);
router.get('/admin/admission-sessions/:sessionId/programs', ...admin, adminSessionPrograms);
router.patch('/admin/departments/:id', ...admin, updateDepartment);
router.delete('/admin/departments/:id', ...admin, deleteDepartment);
router.patch('/admin/degrees/:id', ...admin, updateDegree);
router.patch('/admin/programs/:id', ...admin, updateProgram);
router.patch('/admin/admission-sessions/:id', ...admin, updateSession);
router.patch('/admin/admission-sessions/:sessionId/programs/:id', ...admin, updateSessionProgram);
// --- Academic structure (HEC rules, outlines, pathways, cohorts) ---
router.get('/public/programs/:programId/course-outline', publicCourseOutline);
router.get('/public/programmes/:id/curriculum-outline', publicCourseOutline);
router.get('/admin/academic-structure/overview', ...admin, academicStructureOverview);
router.get('/admin/programme-structure-rules', ...admin, listStructureRules);
router.post('/admin/programme-structure-rules', ...admin, createStructureRule);
router.get('/admin/programme-structure-rules/:id', ...admin, getStructureRule);
router.patch('/admin/programme-structure-rules/:id', ...admin, updateStructureRule);
router.get('/admin/programs/:programId/course-outline', ...admin, adminCourseOutline);
router.get('/admin/curriculum-versions/:id/hec-compliance', ...admin, versionHecCompliance);
router.get('/admin/programme-pathways', ...admin, listPathways);
router.post('/admin/programme-pathways', ...admin, createPathway);
router.patch('/admin/programme-pathways/:id', ...admin, updatePathway);
router.delete('/admin/programme-pathways/:id', ...admin, deletePathway);
router.get('/admin/programme-cohorts', ...admin, listCohorts);
router.post('/admin/programme-cohorts', ...admin, createCohort);
router.get('/admin/programme-cohorts/:id', ...admin, getCohort);
router.patch('/admin/programme-cohorts/:id', ...admin, updateCohort);
router.get('/admin/programme-cohorts/:cohortId/sections', ...admin, listCohortSections);
router.post('/admin/programme-cohorts/:cohortId/sections', ...admin, createCohortSection);
router.get('/admin/programme-cohort-sections/:id', ...admin, getCohortSection);
router.patch('/admin/programme-cohort-sections/:id', ...admin, updateCohortSection);
router.delete('/admin/programme-cohort-sections/:id', ...admin, deleteCohortSection);
router.get('/admin/course-offerings', ...admin, listOfferings);
router.post('/admin/course-offerings', ...admin, createOffering);
router.get('/admin/course-offerings/:id', ...admin, getOffering);
router.get('/admin/course-offering-sections', ...admin, listSections);
router.patch('/admin/course-offerings/:id', ...admin, updateOffering);
router.post('/admin/course-offerings/:id/open', ...academicCrud('academic.offering.update'), openOffering);
router.post('/admin/course-offerings/:id/close', ...academicCrud('academic.offering.update'), closeOffering);
router.delete('/admin/course-offerings/:id', ...admin, deleteOffering);
router.post('/admin/course-offerings/:id/sections', ...admin, createSection);
router.patch('/admin/course-offering-sections/:id', ...admin, updateSection);
router.post('/admin/course-offering-sections/:id/close', ...admin, closeSection);
router.post('/admin/course-offering-sections/:id/cancel', ...admin, cancelSection);
router.delete('/admin/course-offering-sections/:id', ...admin, deleteSection);
router.get('/admin/semesters/:id/offering-suggestions', ...admin, offeringSuggestions);
router.post('/admin/semesters/:id/generate-offerings', ...admin, generateOfferings);
router.get('/admin/programs/:programId/requirements', ...admin, listRequirements);
router.post('/admin/programs/:programId/requirements', ...admin, createRequirement);
router.post('/admin/programs/:programId/requirements/validate', ...admin, validateRequirements);
router.patch('/admin/programme-requirements/:id', ...admin, updateRequirement);
router.delete('/admin/programme-requirements/:id', ...admin, deleteRequirement);
router.post('/admin/programme-requirements/:id/publish', ...admin, publishRequirement);
router.post('/admin/programme-requirements/:id/archive', ...admin, archiveRequirement);
export default router;
