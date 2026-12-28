import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { parseListQuery } from '../../shared/http/listQuery.js';
import { honeypot, publicFormLimiter } from '../../shared/http/rateLimits.js';
import { insertRow, selectOne } from '../../shared/db/query.js';
import { AppError } from '../../shared/errors/AppError.js';
import { getEligibilityOverview, getProgramAdmission, listOpenCycles } from './admissions.service.js';
import * as admin from './admin.service.js';
import * as applications from './applications.service.js';
import * as operations from './operations.service.js';
import * as decisions from './decisions.service.js';
import * as grievances from './grievances.service.js';
import * as fees from './fees.service.js';
import { auditContext, requirePermission } from '../identity/index.js';

export { getProgramAdmission, listOpenCycles };

const leadSchema = z.object({
  name: z.string().trim().min(2, 'Enter your full name').max(150),
  email: z.email('Enter a valid email address').max(190),
  phone: z.string().trim().regex(/^[+0-9][0-9 -]{9,18}$/, 'Enter a valid phone number'),
  city: z.string().trim().max(80).optional().or(z.literal('')),
  programCode: z.string().trim().max(20).optional().or(z.literal('')),
  message: z.string().trim().max(1000).optional().or(z.literal('')),
  consent: z.literal(true, { error: 'Please agree to be contacted' }),

});

/** One application form for both channels — docs/12 P-04 and docs/13 A-305. */
const applicationBody = z.object({
  cycleId: z.coerce.number().int().positive(),
  personal: z.object({
    fullName: z.string().trim().min(3).max(150), cnic: z.string().trim().regex(/^\d{5}-\d{7}-\d$/, 'Use the format 00000-0000000-0'),
    dateOfBirth: z.iso.date(), gender: z.enum(['male','female','other']), email: z.email().max(190), phone: z.string().trim().min(10).max(40),
    address: z.string().trim().min(5).max(300), city: z.string().trim().min(2).max(80),
  }),
  guardian: z.object({ name: z.string().trim().min(3).max(150), relation: z.string().trim().min(2).max(40), phone: z.string().trim().min(10).max(40), occupation: z.string().trim().max(80).optional().default('') }),
  isInternational: z.boolean().optional().default(false),
  preferences: z.array(z.object({ cycleProgramId: z.coerce.number().int().positive(), quotaTypeId: z.coerce.number().int().positive() })).min(1).max(3),
  qualifications: z.array(z.object({
    level: z.string().trim().min(2).max(30), boardUniversity: z.string().trim().min(2).max(150), institution: z.string().trim().min(2).max(190),
    passingYear: z.coerce.number().int().min(1980).max(2100), rollNo: z.string().trim().max(50).optional().default(''),
    totalMarks: z.coerce.number().positive(), obtainedMarks: z.coerce.number().nonnegative(),
  }).refine((row) => row.obtainedMarks <= row.totalMarks, { message: 'Obtained marks cannot exceed total marks', path: ['obtainedMarks'] })).min(1).max(4),
  feeStatus: z.enum(['paid','unpaid']).default('unpaid'), feeReference: z.string().trim().max(80).optional().default(''),
  note: z.string().trim().max(500).optional().default(''),
  documentsSeen: z.array(z.coerce.number().int().positive()).max(30).optional().default([]),
});
const onlineApplicationBody = applicationBody.omit({ feeStatus: true, feeReference: true, note: true, documentsSeen: true }).extend({
  password: z.string().min(10, 'Use at least 10 characters').max(200)
    .regex(/[A-Z]/, 'Add an upper-case letter').regex(/[a-z]/, 'Add a lower-case letter').regex(/[0-9]/, 'Add a digit'),
  consent: z.literal(true, { error: 'Please confirm the declaration' }),
});
const trackQuery = z.object({
  applicationNo: z.string().trim().min(5).max(30).transform((value) => value.toUpperCase()),
  cnic: z.string().trim().regex(/^\d{5}-\d{7}-\d$/, 'Use the format 00000-0000000-0'),
});

const complaint = { category: z.enum(grievances.GRIEVANCE_CATEGORIES), description: z.string().trim().min(20, 'Write at least 20 characters').max(2000) };

export const publicRouter = Router();

publicRouter.get('/admissions/open-cycles', handle(async (_request, response) => ok(response, await listOpenCycles())));
publicRouter.get('/admissions/eligibility', handle(async (_request, response) => ok(response, await getEligibilityOverview())));

