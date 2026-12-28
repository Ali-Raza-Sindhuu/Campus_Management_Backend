import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { auditContext, requirePortal, requireSession } from '../identity/index.js';
import * as exams from '../exams/exams.service.js';
import { photoFile } from '../students/index.js';
import * as attendance from './attendance.service.js';
import * as teaching from './teaching.service.js';
import { ownAppraisal, saveSelfAssessment } from '../hr/appraisal.service.js';

/** Teacher portal routes — docs/03 §5.2, pages docs/14 T-01…T-15, rules TR1–TR10. The employee always comes from the session. */
const id = z.coerce.number().int().positive();
const text = (min, max) => z.string().trim().min(min).max(max);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time, for example 09:30');
const note = z.string().trim().max(500).optional();
const actor = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const termQuery = (request) => z.object({ termId: id.optional() }).parse(request.query).termId;

export const teacherRouter = Router();
teacherRouter.use(requireSession(), requirePortal('teacher'), handle(async (request, _response, next) => { request.employee = await teaching.me(request.auth.userId); next(); }));
const route = (method, path, controller) => teacherRouter[method](path, handle(controller));

route('get', '/dashboard', async (req, res) => ok(res, await teaching.dashboard(req.employee)));
route('get', '/terms', async (req, res) => ok(res, await teaching.myTerms(req.employee.id)));
route('get', '/my-sections', async (req, res) => ok(res, await teaching.sections(req.employee.id, termQuery(req))));
route('get', '/my-sections/:id', async (req, res) => ok(res, await teaching.sectionDetail(req.employee.id, id.parse(req.params.id))));
route('get', '/my-sections/:id/results', async (req, res) => ok(res, await teaching.results(req.employee.id, id.parse(req.params.id))));
route('get', '/timetable', async (req, res) => ok(res, await teaching.timetable(req.employee.id, termQuery(req))));
route('get', '/students/:id/photo', async (req, res) => {
  const studentId = id.parse(req.params.id);
  await teaching.assertStudent(req.employee.id, studentId);
  const file = await photoFile(studentId);
  res.set({ 'Cache-Control': 'private, no-store', 'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff' }).sendFile(file.absolute);
});

// TR2–TR5 attendance
route('get', '/attendance/unmarked', async (req, res) => {
  const query = z.object({ termId: id.optional(), sectionId: id.optional() }).parse(req.query);
  const { term } = await teaching.sections(req.employee.id, query.termId);
  ok(res, term ? await attendance.unmarked(req.employee.id, term.id, { sectionId: query.sectionId }) : []);
});
route('get', '/my-sections/:id/attendance', async (req, res) => ok(res, await attendance.listSessions(req.employee.id, id.parse(req.params.id))));
route('post', '/my-sections/:id/attendance', async (req, res) => {
  const body = z.object({ sessionDate: z.iso.date(), startTime: time.optional(), endTime: time.optional(), topic: z.string().trim().max(255).optional() }).parse(req.body);
  created(res, await attendance.openSession(req.employee.id, id.parse(req.params.id), body, actor(req)), 'Class opened');
});
route('get', '/attendance/:id', async (req, res) => ok(res, await attendance.sessionDetail(req.employee.id, id.parse(req.params.id))));
route('put', '/attendance/:id', async (req, res) => {
  const body = z.object({ topic: z.string().trim().max(255).optional(), submit: z.boolean().default(false),
    marks: z.array(z.object({ enrollmentId: id, status: z.enum(['present', 'late', 'absent', 'leave']), remarks: note })).max(500) }).parse(req.body);
  ok(res, await attendance.saveSession(req.employee.id, id.parse(req.params.id), body, actor(req)), body.submit ? 'Attendance submitted' : 'Attendance saved');
});
route('post', '/attendance/:id/reopen', async (req, res) => ok(res, await attendance.reopenSession(req.employee.id, id.parse(req.params.id), actor(req)), 'Class reopened'));
route('delete', '/attendance/:id', async (req, res) => ok(res, await attendance.discardSession(req.employee.id, id.parse(req.params.id), actor(req)), 'Class discarded'));
route('get', '/student-leave', async (req, res) => ok(res, await attendance.studentLeave(req.employee.id, z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }).parse(req.query).status)));
route('post', '/student-leave/:id/review', async (req, res) => ok(res, await attendance.reviewStudentLeave(req.employee.id, id.parse(req.params.id), z.object({ decision: z.enum(['approved', 'rejected']), note }).parse(req.body), actor(req)), 'Leave request decided'));

