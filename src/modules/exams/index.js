import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { accessOf, auditContext, canSomewhere as holds, recordInScope, requirePermission, requirePortal } from '../identity/index.js';
import { photoFile } from '../students/index.js';
import { AppError } from '../../shared/errors/AppError.js';
import { requireSession } from '../identity/guards.js';
import * as exams from './exams.service.js';

/** Exams & results routes — docs/03 (v3.4), rules docs/13 §9.0 EX1–EX15. */

const id = z.coerce.number().int().positive();
const text = (min, max) => z.string().trim().min(min).max(max);
const search = z.object({ search: z.string().trim().max(100).optional() });
const actor = (req) => ({ userId: req.auth.userId, context: auditContext(req) });
const examType = z.enum(['midterm', 'final', 'supplementary']);
const can = (code) => requirePermission(code);
/** Any one of the codes: the term list is needed by every exams page, also by a HOD who only reviews results. */
const canAny = (...codes) => async (req, _res, next) => {
  try {
    const access = await accessOf(req);
    next(codes.some((code) => holds(access, code)) ? undefined : new AppError(403, 'FORBIDDEN', 'You do not have permission to do this.'));
  } catch (error) { next(error); }
};

export const adminRouter = Router();

// Lookups
adminRouter.get('/exams/lookups/terms', canAny('exams.schedule.view', 'exams.seating.view', 'exams.section-results.view'), handle(async (_req, res) => ok(res, await exams.listTerms())));
adminRouter.get('/exams/lookups/sections', can('exams.schedule.view'), handle(async (req, res) => ok(res, await exams.listExamSections(z.object({ termId: id }).parse(req.query).termId))));
adminRouter.get('/exams/lookups/rooms', can('exams.seating.view'), handle(async (_req, res) => ok(res, await exams.listExamRooms())));
adminRouter.get('/exams/lookups/users', can('exams.seating.view'), handle(async (req, res) => ok(res, await exams.listExamUsers(search.parse(req.query).search))));
adminRouter.get('/exams/lookups/batches', canAny('exams.schedule.view', 'exams.degree-audits.view'), handle(async (_req, res) => ok(res, await exams.listExamBatches())));
adminRouter.get('/exams/lookups/students', canAny('exams.transcripts.view', 'exams.degree-audits.view'), handle(async (req, res) => ok(res, await exams.listStudentsForExams(search.parse(req.query).search))));

// EX1 date sheet
adminRouter.get('/exams/sessions', can('exams.schedule.view'), handle(async (req, res) => {
  const query = z.object({ termId: id, examType: examType.optional() }).parse(req.query);
  ok(res, await exams.listExamSessions(query.termId, query.examType));
}));
adminRouter.post('/exams/sessions', can('exams.schedule.create'), handle(async (req, res) => {
  const body = z.object({ termId: id, examType, classSectionId: id, startsAt: z.iso.datetime({ offset: true }), durationMin: z.coerce.number().int().min(30).max(300) }).parse(req.body);
  created(res, await exams.createExamSession(body, actor(req)), 'Paper scheduled');
}));
adminRouter.post('/exams/sessions/generate', can('exams.schedule.create'), handle(async (req, res) => {
  const body = z.object({ termId: id, examType, dates: z.array(z.iso.date()).min(1).max(40), slots: z.array(z.string().regex(/^\d{2}:\d{2}$/)).min(1).max(4),
    durationMin: z.coerce.number().int().min(30).max(300), save: z.boolean().default(false) }).parse(req.body);
  ok(res, await exams.generateDateSheet(body, actor(req)), body.save ? 'Date sheet saved' : 'Preview ready');
}));
adminRouter.post('/exams/sessions/publish-all', can('exams.schedule.publish'), handle(async (req, res) => {
  const body = z.object({ termId: id, examType }).parse(req.body);
  ok(res, await exams.publishAll(body.termId, body.examType, actor(req)), 'Date sheet published');
}));
for (const status of ['published', 'cancelled']) {
  adminRouter.post(`/exams/sessions/:id/${status}`, can('exams.schedule.publish'), handle(async (req, res) => ok(res, await exams.transitionExamSession(id.parse(req.params.id), status, actor(req)), `Paper ${status}`)));
}

// EX2 / EX3 eligibility
adminRouter.get('/exams/eligibility', can('exams.schedule.view'), handle(async (req, res) => {
  const query = z.object({ termId: id, batchCode: z.string().trim().max(40).optional(), barredOnly: z.enum(['true', 'false']).optional() }).parse(req.query);
  ok(res, await exams.eligibility(query.termId, { batchCode: query.batchCode, barredOnly: query.barredOnly === 'true' }));
}));