publicRouter.get('/admissions/apply-options', handle(async (_request, response) => ok(response, await applications.applyOptions())));
publicRouter.post('/admissions/applications', publicFormLimiter, honeypot, handle(async (request, response) => {
  const { password, consent: _consent, ...input } = onlineApplicationBody.parse(request.body);
  const { id, challan } = await applications.createApplication(input, { channel: 'online', password, actor: { userId: null, context: auditContext(request) } });
  const { applicationNo } = await selectOne('SELECT application_no FROM admission_applications WHERE id=:id', { id });
  created(response, { applicationNo, challan: challan && { challanNo: challan.challanNo, amount: challan.amount, dueOn: challan.dueOn, status: challan.status } }, 'Your application has been submitted.');
}));
// POST, so that the CNIC never appears in an address or a server log (AD14).
publicRouter.post('/admissions/applications/track', publicFormLimiter, handle(async (request, response) => ok(response, await applications.trackApplication(trackQuery.parse(request.body)))));
publicRouter.post('/admissions/applications/complaints', publicFormLimiter, honeypot, handle(async (request, response) => created(response, await grievances.raisePublicGrievance(trackQuery.extend(complaint).parse(request.body), auditContext(request)), 'Your complaint has been sent.')));
publicRouter.post('/admissions/leads', publicFormLimiter, honeypot, handle(async (request, response) => {
  const lead = leadSchema.parse(request.body);
  const program = lead.programCode ? await selectOne('SELECT id FROM programs WHERE code = :code', { code: lead.programCode }) : null;
  const leadId = await insertRow('admission_leads', {
    name: lead.name, email: lead.email, phone: lead.phone, city: lead.city || null,
    programInterestId: program?.id ?? null, message: lead.message || null, source: 'website', status: 'new',
  });
  await insertRow('admission_lead_events',{leadId,actorUserId:null,action:'website_inquiry',note:lead.message||null});
  created(response, null, 'Thank you — our admissions team will contact you within two working days.');
}));

export const adminRouter = Router();
const idParam = z.coerce.number().int().positive();
const version = z.coerce.number().int().positive();
const actorOf = (request) => ({ userId: request.auth.userId, context: auditContext(request) });
const cycleStatus = z.enum(['draft','open','closed','archived']);
const cycleBody = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/).transform((value) => value.toUpperCase()),
  name: z.string().trim().min(3).max(150),
  intakeTermId: idParam,
  opensAt: z.iso.datetime(),
  closesAt: z.iso.datetime(),
  applicationFee: z.coerce.number().min(0).max(10000000),
  admissionFee: z.coerce.number().min(0).max(10000000).optional().default(0),
});
const cycleProgramsBody = z.object({ programs: z.array(z.object({
  programId: idParam, totalSeats: z.coerce.number().int().min(1).max(50000),
  requiresTest: z.boolean(), requiresInterview: z.boolean(),
  eligibilityRuleSetId: idParam.nullable().optional(), meritFormulaId: idParam.nullable().optional(),
  quotas: z.array(z.object({ quotaTypeId: idParam, seats: z.coerce.number().int().min(0).max(50000) })).default([]),
})).max(100) });

adminRouter.get('/admissions/lookups', requirePermission('admissions.cycles.view'), handle(async (_request, response) => ok(response, await admin.admissionsLookups())));
adminRouter.get('/admissions/dashboard', requirePermission('admissions.cycles.view'), handle(async (request, response) => {
  const query = z.object({ cycleId: idParam.optional(), period: z.enum(['days', 'weeks', 'months']).optional() }).parse(request.query);
  ok(response, await admin.admissionsDashboard(query.cycleId, query.period ?? 'days'));
}));
adminRouter.get('/admissions/cycles', requirePermission('admissions.cycles.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: { code: 'c.code', name: 'c.name', opens: 'c.opens_at', closes: 'c.closes_at', status: 'c.status' }, defaultSort: 'opens', filters: { status: cycleStatus } });
  paginated(response, await admin.listCycles(query), query);
}));
adminRouter.get('/admissions/cycles/:id', requirePermission('admissions.cycles.view'), handle(async (request, response) => ok(response, await admin.getCycle(idParam.parse(request.params.id)))));
adminRouter.post('/admissions/cycles', requirePermission('admissions.cycles.create'), handle(async (request, response) => created(response, await admin.createCycle(cycleBody.parse(request.body), actorOf(request)), 'Admission cycle created')));
adminRouter.put('/admissions/cycles/:id/programs', requirePermission('admissions.cycles.update'), handle(async (request, response) => {
  const body = cycleProgramsBody.parse(request.body);
  ok(response, await admin.replaceCyclePrograms(idParam.parse(request.params.id), body.programs, actorOf(request)), 'Programme seats saved');
}));
for (const action of ['open','close','archive']) adminRouter.post(`/admissions/cycles/:id/${action}`, requirePermission('admissions.cycles.update'), handle(async (request, response) => {
  ok(response, await admin.transitionCycle(idParam.parse(request.params.id), action, actorOf(request)), `Admission cycle ${action === 'open' ? 'opened' : `${action}d`}`);
}));

