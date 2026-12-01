import { Router } from 'express';
import { requireAuth, requireRoles } from '../middlewares/auth.js';
import { requirePermission } from '../middlewares/hrPermissions.js';
import { closeWindow, createWindow, listWindows, updateWindow } from '../controllers/registrationWindowController.js';
import { cancelAddDrop, createAddDrop, createAdvisor, decideAdmin, decideAdvisor, endAdvisor, getAddDrop, listAddDrop, listAdvisors, updateAdvisor } from '../controllers/addDropAdvisorController.js';
import {
  adminRegisterCourse,
  browseOfferings,
  checkCompletion,
  dropCourse,
  evaluateProgression,
  listStudentProgressions,
  listStudentRegistrations,
  promoteWaitlist,
  studentRegisterCourse,
  submitCourseGrade,
} from '../controllers/courseRegistrationController.js';

const router = Router();
const admin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];
const student = [requireAuth, requireRoles('STUDENT')];
const academicAdmin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER', 'FACULTY_DEAN', 'DEPARTMENT_HEAD'), requirePermission('academic.registration_window.view')];

// Offerings browsing for registration
router.get('/student/registration/offerings', ...student, browseOfferings);
router.get('/admin/registrations/offerings', ...admin, browseOfferings);
router.get('/admin/academic/registration-windows', ...academicAdmin, listWindows);
router.post('/admin/academic/registration-windows', ...academicAdmin, requirePermission('academic.registration_window.create'), createWindow);
router.patch('/admin/academic/registration-windows/:id', ...academicAdmin, requirePermission('academic.registration_window.update'), updateWindow);
router.delete('/admin/academic/registration-windows/:id', ...academicAdmin, requirePermission('academic.registration_window.delete'), closeWindow);
router.post('/student/academic/add-drop', ...student, createAddDrop);
router.get('/student/academic/add-drop', ...student, listAddDrop);
router.get('/student/academic/add-drop/:id', ...student, getAddDrop);
router.delete('/student/academic/add-drop/:id', ...student, cancelAddDrop);
router.get('/admin/academic/add-drop', ...academicAdmin, requirePermission('academic.add_drop.view'), listAddDrop);
router.get('/admin/academic/add-drop/:id', ...academicAdmin, requirePermission('academic.add_drop.view'), getAddDrop);
router.post('/admin/academic/add-drop/:id/approve', ...academicAdmin, requirePermission('academic.add_drop.approve'), decideAdmin);
router.post('/admin/academic/add-drop/:id/reject', ...academicAdmin, requirePermission('academic.add_drop.approve'), decideAdmin);
router.post('/admin/academic/advisor-approvals/:id/decide', ...academicAdmin, requirePermission('academic.advisor_approval.decide'), decideAdvisor);
router.get('/admin/academic/advisor-assignments', ...academicAdmin, requirePermission('academic.advisor_approval.view'), listAdvisors);
router.post('/admin/academic/advisor-assignments', ...academicAdmin, requirePermission('academic.advisor_approval.create'), createAdvisor);
router.patch('/admin/academic/advisor-assignments/:id', ...academicAdmin, requirePermission('academic.advisor_approval.update'), updateAdvisor);
router.delete('/admin/academic/advisor-assignments/:id', ...academicAdmin, requirePermission('academic.advisor_approval.delete'), endAdvisor);

// Student registration endpoints
router.post('/student/registrations', ...student, studentRegisterCourse);
router.get('/student/registrations', ...student, listStudentRegistrations);
router.delete('/student/registrations/:id', ...student, dropCourse);

// Admin registration and override endpoints
router.post('/admin/registrations', ...admin, adminRegisterCourse);
router.get('/admin/students/:studentId/registrations', ...admin, listStudentRegistrations);
router.delete('/admin/registrations/:id', ...admin, dropCourse);
router.post('/admin/registrations/waitlist/:id/promote', ...admin, promoteWaitlist);
router.post('/admin/registrations/:id/grade', ...admin, submitCourseGrade);

// Progression endpoints
router.post('/admin/students/:studentId/progressions/evaluate', ...admin, evaluateProgression);
router.get('/admin/students/:studentId/progressions', ...admin, listStudentProgressions);
router.get('/student/progressions', ...student, listStudentProgressions);

// Programme completion endpoints
router.get('/admin/students/:studentId/completion-check', ...admin, checkCompletion);
router.get('/student/completion-check', ...student, checkCompletion);

export default router;
