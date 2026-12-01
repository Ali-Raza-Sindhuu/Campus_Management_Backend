import { Router } from 'express';
import {
  adminAcademicUnits,
  adminDegreeTypes,
  adminDegrees,
  adminDepartments,
  adminPrograms,
  getProgram,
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
  createCourseRelation,
  createLearningOutcome,
  createSpecialization,
  deleteCourseRelation,
  deleteLearningOutcome,
  listCourseRelations,
  listLearningOutcomes,
  listSpecializations,
  updateLearningOutcome,
  updateSpecialization,
} from '../controllers/academicStructureWorkflowController.js';
import {
  adminAcademicYears,
  adminCalendarEvents,
  adminSemesters,
  createAcademicYear,
  createCalendarEvent,
  createSemester,
  deleteAcademicYear,
  getAcademicYear,
  getCalendarEvent,
  getSemester,
  publicCalendarEvents,
  updateAcademicYear,
  updateCalendarEvent,
  updateSemester,
  activateSemester,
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
router.get('/admin/academic/programs', ...academicCrud('academic.program.view'), adminPrograms);
router.get('/admin/academic/programs/:id', ...academicCrud('academic.program.view'), getProgram);
router.post('/admin/academic/programs', ...academicCrud('academic.program.create'), createProgram);
router.patch('/admin/academic/programs/:id', ...academicCrud('academic.program.update'), updateProgram);
router.get('/admin/academic/courses', ...academicCrud('academic.course.view'), adminCourses);
router.get('/admin/academic/courses/:id', ...academicCrud('academic.course.view'), getCourse);
router.post('/admin/academic/courses', ...academicCrud('academic.course.create'), createCourse);
router.patch('/admin/academic/courses/:id', ...academicCrud('academic.course.update'), updateCourse);
router.get('/admin/academic/courses/:courseId/learning-outcomes', ...academicCrud('academic.course.view'), listLearningOutcomes);
router.post('/admin/academic/courses/:courseId/learning-outcomes', ...academicCrud('academic.course.update'), createLearningOutcome);
router.patch('/admin/academic/courses/:courseId/learning-outcomes/:outcomeId', ...academicCrud('academic.course.update'), updateLearningOutcome);
router.delete('/admin/academic/courses/:courseId/learning-outcomes/:outcomeId', ...academicCrud('academic.course.update'), deleteLearningOutcome);
router.get('/admin/academic/courses/:courseId/relations', ...academicCrud('academic.prerequisite.view'), listCourseRelations);
router.post('/admin/academic/courses/:courseId/relations', ...academicCrud('academic.prerequisite.create'), createCourseRelation);
router.delete('/admin/academic/courses/:courseId/relations/:relationId', ...academicCrud('academic.prerequisite.delete'), deleteCourseRelation);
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
router.get('/admin/academic-years', ...admin, adminAcademicYears);
router.get('/admin/academic-years/:id', ...admin, getAcademicYear);
router.post('/admin/academic-years', ...admin, createAcademicYear);
router.patch('/admin/academic-years/:id', ...admin, updateAcademicYear);
router.delete('/admin/academic-years/:id', ...admin, deleteAcademicYear);
router.get('/admin/semesters', ...admin, adminSemesters);
router.get('/admin/semesters/:id', ...admin, getSemester);
router.get('/admin/academic-years/:id/semesters', ...admin, adminSemesters);
router.post('/admin/academic-years/:id/semesters', ...admin, createSemester);
router.patch('/admin/semesters/:id', ...admin, updateSemester);
router.post('/admin/semesters/:id/activate', ...admin, activateSemester);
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