const setupResource = z.enum(['quota-types','eligibility-rule-sets','merit-formulas','document-types']);
const setupRule = z.object({ qualificationLevel: z.enum(['matric','intermediate','bachelor','master']), minPercent: z.coerce.number().min(0).max(100), requiredSubjects: z.array(z.string().trim().max(80)).default([]), minTestScore: z.coerce.number().min(0).max(100).nullable().optional(), note: z.string().trim().max(300).optional().nullable() });
const setupBody = z.discriminatedUnion('resource', [
  z.object({ resource: z.literal('quota-types'), id: idParam.optional(), version: version.optional(), code: z.string().trim().min(2).max(30).transform((value) => value.toUpperCase()), name: z.string().trim().min(2).max(120), status: z.enum(['active','inactive']).optional() }),
  z.object({ resource: z.literal('eligibility-rule-sets'), id: idParam.optional(), name: z.string().trim().min(2).max(150), summary: z.string().trim().max(400).optional().nullable(), rules: z.array(setupRule).min(1).max(20) }),
  z.object({ resource: z.literal('merit-formulas'), id: idParam.optional(), version: version.optional(), name: z.string().trim().min(2).max(150), weights: z.record(z.string(), z.coerce.number().min(0).max(100)), tieBreakers: z.array(z.string().trim().min(1).max(30)).max(10), status: z.enum(['active','inactive']).optional() }).refine((item) => Math.round(Object.values(item.weights).reduce((a,b) => a+b,0) * 100) / 100 === 100, { path: ['weights'], message: 'Merit formula weights must total 100.' }),
  z.object({ resource: z.literal('document-types'), id: idParam.optional(), version: version.optional(), code: z.string().trim().min(2).max(30).transform((value) => value.toUpperCase()), name: z.string().trim().min(2).max(120), isMandatory: z.boolean(), acceptedMime: z.array(z.string().trim().min(3).max(100)).min(1).max(10), status: z.enum(['active','inactive']).optional() }),
]);
for (const resource of ['quota-types','eligibility-rule-sets','merit-formulas','document-types']) adminRouter.get(`/admissions/${resource}`, requirePermission('admissions.setup.view'), handle(async (_request, response) => {
  ok(response, await admin.listSetup(resource));
}));
adminRouter.post('/admissions/setup', requirePermission('admissions.setup.create'), handle(async (request, response) => {
  const body = setupBody.parse(request.body);
  created(response, await admin.saveSetup(body.resource, body, actorOf(request)), 'Admissions setup saved');
}));
adminRouter.patch('/admissions/setup', requirePermission('admissions.setup.update'), handle(async (request, response) => {
  const body = setupBody.parse(request.body);
  if (!body.id) throw new AppError(422,'VALIDATION_FAILED','An id is required to update setup data.');
  ok(response, await admin.saveSetup(body.resource, body, actorOf(request)), 'Admissions setup updated');
}));
adminRouter.delete('/admissions/setup/:resource/:id', requirePermission('admissions.setup.delete'), handle(async (request, response) => {
  const resource = setupResource.parse(request.params.resource);
  await admin.deleteSetup(resource, idParam.parse(request.params.id), actorOf(request));
  ok(response, null, 'Admissions setup deleted');
}));