// EX5, EX6 marks: same service as the exam office, with the TR1 ownership check
const components = z.array(z.object({ name: text(2, 120), componentType: z.enum(['quiz', 'assignment', 'midterm', 'final', 'project', 'lab', 'presentation']), totalMarks: z.coerce.number().positive().max(1000), weightPercent: z.coerce.number().min(0).max(100) })).min(1).max(30);
route('put', '/my-sections/:id/assessment-scheme', async (req, res) => { const sectionId = id.parse(req.params.id); await teaching.results(req.employee.id, sectionId); ok(res, await exams.saveAssessmentScheme(sectionId, z.object({ components }).parse(req.body), actor(req)), 'Scheme saved'); });
route('post', '/my-sections/:id/assessment-scheme/lock', async (req, res) => { const sectionId = id.parse(req.params.id); await teaching.results(req.employee.id, sectionId); ok(res, await exams.lockAssessmentScheme(sectionId, actor(req)), 'Scheme locked'); });
route('post', '/my-sections/:id/results/submit', async (req, res) => { const sectionId = id.parse(req.params.id); await teaching.results(req.employee.id, sectionId); ok(res, await exams.submitSectionResults(sectionId, actor(req)), 'Result submitted'); });

// TR6, TR9 advising
route('get', '/advisees', async (req, res) => ok(res, await teaching.advisees(req.employee.id)));
route('get', '/advisees/:id', async (req, res) => ok(res, await teaching.advisee(req.employee.id, id.parse(req.params.id))));
route('get', '/advising-requests', async (req, res) => ok(res, await teaching.advisingRequests(req.employee.id)));
route('post', '/advising-requests/:id/recommend', async (req, res) => ok(res, await teaching.recommend(req.employee.id, id.parse(req.params.id), z.object({ decision: z.enum(['recommended', 'not_recommended']), note }).parse(req.body), actor(req)), 'Recommendation sent to the Registrar'));
route('get', '/supervisions', async (req, res) => ok(res, await teaching.supervisions(req.employee.id)));

// TR10 posts
route('get', '/my-sections/:id/posts', async (req, res) => ok(res, await teaching.listPosts(req.employee.id, id.parse(req.params.id))));
route('post', '/my-sections/:id/posts', async (req, res) => {
  const body = z.object({ kind: z.enum(['notice', 'material']), title: text(3, 160), body: z.string().trim().max(4000).optional(), linkUrl: z.url({ protocol: /^https?$/ }).max(500).optional().or(z.literal('')), isPinned: z.boolean().optional() }).parse(req.body);
  created(res, await teaching.savePost(req.employee.id, id.parse(req.params.id), body, actor(req)), 'Shared with the class');
});
route('delete', '/posts/:id', async (req, res) => ok(res, await teaching.removePost(req.employee.id, id.parse(req.params.id), actor(req)), 'Post removed'));

// TR7 rooms
const slot = { date: z.iso.date(), startTime: time, endTime: time };
route('get', '/rooms/free', async (req, res) => ok(res, await teaching.freeRooms(z.object({ ...slot, capacity: z.coerce.number().int().min(1).max(1000).default(1) }).parse(req.query))));
route('get', '/room-bookings', async (req, res) => ok(res, await teaching.myBookings(req.employee.id)));
route('post', '/room-bookings', async (req, res) => created(res, await teaching.bookRoom(req.employee, z.object({ ...slot, roomId: id, purpose: z.enum(['extra_class', 'makeup', 'meeting']), title: text(3, 190) }).parse(req.body), actor(req)), 'Room booked'));
route('delete', '/room-bookings/:id', async (req, res) => ok(res, await teaching.cancelBooking(req.employee.id, id.parse(req.params.id), actor(req)), 'Booking cancelled'));

// TR8 self-service
route('get', '/appraisal', async (req, res) => ok(res, await ownAppraisal(req.employee.id)));
route('put', '/appraisal', async (req, res) => ok(res, await saveSelfAssessment(req.employee.id, z.object({ achievements: text(20, 3000), plans: text(10, 3000), supportNeeded: z.string().trim().max(2000).optional() }).parse(req.body), actor(req)), 'Self-assessment saved'));
route('get', '/payslips', async (req, res) => ok(res, await teaching.payslips(req.employee.id)));
route('get', '/payslips/:id', async (req, res) => ok(res, await teaching.payslip(req.employee.id, id.parse(req.params.id))));
route('get', '/my-attendance', async (req, res) => ok(res, await teaching.myAttendance(req.employee.id, z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).parse(req.query).month)));
route('get', '/profile', async (req, res) => ok(res, await teaching.profile(req.employee)));

/** Student side of TR10. */
export const studentRouter = Router();
studentRouter.get('/course-posts', requireSession(), requirePortal('student'), handle(async (req, res) => ok(res, await teaching.studentPosts(req.auth.userId, z.object({ sectionId: id.optional() }).parse(req.query).sectionId))));
/** Student side of TR5: own leave requests with the teacher's decision. */
studentRouter.get('/attendance-leave', requireSession(), requirePortal('student'), handle(async (req, res) => ok(res, await attendance.ownLeave(req.auth.userId))));