adminRouter.get('/exams/slips', can('exams.schedule.view'), handle(async (req, res) => {
  const query = z.object({ termId: id, batchCode: z.string().trim().max(40).optional() }).parse(req.query);
  ok(res, await exams.batchSlips(query.termId, query.batchCode));
}));
adminRouter.get('/exams/students/:id/photo', can('exams.schedule.view'), handle(async (req, res) => {
  const file = await photoFile(id.parse(req.params.id));
  res.set({ 'Cache-Control': 'private, no-store', 'Content-Type': file.mime, 'X-Content-Type-Options': 'nosniff' }).sendFile(file.absolute);
}));

// EX4 seating and invigilation
adminRouter.get('/exams/sessions/:id/rooms', can('exams.seating.view'), handle(async (req, res) => ok(res, await exams.listExamAllocations(id.parse(req.params.id)))));
adminRouter.post('/exams/sessions/:id/rooms', can('exams.seating.create'), handle(async (req, res) => {
  const body = z.object({ roomId: id, seatsAllocated: z.coerce.number().int().positive().optional() }).parse(req.body);
  created(res, await exams.allocateExamRoom(id.parse(req.params.id), body, actor(req)), 'Room allocated');
}));
adminRouter.get('/exams/sessions/:id/seats', can('exams.seating.view'), handle(async (req, res) => ok(res, await exams.listSeats(id.parse(req.params.id)))));
adminRouter.post('/exams/sessions/:id/seats/generate', can('exams.seating.create'), handle(async (req, res) => {
  const body = z.object({ allocationIds: z.array(id).min(1).max(30) }).parse(req.body);
  ok(res, await exams.generateExamSeats(id.parse(req.params.id), body.allocationIds, actor(req)), 'Seating generated');
}));
adminRouter.post('/exams/seating/auto', can('exams.seating.create'), handle(async (req, res) => {
  const body = z.object({ termId: id, examType }).parse(req.body);
  ok(res, await exams.seatAllPapers(body.termId, body.examType, actor(req)), 'Seating generated');
}));
adminRouter.get('/exams/sessions/:id/invigilation', can('exams.seating.view'), handle(async (req, res) => ok(res, await exams.listInvigilators(id.parse(req.params.id)))));
adminRouter.post('/exams/invigilation', can('exams.seating.create'), handle(async (req, res) => {
  const body = z.object({ allocationId: id, userId: id, role: z.enum(['chief', 'invigilator']).default('invigilator') }).parse(req.body);
  created(res, await exams.assignInvigilator(body.allocationId, body.userId, body.role, actor(req)), 'Invigilator assigned');
}));

adminRouter.delete('/exams/allocations/:id', can('exams.seating.delete'), handle(async (req, res) => ok(res, await exams.removeExamRoom(id.parse(req.params.id), actor(req)), 'Room released')));
adminRouter.delete('/exams/invigilation/:id', can('exams.seating.delete'), handle(async (req, res) => ok(res, await exams.removeInvigilator(id.parse(req.params.id), actor(req)), 'Invigilator removed')));

// EX5 schemes and marks (exam office; teachers use /teacher routes)
const component = z.object({ name: text(2, 120), componentType: z.enum(['quiz', 'assignment', 'midterm', 'final', 'project', 'lab', 'presentation']),
  totalMarks: z.coerce.number().positive().max(1000), weightPercent: z.coerce.number().min(0).max(100), cloId: id.nullable().optional(), dueOn: z.iso.date().nullable().optional() });
adminRouter.get('/exams/sections/:sectionId/assessment-scheme', can('exams.section-results.view'), handle(async (req, res) => ok(res, await exams.getAssessmentScheme(id.parse(req.params.sectionId)))));
adminRouter.put('/exams/sections/:sectionId/assessment-scheme', can('exams.section-results.update'), handle(async (req, res) => {
  const body = z.object({ version: id.optional(), components: z.array(component).min(1).max(30) }).parse(req.body);
  ok(res, await exams.saveAssessmentScheme(id.parse(req.params.sectionId), body, actor(req)), 'Assessment scheme saved');
}));
adminRouter.post('/exams/sections/:sectionId/assessment-scheme/lock', can('exams.section-results.update'), handle(async (req, res) => ok(res, await exams.lockAssessmentScheme(id.parse(req.params.sectionId), actor(req)), 'Scheme locked')));
adminRouter.get('/exams/assessment-components/:id/marks', can('exams.section-results.view'), handle(async (req, res) => ok(res, await exams.getComponentMarks(id.parse(req.params.id)))));
const marks = z.object({ marks: z.array(z.object({ studentEnrollmentId: id, obtainedMarks: z.coerce.number().min(0).nullable().optional(), isAbsent: z.boolean().default(false), remarks: z.string().max(255).nullable().optional() })).min(1).max(500) });
adminRouter.put('/exams/assessment-components/:id/marks', can('exams.section-results.update'), handle(async (req, res) => ok(res, await exams.saveComponentMarks(id.parse(req.params.id), marks.parse(req.body).marks, actor(req)), 'Marks saved')));
adminRouter.post('/exams/assessment-components/:id/publish', can('exams.section-results.publish'), handle(async (req, res) => ok(res, await exams.publishComponent(id.parse(req.params.id), actor(req)), 'Marks published')));