adminRouter.get('/admissions/leads', requirePermission('admissions.leads.view'), handle(async (request, response) => {
  const query = parseListQuery(request.query, { sorts: { name: 'l.name', status: 'l.status', created: 'l.created_at', updated: 'l.updated_at' }, defaultSort: '-created', filters: { status: z.enum(['new','contacted','interested','applied','lost']), program: z.string().trim().max(20) } });
  paginated(response, await admin.listLeads(query), query);
}));
adminRouter.post('/admissions/leads', requirePermission('admissions.leads.create'), handle(async (request, response) => {
  const body = z.object({ name: z.string().trim().min(2).max(150), email: z.email().max(190), phone: z.string().trim().min(7).max(40), city: z.string().trim().max(80).optional().nullable(), programInterestId: idParam.optional().nullable(), source: z.enum(['website','walk_in','fair','referral']), assignedTo: idParam.optional().nullable(), notes: z.string().trim().max(2000).optional().nullable(), message: z.string().trim().max(1000).optional().nullable() }).parse(request.body);
  created(response, await admin.createLead(body, actorOf(request)), 'Lead created');
}));
adminRouter.patch('/admissions/leads/:id', requirePermission('admissions.leads.update'), handle(async (request, response) => {
  const body = z.object({ status: z.enum(['new','contacted','interested','applied','lost']).optional(), assignedTo: idParam.nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(), version }).parse(request.body);
  ok(response, await admin.updateLead(idParam.parse(request.params.id), body, actorOf(request)), 'Lead updated');
}));

const applicationStatus = z.enum(['draft','submitted','under_scrutiny','correction_requested','eligible','ineligible','offered','offer_accepted','offer_declined','offer_expired','enrolled','withdrawn']);
const applicationListQuery = (request) => parseListQuery(request.query, { sorts: { application: 'a.application_no', applicant: 'applicant_name', submitted: 'a.submitted_at', status: 'a.status', program: 'first_program.name' }, defaultSort: '-submitted', filters: {
  cycleId: idParam, status: applicationStatus, program: z.string().trim().max(20), quotaId: idParam,
  feeStatus: z.enum(['unpaid','pending','paid','waived']), international: z.enum(['true','false']).transform((value) => value === 'true'),
  from: z.iso.date(), to: z.iso.date(), channel: z.enum(['online','walk_in']),
} });
adminRouter.get('/admissions/applications', requirePermission('admissions.applications.view'), handle(async (request, response) => {
  const query=applicationListQuery(request);
  paginated(response,await applications.listApplications(query),query);
}));
adminRouter.get('/admissions/scrutiny', requirePermission('admissions.scrutiny.view'), handle(async (request, response) => {
  const query=applicationListQuery(request);
  query.filters.status='under_scrutiny';
  paginated(response,await applications.listApplications(query),query);
}));
adminRouter.post('/admissions/applications/walk-in', requirePermission('admissions.applications.create'), handle(async (request, response) => {
  created(response, await applications.createWalkInApplication(applicationBody.parse(request.body), actorOf(request)), 'Walk-in application recorded');
}));
adminRouter.get('/admissions/applications/:id', requirePermission('admissions.applications.view'), handle(async (request, response) => ok(response,await applications.getApplication(idParam.parse(request.params.id)))));
for(const [action,permission] of [['start-scrutiny','admissions.scrutiny.update'],['request-correction','admissions.applications.update'],['mark-eligible','admissions.applications.approve'],['mark-ineligible','admissions.applications.approve'],['resubmit','admissions.applications.update'],['withdraw','admissions.applications.update']]) adminRouter.post(`/admissions/applications/:id/${action}`,requirePermission(permission),handle(async(request,response)=>{
  const body=z.object({note:z.string().trim().max(1000).optional().default(''),isPublic:z.boolean().optional().default(['request-correction','resubmit','withdraw','mark-eligible','mark-ineligible'].includes(action))}).parse(request.body);
  ok(response,await applications.changeApplicationStatus(idParam.parse(request.params.id),action.replaceAll('-','_'),body,actorOf(request)),`Application ${action.replaceAll('-',' ')}`);
}));
adminRouter.post('/admissions/challans/:id/pay',requirePermission('admissions.applications.update'),handle(async(request,response)=>{
  const body=z.object({paidOn:z.iso.date(),paidVia:z.string().trim().min(2).max(80),reference:z.string().trim().min(2).max(80)}).parse(request.body);
  ok(response,await fees.payChallan(idParam.parse(request.params.id),body,actorOf(request)),'Payment recorded');
}));
adminRouter.post('/admissions/applications/:id/documents/:docId/verify',requirePermission('admissions.scrutiny.update'),handle(async(request,response)=>{
  const body=z.object({status:z.enum(['verified','rejected']),remarks:z.string().trim().max(500).optional().nullable(),isPublicRemark:z.boolean().default(false),version}).parse(request.body);
  ok(response,await applications.verifyApplicationDocument(idParam.parse(request.params.id),idParam.parse(request.params.docId),body,actorOf(request)),'Document review saved');
}));

