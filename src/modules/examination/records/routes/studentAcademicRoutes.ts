import { Router } from 'express';
import { requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { attendanceReport, attendanceShortageReport, calculateGpa, createAttendanceSession, createExamination, downloadUnofficialTranscriptPdf, enterMarks, generateTranscript, listExaminations, listStudentMarks, publishExaminationMarks, recordAttendance, studentExaminationSchedule, updateExamination } from '../controllers/studentAcademicController.js';

const router = Router();
const academic = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER', 'DEPARTMENT_HEAD', 'FACULTY_DEAN')];
const student = [requireAuth, requireRoles('STUDENT')];

router.post('/admin/academic/attendance/sessions', ...academic, createAttendanceSession);
router.post('/admin/academic/attendance/sessions/:id/records', ...academic, recordAttendance);
router.get('/student/academic/attendance', ...student, attendanceReport);
router.get('/admin/students/:studentId/academic/attendance', ...academic, attendanceReport);
router.get('/admin/academic/reports/attendance-shortages', ...academic, attendanceShortageReport);

router.get('/admin/academic/examinations', ...academic, listExaminations);
router.post('/admin/academic/examinations', ...academic, createExamination);
router.patch('/admin/academic/examinations/:id', ...academic, updateExamination);
router.get('/student/academic/examinations/schedule', ...student, studentExaminationSchedule);
router.post('/admin/academic/examinations/:id/publish-marks', ...academic, publishExaminationMarks);
router.post('/admin/academic/examinations/:id/marks', ...academic, enterMarks);
router.get('/student/academic/marks', ...student, listStudentMarks);
router.get('/admin/students/:studentId/academic/marks', ...academic, listStudentMarks);

router.get('/student/academic/gpa', ...student, calculateGpa);
router.get('/admin/students/:studentId/academic/gpa', ...academic, calculateGpa);
router.get('/student/academic/transcript', ...student, generateTranscript);
router.get('/student/academic/transcript/pdf', ...student, downloadUnofficialTranscriptPdf);
router.post('/admin/students/:studentId/academic/transcript', ...academic, generateTranscript);
router.get('/admin/students/:studentId/academic/transcript/pdf', ...academic, downloadUnofficialTranscriptPdf);

export default router;