// EX6 / EX7 results
// Results and grade changes are limited to the departments of a HOD or Dean (docs/13 RS5–RS8).
const canScoped = (...codes) => requirePermission(codes, { scoped: true });
adminRouter.get('/exams/section-results', canScoped('exams.section-results.view'), handle(async (req, res) => ok(res, await exams.listSectionResults(z.object({ termId: id }).parse(req.query).termId, req.scope))));
adminRouter.get('/exams/section-results/:sectionId', canScoped('exams.section-results.view'), recordInScope('Class section', 'sectionId'), handle(async (req, res) => {
  const sectionId = id.parse(req.params.sectionId);
  const [detail, rights] = await Promise.all([exams.sectionResultDetail(sectionId), exams.resultRights(await accessOf(req), sectionId, req.auth.userId)]);
  ok(res, { ...detail, mayApprove: Boolean(rights?.mayApprove), mayReturn: Boolean(rights?.mayReturn), approvalNote: rights?.reason ?? null });
}));
adminRouter.post('/exams/sections/:sectionId/results/submit', can('exams.section-results.update'), handle(async (req, res) => created(res, await exams.submitSectionResults(id.parse(req.params.sectionId), actor(req)), 'Result submitted')));
for (const [action, permission, message] of [['return', 'approve', 'Result returned'], ['approve', 'approve', 'Result approved'], ['controller-approve', 'controller-approve', 'Result approved'], ['publish', 'publish', 'Result published']]) {
  // RS8: the first approval belongs to the department; the Controller may also return a result.
  const codes = [`exams.section-results.${permission}`, ...(action === 'return' ? ['exams.section-results.controller-approve'] : [])];
  adminRouter.post(`/exams/section-results/:sectionId/${action}`, canScoped(...codes), recordInScope('Class section', 'sectionId'), handle(async (req, res) => {
    const body = z.object({ note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
    if (permission === 'approve') await exams.assertResultReview(await accessOf(req), id.parse(req.params.sectionId), action, req.auth.userId);
    ok(res, await exams.transitionSectionResult(id.parse(req.params.sectionId), action.replace('-', '_'), body.note, actor(req)), message);
  }));
}

// EX12 grade changes
adminRouter.get('/exams/results/lookup', can('exams.grade-changes.create'), handle(async (req, res) => ok(res, await exams.resultsLookup(search.parse(req.query).search))));
adminRouter.get('/exams/grade-changes', canScoped('exams.grade-changes.view'), handle(async (req, res) => {
  const query = z.object({ status: z.enum(['pending', 'hod_approved', 'approved', 'rejected']).optional() }).parse(req.query);
  const list = await exams.listGradeChanges(query.status, req.scope);
  const access = await accessOf(req);
  ok(res, await Promise.all(list.map(async (row) => ({ ...row, mayApprove: row.status === 'pending' && Boolean((await exams.gradeChangeRights(access, row.id, req.auth.userId))?.mayApprove) }))));
}));
adminRouter.post('/exams/grade-changes', can('exams.grade-changes.create'), handle(async (req, res) => {
  const body = z.object({ studentCourseResultId: id, newGrade: text(1, 5), reason: text(10, 1000) }).parse(req.body);
  created(res, await exams.createGradeChange(body, actor(req)), 'Grade change requested');
}));
adminRouter.post('/exams/grade-changes/:id/review', canScoped('exams.grade-changes.approve', 'exams.grade-changes.controller-approve'), recordInScope('Grade change request'), handle(async (req, res) => {
  const body = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(1000).optional(), version: id }).parse(req.body);
  await exams.assertGradeChangeReview(await accessOf(req), id.parse(req.params.id), body.decision, req.auth.userId);
  ok(res, await exams.reviewGradeChange(id.parse(req.params.id), body.decision, body.note, body.version, actor(req)), body.decision === 'approve' ? 'Grade change approved' : 'Grade change rejected');
}));
adminRouter.post('/exams/grade-changes/:id/controller-approve', can('exams.grade-changes.controller-approve'), handle(async (req, res) => {
  const body = z.object({ note: z.string().trim().max(1000).optional(), version: id }).parse(req.body);
  ok(res, await exams.reviewGradeChange(id.parse(req.params.id), 'controller_approve', body.note, body.version, actor(req)), 'Grade changed');
}));