const testSessionBody=z.object({cycleId:idParam,testName:z.string().trim().min(2).max(150),startsAt:z.iso.datetime(),durationMin:z.coerce.number().int().min(15).max(480),rooms:z.array(z.object({roomId:idParam,seatCapacity:z.coerce.number().int().min(1).max(1000)})).min(1).max(20)});
adminRouter.get('/admissions/test-sessions',requirePermission('admissions.tests.view'),handle(async(request,response)=>{
  const query=z.object({cycleId:idParam.optional()}).parse(request.query);ok(response,await operations.listTestSessions(query));
}));
adminRouter.post('/admissions/test-sessions',requirePermission('admissions.tests.create'),handle(async(request,response)=>created(response,await operations.createTestSession(testSessionBody.parse(request.body),actorOf(request)),'Test session created')));
adminRouter.get('/admissions/test-sessions/:id',requirePermission('admissions.tests.view'),handle(async(request,response)=>ok(response,await operations.getTestSession(idParam.parse(request.params.id)))));
adminRouter.post('/admissions/test-sessions/:id/allocate',requirePermission('admissions.tests.update'),handle(async(request,response)=>ok(response,await operations.allocateTestCandidates(idParam.parse(request.params.id),actorOf(request)),'Candidates allocated')));
adminRouter.post('/admissions/test-sessions/:id/publish-roll-slips',requirePermission('admissions.tests.publish'),handle(async(request,response)=>ok(response,await operations.publishTestSession(idParam.parse(request.params.id),'roll_slips',actorOf(request)),'Roll slips published')));
adminRouter.put('/admissions/test-sessions/:id/marks',requirePermission('admissions.tests.update'),handle(async(request,response)=>{
  const body=z.object({rows:z.array(z.object({id:idParam,attendance:z.enum(['unmarked','present','absent','excused']),marks:z.coerce.number().min(0).max(100).nullable()})).max(1000)}).parse(request.body);
  ok(response,await operations.saveTestMarks(idParam.parse(request.params.id),body.rows,actorOf(request)),'Marks saved');
}));
adminRouter.post('/admissions/test-sessions/:id/verify-marks',requirePermission('admissions.tests.update'),handle(async(request,response)=>ok(response,await operations.saveTestMarks(idParam.parse(request.params.id),[],actorOf(request),true),'Marks verified')));
adminRouter.post('/admissions/test-sessions/:id/publish-results',requirePermission('admissions.tests.publish'),handle(async(request,response)=>ok(response,await operations.publishTestSession(idParam.parse(request.params.id),'results',actorOf(request)),'Test results published')));

const interviewBody=z.object({cycleId:idParam,cycleProgramId:idParam,applicationIds:z.array(idParam).min(1).max(100),scheduledAt:z.iso.datetime(),durationMin:z.coerce.number().int().min(10).max(240),roomId:idParam.nullable().optional(),onlineLink:z.string().url().max(500).nullable().optional(),panel:z.array(idParam).min(1).max(10)}).refine((body)=>Boolean(body.roomId)||Boolean(body.onlineLink),{path:['roomId'],message:'Choose a room or provide an online link.'});
adminRouter.get('/admissions/interviews',requirePermission('admissions.interviews.view'),handle(async(request,response)=>{
  const query=z.object({cycleId:idParam.optional()}).parse(request.query);ok(response,await operations.listInterviews(query));
}));
adminRouter.post('/admissions/interviews',requirePermission('admissions.interviews.create'),handle(async(request,response)=>created(response,await operations.createInterviews(interviewBody.parse(request.body),actorOf(request)),'Interviews scheduled')));
adminRouter.put('/admissions/interviews/:id/scores',requirePermission('admissions.interviews.update'),handle(async(request,response)=>{
  const body=z.object({criteria:z.array(z.object({criterion:z.string().trim().min(2).max(100),score:z.coerce.number().min(0).max(100),remarks:z.string().trim().max(500).nullable().optional()})).min(1).max(20)}).parse(request.body);
  ok(response,await operations.saveInterviewScores(idParam.parse(request.params.id),body.criteria,actorOf(request)),'Interview scores saved');
}));

