import { Router } from 'express';
import { requireAuth, requireRoles } from '../middlewares/auth.js';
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

// Offerings browsing for registration
router.get('/student/registration/offerings', requireAuth, browseOfferings);
router.get('/admin/registrations/offerings', ...admin, browseOfferings);

// Student registration endpoints
router.post('/student/registrations', ...student, studentRegisterCourse);
router.get('/student/registrations', ...student, listStudentRegistrations);
router.delete('/student/registrations/:id', requireAuth, dropCourse);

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