// EX13 transcripts
adminRouter.get('/exams/transcripts', can('exams.transcripts.view'), handle(async (req, res) => ok(res, await exams.listTranscripts(search.parse(req.query).search))));
adminRouter.get('/exams/transcripts/preview', can('exams.transcripts.view'), handle(async (req, res) => ok(res, await exams.previewTranscript(z.object({ studentId: id }).parse(req.query).studentId))));
adminRouter.get('/exams/transcripts/:id', can('exams.transcripts.view'), handle(async (req, res) => ok(res, await exams.getTranscript(id.parse(req.params.id)))));
adminRouter.post('/exams/transcripts/issue', can('exams.transcripts.create'), handle(async (req, res) => {
  const body = z.object({ studentId: id, transcriptType: z.enum(['provisional', 'final']) }).parse(req.body);
  created(res, await exams.issueTranscript(body.studentId, body.transcriptType, actor(req)), 'Transcript issued');
}));

// EX14 degree audit
adminRouter.get('/exams/degree-audits', can('exams.degree-audits.view'), handle(async (_req, res) => ok(res, await exams.listDegreeAudits())));
adminRouter.post('/exams/degree-audits/run', can('exams.degree-audits.create'), handle(async (req, res) => {
  const body = z.object({ studentId: id.optional(), batchId: id.optional() }).refine((value) => value.studentId || value.batchId, { message: 'Choose a student or a batch.', path: ['studentId'] }).parse(req.body);
  created(res, body.batchId ? await exams.runBatchAudit(body.batchId, actor(req)) : await exams.runDegreeAudit(body.studentId, actor(req)), 'Degree audit complete');
}));

// EX15 convocation
const convocation = z.object({ title: text(3, 190), heldOn: z.iso.date(), venueRoomId: id });
adminRouter.get('/exams/convocations', can('exams.convocation.view'), handle(async (_req, res) => ok(res, await exams.listConvocations())));
adminRouter.post('/exams/convocations', can('exams.convocation.create'), handle(async (req, res) => {
  created(res, await exams.createConvocation(convocation.parse(req.body), actor(req)), 'Convocation planned');
}));
adminRouter.put('/exams/convocations/:id', can('exams.convocation.update'), handle(async (req, res) => ok(res, await exams.updateConvocation(id.parse(req.params.id), convocation.parse(req.body), actor(req)), 'Convocation saved')));
adminRouter.post('/exams/convocations/:id/:action', can('exams.convocation.update'), handle(async (req, res) => {
  const action = z.enum(['complete', 'cancel']).parse(req.params.action);
  ok(res, await exams.closeConvocation(id.parse(req.params.id), action, actor(req)), action === 'complete' ? 'Convocation completed' : 'Convocation cancelled');
}));
adminRouter.get('/exams/eligible-graduates', can('exams.convocation.view'), handle(async (_req, res) => ok(res, await exams.eligibleGraduates())));
adminRouter.get('/exams/degree-conferrals', can('exams.convocation.view'), handle(async (req, res) => ok(res, await exams.listConferrals(z.object({ convocationId: id.optional() }).parse(req.query).convocationId))));
adminRouter.post('/exams/degree-conferrals', can('exams.convocation.update'), handle(async (req, res) => {
  const body = z.object({ convocationId: id, studentId: id, degreeNo: z.string().trim().min(3).max(40).optional() }).parse(req.body);
  created(res, await exams.conferDegree(body.convocationId, body.studentId, body.degreeNo, actor(req)), 'Degree conferred');
}));

export const studentRouter = Router();
studentRouter.use(requireSession(), requirePortal('student'));
studentRouter.get('/exams/slip', handle(async (req, res) => ok(res, await exams.studentSlip(req.auth.userId, z.object({ termId: id.optional() }).parse(req.query).termId))));
studentRouter.get('/assessments/:sectionId', handle(async (req, res) => ok(res, await exams.studentAssessments(req.auth.userId, id.parse(req.params.sectionId)))));
studentRouter.get('/results', handle(async (req, res) => ok(res, await exams.studentResults(req.auth.userId))));
studentRouter.get('/results/trend', handle(async (req, res) => ok(res, await exams.studentGpaTrend(req.auth.userId))));
studentRouter.get('/results/:termId', handle(async (req, res) => ok(res, await exams.studentResults(req.auth.userId, id.parse(req.params.termId)))));
studentRouter.get('/transcript', handle(async (req, res) => ok(res, await exams.studentTranscript(req.auth.userId))));