adminRouter.get('/admissions/merit-runs',requirePermission('admissions.merit-runs.view'),handle(async(request,response)=>{
  const query=z.object({cycleId:idParam.optional()}).parse(request.query);ok(response,await decisions.listMeritRuns(query));
}));
adminRouter.get('/admissions/merit-runs/:id',requirePermission('admissions.merit-runs.view'),handle(async(request,response)=>ok(response,await decisions.getMeritRun(idParam.parse(request.params.id)))));
adminRouter.post('/admissions/merit-runs/run',requirePermission('admissions.merit-runs.create'),handle(async(request,response)=>{
  const body=z.object({cycleProgramId:idParam,quotaTypeId:idParam}).parse(request.body);created(response,await decisions.runMerit(body,actorOf(request)),'Merit run saved as draft');
}));
adminRouter.post('/admissions/merit-runs/:id/publish',requirePermission('admissions.merit-runs.publish'),handle(async(request,response)=>ok(response,await decisions.publishMeritRun(idParam.parse(request.params.id),actorOf(request)),'Merit list published')));

adminRouter.get('/admissions/offers',requirePermission('admissions.offers.view'),handle(async(request,response)=>{
  const query=z.object({status:z.enum(['issued','accepted','declined','expired','fee_paid','enrolled','revoked']).optional(),cycleId:idParam.optional()}).parse(request.query);ok(response,await decisions.listOffers(query));
}));
adminRouter.post('/admissions/offers/issue',requirePermission('admissions.offers.issue'),handle(async(request,response)=>{
  const body=z.object({meritRunId:idParam,expiresAt:z.iso.datetime()}).parse(request.body);created(response,await decisions.issueOffers(body,actorOf(request)),'Offers issued');
}));
adminRouter.get('/admissions/cycle-programs/:id/seat-ledger',requirePermission('admissions.offers.view'),handle(async(request,response)=>ok(response,await decisions.seatLedger(idParam.parse(request.params.id)))));
// 'accept'/'decline' record a response taken at the admissions counter (walk-in applicants, docs/03 §5.3);
// online applicants do the same from the applicant portal.
const OFFER_MESSAGES={'confirm-enrollment':'Enrollment confirmed',accept:'Acceptance recorded',decline:'Decline recorded',revoke:'Offer revoked',extend:'Offer extended'};
for(const action of ['revoke','extend','confirm-enrollment','accept','decline'])adminRouter.post(`/admissions/offers/:id/${action}`,requirePermission('admissions.offers.update'),handle(async(request,response)=>{
  const body=action==='extend'?z.object({expiresAt:z.iso.datetime(),reason:z.string().trim().max(500).optional()}):z.object({reason:z.string().trim().max(500).optional()});
  ok(response,await decisions.updateOffer(idParam.parse(request.params.id),action,body.parse(request.body),actorOf(request)),OFFER_MESSAGES[action]);
}));

adminRouter.get('/admissions/grievances',requirePermission('admissions.grievances.view'),handle(async(request,response)=>{
  const query=z.object({status:z.enum(['open','in_review','resolved']).optional()}).parse(request.query);ok(response,await grievances.listGrievances(query));
}));
adminRouter.post('/admissions/grievances',requirePermission('admissions.grievances.create'),handle(async(request,response)=>{
  created(response,await grievances.recordGrievance(z.object({applicationNo:trackQuery.shape.applicationNo,...complaint}).parse(request.body),actorOf(request)),'Grievance recorded');
}));
adminRouter.patch('/admissions/grievances/:id',requirePermission('admissions.grievances.update'),handle(async(request,response)=>{
  const body=z.object({response:z.string().trim().max(3000).nullable().optional(),internalNote:z.string().trim().max(3000).nullable().optional(),resolve:z.boolean().default(false),version}).parse(request.body);
  ok(response,await grievances.respondGrievance(idParam.parse(request.params.id),body,actorOf(request)),'Grievance response saved');
}));
