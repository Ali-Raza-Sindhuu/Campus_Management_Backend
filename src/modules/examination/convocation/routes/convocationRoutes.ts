import { Router } from 'express';
import { requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import {
  attendance,
  attendeesCsv,
  award,
  bulkAttendance,
  createEvent,
  generateInvitations,
  getEvent,
  listEvents,
  registrations,
  removeEvent,
  respondInvitation,
  studentInvitation,
  studentInvitations,
  transitionEvent,
  updateEvent,
} from '../controllers/convocationController.js';

const router = Router();
const admin = [
  requireAuth,
  requireRoles(
    'SUPER_ADMIN',
    'ADMIN',
    'EXAM_CONTROLLER',
    'ACADEMIC_MANAGER',
    'ACADEMIC_OFFICER',
    'FACULTY_DEAN',
    'DEPARTMENT_HEAD'
  ),
];
const student = [requireAuth, requireRoles('STUDENT')];

router.get('/admin/convocations', ...admin, listEvents);
router.post('/admin/convocations', ...admin, createEvent);
router.get('/admin/convocations/:eventId/attendees.csv', ...admin, attendeesCsv);
router.get('/admin/convocations/:eventId/registrations', ...admin, registrations);
router.post('/admin/convocations/:eventId/invitations/generate', ...admin, generateInvitations);
router.post('/admin/convocations/:eventId/attendance/bulk', ...admin, bulkAttendance);
router.post(
  '/admin/convocations/:eventId/registrations/:registrationId/attendance',
  ...admin,
  attendance
);
router.patch('/admin/convocations/:eventId/registrations/:registrationId/award', ...admin, award);
router.post('/admin/convocations/:eventId/transition', ...admin, transitionEvent);
router.get('/admin/convocations/:eventId', ...admin, getEvent);
router.patch('/admin/convocations/:eventId', ...admin, updateEvent);
router.delete('/admin/convocations/:eventId', ...admin, removeEvent);

router.get('/student/convocations', ...student, studentInvitations);
router.get('/student/convocations/:eventId', ...student, studentInvitation);
router.post('/student/convocations/:eventId/respond', ...student, respondInvitation);

export default router;
