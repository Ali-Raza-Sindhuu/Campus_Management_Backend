import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok } from '../../shared/http/response.js';
import { notFound } from '../../shared/errors/AppError.js';
import { honeypot, publicFormLimiter, publicReadLimiter } from '../../shared/http/rateLimits.js';
import { memoryUpload } from '../../shared/files/storage.js';
import { applyToVacancy, getVacancy, listOpenVacancies } from './recruitment.service.js';
import { AppError } from '../../shared/errors/AppError.js';
import { accessOf, auditContext, can, covers, recordInScope, requirePermission, requirePortal, requireSession } from '../identity/index.js';
import * as employees from './employees.service.js';
import * as people from './people.service.js';
import * as time from './time.service.js';
import * as hiring from './hiring.service.js';
import * as offers from './offers.service.js';
import * as payroll from './payroll.service.js';
import * as payParts from './pay-parts.service.js';
import * as exams from '../exams/exams.service.js';
import { closeCycle } from './appraisal.service.js';
import { selectOne } from '../../shared/db/query.js';

const slug = z.string().trim().min(1).max(160).regex(/^[a-z0-9-]+$/);

const applicationSchema = z.object({
  fullName: z.string().trim().min(3, 'Enter your full name').max(150),
  email: z.email('Enter a valid email address').max(190),
  phone: z.string().trim().regex(/^[+0-9][0-9 -]{9,18}$/, 'Enter a valid phone number'),
  cnic: z.string().trim().regex(/^\d{5}-\d{7}-\d$/, 'Use the format 35202-1234567-1'),
  highestQualification: z.string().trim().min(2, 'Enter your highest qualification').max(150),
  experienceYears: z.coerce.number().min(0, 'Cannot be negative').max(60),
  coverLetter: z.string().trim().max(4000).optional().or(z.literal('')),

});

export const publicRouter = Router();
export const adminRouter = Router();
export const teacherRouter = Router();

const id=z.coerce.number().int().positive();
const actor=(request)=>({userId:request.auth.userId,context:auditContext(request)});

/* ---- HR v3 (docs/13 §11.0) ---- */
const date=z.iso.date();
const optionalId=id.optional().nullable();
const text=(max)=>z.string().trim().max(max);
const cnic=z.string().trim().regex(/^\d{5}-\d{7}-\d$/,'Use the format 35202-1234567-1');
const employmentType=z.enum(['permanent','contract','visiting','tenure_track','daily_wage']);
const qualification=z.object({degree:text(150).min(2),institution:text(180).min(2),year:z.coerce.number().int().min(1950).max(2100).optional().nullable(),result:text(40).optional().nullable(),hecAttested:z.boolean().optional()});
const experience=z.object({employer:text(180).min(2),title:text(120).min(2),startsOn:date.optional().nullable(),endsOn:date.optional().nullable()});
const employeeBody=z.object({fullName:text(150).min(3),fatherName:text(150).min(3),cnic,dob:date,gender:z.enum(['male','female','other']),maritalStatus:z.enum(['single','married','widowed','divorced']).optional().nullable(),
  phone:z.string().trim().regex(/^[+0-9][0-9 -]{9,18}$/,'Enter a valid phone number'),personalEmail:z.email().max(190),address:text(300).optional().nullable(),
  departmentId:id,designationId:id,employmentType,joiningDate:date,reportingToEmployeeId:optionalId,officeRoomId:optionalId,
  bankName:text(100).optional().nullable(),bankIban:z.string().trim().regex(/^PK\d{2}[A-Z]{4}\d{16}$/,'IBAN looks like PK36SCBL0000001123456702').optional().nullable().or(z.literal('').transform(()=>null)),
  payScaleId:optionalId,payStage:z.coerce.number().int().min(0).max(40).optional().nullable(),
  qualifications:z.array(qualification).max(10).optional(),experiences:z.array(experience).max(15).optional()});
const employeeQuery=z.object({q:z.string().trim().max(80).optional(),departmentId:id.optional(),designationId:id.optional(),status:z.enum(['onboarding','active','on_leave','suspended','resigned','terminated','retired']).optional(),employmentType:employmentType.optional(),isFaculty:z.enum(['0','1']).optional()});

adminRouter.get('/hr/dashboard',requirePermission('hr.employees.view'),handle(async(_req,res)=>ok(res,await people.hrDashboard())));
adminRouter.get('/hr/lookups',requirePermission(['hr.employees.view','hr.setup.view','hr.salary-structures.view']),handle(async(_req,res)=>ok(res,await people.hrLookups())));
adminRouter.get('/hr/employees',requirePermission('hr.employees.view'),handle(async(req,res)=>ok(res,await people.listEmployees(employeeQuery.parse(req.query)))));
adminRouter.post('/hr/employees',requirePermission('hr.employees.create'),handle(async(req,res)=>created(res,await people.createEmployee(employeeBody.parse(req.body),actor(req)),'Employee created')));
adminRouter.get('/hr/employees/:id',requirePermission('hr.employees.view'),handle(async(req,res)=>ok(res,await people.getEmployee(id.parse(req.params.id)))));
adminRouter.put('/hr/employees/:id',requirePermission('hr.employees.update'),handle(async(req,res)=>ok(res,await people.updateEmployee(id.parse(req.params.id),employeeBody.omit({cnic:true,joiningDate:true,qualifications:true,experiences:true}).extend({cnic:cnic.optional(),version:id}).parse(req.body),actor(req)),'Employee updated')));
adminRouter.post('/hr/employees/:id/activate',requirePermission('hr.employees.update'),handle(async(req,res)=>created(res,await people.activateEmployee(id.parse(req.params.id),actor(req)),'Portal account activated')));
adminRouter.patch('/hr/employees/:id/status',requirePermission('hr.employees.update'),handle(async(req,res)=>{const b=z.object({status:z.enum(['active','suspended'])}).parse(req.body);ok(res,await employees.changeEmployeeStatus(id.parse(req.params.id),b.status,actor(req)));}));
adminRouter.post('/hr/employees/:id/appoint',requirePermission('hr.employees.update'),handle(async(req,res)=>{const b=z.discriminatedUnion('kind',[z.object({kind:z.literal('hod'),departmentId:id}),z.object({kind:z.literal('dean'),facultyId:id,title:text(150).optional()})]).parse(req.body);ok(res,await people.appointHead(id.parse(req.params.id),b,actor(req)),'Appointment recorded');}));
adminRouter.post('/hr/employees/:id/pay-package',requirePermission('hr.salary-structures.create'),handle(async(req,res)=>{const b=z.object({payScaleId:id,payStage:z.coerce.number().int().min(0).max(40),startsOn:date}).parse(req.body);ok(res,await payroll.applyPayPackage(id.parse(req.params.id),b,actor(req)),'Pay package applied');}));
const designationBody=z.object({code:z.string().trim().min(2).max(30).regex(/^[A-Z0-9_]+$/,'Use capitals, digits and _'),title:text(150).min(2),category:z.enum(['teaching','non_teaching']),bpsGrade:z.string().trim().regex(/^BPS-\d{1,2}$/,'Use the form BPS-18').optional().nullable(),minQualification:text(180).optional().nullable(),maxCreditHours:z.coerce.number().min(1).max(30).optional().nullable(),status:z.enum(['active','inactive']).optional()});
adminRouter.post('/hr/designations',requirePermission('hr.setup.create'),handle(async(req,res)=>created(res,await people.saveDesignation(designationBody.parse(req.body),actor(req)),'Designation added')));
adminRouter.put('/hr/designations/:id',requirePermission('hr.setup.update'),handle(async(req,res)=>ok(res,await people.saveDesignation(designationBody.parse(req.body),actor(req),id.parse(req.params.id)),'Designation updated')));

adminRouter.get('/hr/leave-requests',requirePermission('hr.leave-requests.view',{scoped:true}),handle(async(req,res)=>{const q=z.object({status:z.enum(['submitted','approved','rejected','cancelled']).optional(),employeeId:id.optional(),departmentId:id.optional()}).parse(req.query);ok(res,await time.listLeaveRequests(q,req.scope));}));
adminRouter.post('/hr/leave-requests',requirePermission('hr.leave-requests.create'),handle(async(req,res)=>{const b=z.object({employeeId:id,leaveTypeId:id,fromDate:date,toDate:date,reason:text(1000).min(3)}).parse(req.body);created(res,await time.requestLeave(b.employeeId,b,actor(req)),'Leave request recorded');}));
adminRouter.get('/hr/leave-requests/:id/review',requirePermission('hr.leave-requests.view',{scoped:true}),recordInScope('Leave request'),handle(async(req,res)=>{
  const context=await time.leaveReviewContext(id.parse(req.params.id)); const access=await accessOf(req); const code='hr.leave-requests.approve';
  const allowed=can(access,code)||(Boolean(access.scopes[code])&&covers(access.scopes[code],context.request.departmentId));
  ok(res,{...context,mayDecide:allowed&&Number(context.employeeUserId)!==Number(req.auth.userId)});
}));
adminRouter.post('/hr/leave-requests/:id/approve',requirePermission('hr.leave-requests.approve',{scoped:true}),recordInScope('Leave request'),handle(async(req,res)=>{const b=z.object({note:text(1000).optional()}).parse(req.body??{});ok(res,await time.reviewLeave(id.parse(req.params.id),'approved',b.note,actor(req)),'Leave approved');}));
adminRouter.post('/hr/leave-requests/:id/reject',requirePermission('hr.leave-requests.approve',{scoped:true}),recordInScope('Leave request'),handle(async(req,res)=>{const b=z.object({note:text(1000)}).parse(req.body??{});ok(res,await time.reviewLeave(id.parse(req.params.id),'rejected',b.note,actor(req)),'Leave rejected');}));
adminRouter.post('/hr/leave-requests/:id/cancel',requirePermission('hr.leave-requests.update'),handle(async(req,res)=>ok(res,await time.cancelLeave(id.parse(req.params.id),actor(req)),'Leave cancelled')));
adminRouter.get('/hr/leave-balances',requirePermission('hr.leave-requests.view',{scoped:true}),handle(async(req,res)=>{const q=z.object({year:z.coerce.number().int().min(2000).max(2100).default(new Date().getFullYear())}).parse(req.query);ok(res,await time.balanceGrid(q.year,req.scope));}));
adminRouter.get('/hr/attendance',requirePermission('hr.attendance.view'),handle(async(req,res)=>{const q=z.object({month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),departmentId:id.optional()}).parse(req.query);ok(res,await time.attendanceRegister(q));}));
adminRouter.post('/hr/attendance',requirePermission('hr.attendance.create'),handle(async(req,res)=>{const time24=z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional().nullable();const b=z.object({employeeId:id,date,status:z.enum(['present','absent','late','on_leave']),checkIn:time24,checkOut:time24,note:text(500).optional().nullable()}).parse(req.body);ok(res,await time.recordAttendance(b,actor(req)),'Attendance saved');}));
adminRouter.post('/hr/attendance/mark-present',requirePermission('hr.attendance.create'),handle(async(req,res)=>{const b=z.object({date,departmentId:id.optional().nullable()}).parse(req.body);ok(res,await time.markDayPresent(b.date,b.departmentId,actor(req)),'Day marked');}));

adminRouter.get('/hr/vacancies',requirePermission('hr.recruitment.view'),handle(async(_req,res)=>ok(res,await hiring.listVacancies())));
const vacancyBody=z.object({title:text(190).min(4),departmentId:id,designationId:id,employmentType,positions:z.coerce.number().int().min(1).max(50),summary:text(400).optional().nullable(),description:text(8000).min(20),requirements:z.array(text(300).min(2)).max(20).optional(),closesOn:date});
adminRouter.post('/hr/vacancies',requirePermission('hr.recruitment.create'),handle(async(req,res)=>created(res,await hiring.saveVacancy(vacancyBody.parse(req.body),actor(req)),'Vacancy saved as draft')));
adminRouter.put('/hr/vacancies/:id',requirePermission('hr.recruitment.update'),handle(async(req,res)=>ok(res,await hiring.saveVacancy(vacancyBody.parse(req.body),actor(req),id.parse(req.params.id)),'Vacancy updated')));
adminRouter.post('/hr/vacancies/:id/status',requirePermission('hr.recruitment.publish'),handle(async(req,res)=>{const b=z.object({status:z.enum(['published','closed'])}).parse(req.body);ok(res,await hiring.setVacancyStatus(id.parse(req.params.id),b.status,actor(req)),b.status==='published'?'Vacancy published on the careers page':'Vacancy closed');}));
adminRouter.get('/hr/vacancies/:id/pipeline',requirePermission('hr.recruitment.view'),handle(async(req,res)=>ok(res,await hiring.vacancyPipeline(id.parse(req.params.id)))));
adminRouter.post('/hr/applications/:id/move',requirePermission('hr.recruitment.update'),handle(async(req,res)=>{const b=z.object({stage:z.enum(['shortlisted','interview','selected','offered','rejected']),version:id,interviewAt:z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/).optional(),panelScore:z.coerce.number().min(0).max(10).optional(),panelRemarks:text(1000).optional(),offeredSalary:z.coerce.number().positive().max(5_000_000).optional(),offeredJoiningDate:date.optional(),reason:text(500).optional()}).parse(req.body);ok(res,await hiring.moveApplication(id.parse(req.params.id),b,actor(req)),'Candidate moved');}));
adminRouter.post('/hr/applications/:id/offer-link',requirePermission('hr.recruitment.update'),handle(async(req,res)=>{const b=z.object({replyBy:z.iso.date()}).parse(req.body);created(res,await offers.createOfferLink(id.parse(req.params.id),b,actor(req)));}));
adminRouter.post('/hr/applications/:id/hire',requirePermission('hr.employees.create'),handle(async(req,res)=>{const b=z.object({version:id,fatherName:text(150).min(3),dob:date,gender:z.enum(['male','female','other']),payScaleId:optionalId,payStage:z.coerce.number().int().min(0).max(40).optional()}).parse(req.body);created(res,await hiring.hireCandidate(id.parse(req.params.id),b,actor(req)),'Candidate hired — employee record created');}));

adminRouter.get('/hr/payroll/setup',requirePermission('hr.salary-structures.view'),handle(async(_req,res)=>ok(res,await payroll.payrollSetup())));
const scaleBody=z.object({code:z.string().trim().min(2).max(20),name:text(120).min(2),minSalary:z.coerce.number().positive(),annualIncrement:z.coerce.number().min(0),maxSalary:z.coerce.number().positive(),effectiveFrom:date});
adminRouter.post('/hr/payroll/pay-scales',requirePermission('hr.setup.create'),handle(async(req,res)=>created(res,await payroll.savePayScale(scaleBody.parse(req.body),actor(req)),'Pay scale added')));
adminRouter.put('/hr/payroll/pay-scales/:id',requirePermission('hr.setup.update'),handle(async(req,res)=>ok(res,await payroll.savePayScale(scaleBody.omit({code:true}).parse(req.body),actor(req),id.parse(req.params.id)),'Pay scale updated')));
adminRouter.get('/hr/payroll-runs',requirePermission('hr.payroll-runs.view'),handle(async(_req,res)=>ok(res,await payroll.listPayrollRuns())));
adminRouter.post('/hr/payroll-runs',requirePermission('hr.payroll-runs.create'),handle(async(req,res)=>{const b=z.object({month:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),fiscalYear:z.string().regex(/^\d{4}-\d{4}$/).optional()}).parse(req.body);created(res,await payroll.createPayrollRun(b,actor(req)),'Payroll run created');}));
adminRouter.get('/hr/payroll-runs/:id',requirePermission('hr.payroll-runs.view'),handle(async(req,res)=>ok(res,await payroll.getPayrollRun(id.parse(req.params.id)))));
adminRouter.post('/hr/payroll-runs/:id/calculate',requirePermission('hr.payroll-runs.calculate'),handle(async(req,res)=>ok(res,await payroll.calculatePayrollRun(id.parse(req.params.id),actor(req)),'Payroll calculated')));
adminRouter.post('/hr/payroll-runs/:id/approve',requirePermission('hr.payroll-runs.approve'),handle(async(req,res)=>{const b=z.object({version:id}).parse(req.body);ok(res,await payroll.approvePayrollRun(id.parse(req.params.id),b.version,actor(req)),'Payroll approved');}));
adminRouter.post('/hr/payroll-runs/:id/post',requirePermission('hr.payroll-runs.post'),handle(async(req,res)=>ok(res,await payroll.postPayrollRun(id.parse(req.params.id),actor(req)),'Payroll posted to Finance')));

adminRouter.post('/hr/leave-types',requirePermission('hr.setup.create'),handle(async(req,res)=>{const b=z.object({code:z.string().trim().min(2).max(24).regex(/^[A-Za-z0-9_-]+$/),name:z.string().trim().min(2).max(100),annualDays:z.coerce.number().min(0).max(365),carryForward:z.boolean().default(false)}).parse(req.body);created(res,await employees.createLeaveType(b,actor(req)),'Leave type created');}));
adminRouter.get('/hr/onboarding',requirePermission('hr.onboarding.view'),handle(async(_req,res)=>ok(res,await people.onboardingBoard())));
adminRouter.get('/hr/onboarding/:employeeId',requirePermission('hr.onboarding.view'),handle(async(req,res)=>ok(res,await employees.getOnboarding(id.parse(req.params.employeeId)))));
adminRouter.patch('/hr/onboarding/tasks/:taskId',requirePermission('hr.onboarding.update'),handle(async(req,res)=>{const b=z.object({status:z.enum(['pending','completed','skipped']),note:z.string().max(1000).optional(),version:id}).parse(req.body);ok(res,await employees.updateOnboardingTask(id.parse(req.params.taskId),b,actor(req)),'Onboarding task updated');}));
adminRouter.get('/hr/contracts',requirePermission('hr.contracts.view'),handle(async(req,res)=>{const q=z.object({status:z.enum(['draft','active','expired','terminated']).optional(),expiringWithinDays:z.coerce.number().int().min(1).max(365).optional()}).parse(req.query);ok(res,await employees.listContracts(q));}));
adminRouter.post('/hr/contracts',requirePermission('hr.contracts.create'),handle(async(req,res)=>{const b=z.object({employeeId:id,contractType:z.enum(['permanent','fixed_term','visiting','daily_wage']),startsOn:z.iso.date(),endsOn:z.iso.date().nullable().optional(),status:z.enum(['draft','active']).default('draft')}).parse(req.body);created(res,await employees.createContract(b,actor(req)),'Contract recorded');}));
adminRouter.patch('/hr/contracts/:id/status',requirePermission('hr.contracts.update'),handle(async(req,res)=>{const b=z.object({status:z.enum(['active','expired','terminated']),version:id}).parse(req.body);ok(res,await employees.changeContractStatus(id.parse(req.params.id),b.status,b.version,actor(req)),'Contract status updated');}));
const partFields={name:text(120).min(2),taxable:z.boolean().default(false),defaultAmount:z.coerce.number().min(0).max(10_000_000).default(0)};
adminRouter.post('/hr/payroll/salary-components',requirePermission('hr.setup.create'),handle(async(req,res)=>{const b=z.object({...partFields,code:z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/,'Use letters, digits, - and _'),componentType:z.enum(['allowance','deduction']),calculation:z.enum(['fixed','percent'])}).parse(req.body);created(res,await payParts.createSalaryPart(b,actor(req)),'Salary part added');}));
adminRouter.put('/hr/payroll/salary-components/:id',requirePermission('hr.setup.update'),handle(async(req,res)=>{const b=z.object({...partFields,status:z.enum(['active','inactive'])}).parse(req.body);ok(res,await payParts.updateSalaryPart(id.parse(req.params.id),b,actor(req)),'Salary part saved');}));
adminRouter.get('/hr/employees/:id/salary-parts',requirePermission('hr.salary-structures.view'),handle(async(req,res)=>ok(res,await payParts.listEmployeeParts(id.parse(req.params.id)))));
adminRouter.post('/hr/payroll/salary-structures',requirePermission('hr.salary-structures.create'),handle(async(req,res)=>{const b=z.object({employeeId:id,componentId:id,amount:z.coerce.number().min(0).max(10_000_000),startsOn:z.iso.date(),endsOn:z.iso.date().nullable().optional()}).parse(req.body);created(res,await payParts.giveSalaryPart(b,actor(req)),'Added to the salary');}));
adminRouter.post('/hr/payroll/salary-structures/:id/end',requirePermission('hr.salary-structures.update'),handle(async(req,res)=>ok(res,await payParts.endSalaryPart(id.parse(req.params.id),z.object({endsOn:z.iso.date()}).parse(req.body).endsOn,actor(req)),'Last day saved')));
adminRouter.post('/hr/payroll/tax-slabs',requirePermission('hr.setup.create'),handle(async(req,res)=>{const b=z.object({fiscalYear:z.string().regex(/^\d{4}-\d{4}$/),minAmount:z.coerce.number().min(0),maxAmount:z.coerce.number().positive().nullable().optional(),fixedAmount:z.coerce.number().min(0),rate:z.coerce.number().min(0).max(1)}).parse(req.body);created(res,await employees.createTaxSlab(b,actor(req)),'Tax slab created');}));
adminRouter.post('/hr/payroll/loans',requirePermission('hr.loans.create'),handle(async(req,res)=>{const b=z.object({employeeId:id,loanNo:z.string().trim().min(3).max(30),principal:z.coerce.number().positive(),monthlyInstallment:z.coerce.number().positive(),startsOn:z.iso.date()}).parse(req.body);created(res,await employees.createEmployeeLoan(b,actor(req)),'Employee loan created');}));
adminRouter.get('/hr/growth',requirePermission('hr.employees.view'),handle(async(_req,res)=>ok(res,await employees.growthOverview())));
adminRouter.post('/hr/appraisal-cycles',requirePermission('hr.appraisals.create'),handle(async(req,res)=>{const b=z.object({code:z.string().trim().min(2).max(30),name:z.string().trim().min(3).max(140),year:z.coerce.number().int().min(2000).max(2200),startsOn:z.iso.date(),endsOn:z.iso.date()}).parse(req.body);created(res,await employees.createAppraisalCycle(b,actor(req)),'Appraisal cycle created');}));
adminRouter.post('/hr/appraisal-cycles/:id/close',requirePermission('hr.appraisals.approve'),handle(async(req,res)=>ok(res,await closeCycle(id.parse(req.params.id),actor(req)),'Appraisal cycle closed')));
adminRouter.post('/hr/appraisals',requirePermission('hr.appraisals.create'),handle(async(req,res)=>{const b=z.object({cycleId:id,employeeId:id,reviewerEmployeeId:id,scores:z.array(z.object({criterion:z.string().trim().min(2).max(120),rating:z.coerce.number().min(1).max(5),note:z.string().max(500).optional()})).min(1).max(30),comments:z.string().max(5000).optional(),outcome:z.string().max(500).optional()}).parse(req.body);created(res,await employees.submitAppraisal(b,actor(req)),'Appraisal submitted for approval');}));
adminRouter.post('/hr/appraisals/:id/approve',requirePermission('hr.appraisals.approve'),handle(async(req,res)=>{const b=z.object({version:id}).parse(req.body);ok(res,await employees.approveAppraisal(id.parse(req.params.id),b.version,actor(req)),'Appraisal approved');}));
adminRouter.post('/hr/training-programs',requirePermission('hr.training.create'),handle(async(req,res)=>{const b=z.object({code:z.string().trim().min(2).max(30),name:z.string().trim().min(3).max(160),provider:z.string().max(160).optional(),description:z.string().max(3000).optional(),startsOn:z.iso.date(),endsOn:z.iso.date(),capacity:z.coerce.number().int().positive().max(1000),budget:z.coerce.number().min(0)}).parse(req.body);created(res,await employees.createTrainingProgram(b,actor(req)),'Training programme created');}));
adminRouter.post('/hr/training-nominations',requirePermission('hr.training.create'),handle(async(req,res)=>{const b=z.object({programId:id,employeeId:id,note:z.string().max(1000).optional()}).parse(req.body);created(res,await employees.nominateEmployee(b,actor(req)),'Employee nominated');}));
adminRouter.post('/hr/training-nominations/:id/status',requirePermission('hr.training.update'),handle(async(req,res)=>{const b=z.object({status:z.enum(['approved','rejected','completed']),version:id}).parse(req.body);ok(res,await employees.transitionTrainingNomination(id.parse(req.params.id),b.status,b.version,actor(req)),'Training nomination updated');}));
adminRouter.get('/hr/separations',requirePermission('hr.separations.view'),handle(async(_req,res)=>ok(res,await employees.separationList())));
adminRouter.get('/hr/separations/:id',requirePermission('hr.separations.view'),handle(async(req,res)=>ok(res,await employees.getSeparation(id.parse(req.params.id)))));
adminRouter.post('/hr/separations',requirePermission('hr.separations.create'),handle(async(req,res)=>{const b=z.object({employeeId:id,separationType:z.enum(['resigned','terminated','retired']),requestedOn:z.iso.date(),lastWorkingDay:z.iso.date(),reason:z.string().trim().min(5).max(2000)}).parse(req.body);created(res,await employees.requestSeparation(b,actor(req)),'Separation requested');}));
adminRouter.post('/hr/separations/:id/review',requirePermission('hr.separations.approve'),handle(async(req,res)=>{const b=z.object({decision:z.enum(['approve','reject']),version:id}).parse(req.body);ok(res,await employees.reviewSeparation(id.parse(req.params.id),b.decision,b.version,actor(req)),'Separation reviewed');}));
adminRouter.patch('/hr/separations/:id/clearances/:clearanceId',requirePermission('hr.separations.update'),handle(async(req,res)=>{const b=z.object({status:z.enum(['cleared','blocked']),note:z.string().max(1000).optional(),version:id}).parse(req.body);ok(res,await employees.updateSeparationClearance(id.parse(req.params.id),id.parse(req.params.clearanceId),b,actor(req)),'Clearance updated');}));
adminRouter.post('/hr/separations/:id/complete',requirePermission('hr.separations.approve'),handle(async(req,res)=>{const b=z.object({version:id}).parse(req.body);ok(res,await employees.completeSeparation(id.parse(req.params.id),b.version,actor(req)),'Separation completed; staff access revoked');}));

teacherRouter.use(requireSession(),requirePortal('teacher'));
const requireMyEmployee=handle(async(req,res,next)=>{try{req.employee=await employees.teacherEmployee(req.auth.userId);next();}catch(error){next(error);}});
teacherRouter.get('/sections',requireMyEmployee,handle(async(req,res)=>ok(res,await employees.teacherSections(req.auth.userId))));
const assertMySection=async(req)=>{const sectionId=id.parse(req.params.sectionId);const found=await employees.teacherSections(req.auth.userId);if(!found.some(section=>Number(section.id)===sectionId))throw new AppError(403,'FORBIDDEN','This section is not assigned to your employee record.');return sectionId;};
teacherRouter.get('/sections/:sectionId/assessments',requireMyEmployee,handle(async(req,res)=>{const sectionId=await assertMySection(req);const [scheme,roster,section]=await Promise.all([exams.getAssessmentScheme(sectionId),exams.assessmentRoster(sectionId),selectOne('SELECT r.status AS result_status FROM section_results r WHERE r.class_section_id=:sectionId',{sectionId})]);ok(res,{scheme,roster,section});}));
teacherRouter.put('/sections/:sectionId/assessment-scheme',requireMyEmployee,handle(async(req,res)=>{const sectionId=await assertMySection(req);const b=z.object({version:id.optional(),components:z.array(z.object({id:id.optional(),name:z.string().trim().min(2).max(120),componentType:z.enum(['quiz','assignment','midterm','final','project','lab','presentation']),totalMarks:z.coerce.number().positive(),weightPercent:z.coerce.number().min(0).max(100),cloId:id.nullable().optional(),dueOn:z.iso.date().nullable().optional(),sortOrder:z.coerce.number().int().min(0).optional()})).max(30)}).parse(req.body);ok(res,await exams.saveAssessmentScheme(sectionId,b,actor(req)));}));
teacherRouter.post('/sections/:sectionId/assessment-scheme/lock',requireMyEmployee,handle(async(req,res)=>ok(res,await exams.lockAssessmentScheme(await assertMySection(req),actor(req)))));
teacherRouter.get('/components/:componentId/marks',requireMyEmployee,handle(async(req,res)=>{const componentId=id.parse(req.params.componentId);const comp=await selectOne('SELECT s.class_section_id FROM assessment_components c JOIN assessment_schemes s ON s.id=c.scheme_id WHERE c.id=:id',{id:componentId});if(!comp||!(await employees.teacherSections(req.auth.userId)).some(section=>Number(section.id)===Number(comp.classSectionId)))throw new AppError(403,'FORBIDDEN','This assessment is not assigned to your employee record.');ok(res,await exams.getComponentMarks(componentId));}));
teacherRouter.put('/components/:componentId/marks',requireMyEmployee,handle(async(req,res)=>{const componentId=id.parse(req.params.componentId);const comp=await selectOne('SELECT s.class_section_id FROM assessment_components c JOIN assessment_schemes s ON s.id=c.scheme_id WHERE c.id=:id',{id:componentId});if(!comp||!(await employees.teacherSections(req.auth.userId)).some(section=>Number(section.id)===Number(comp.classSectionId)))throw new AppError(403,'FORBIDDEN','This assessment is not assigned to your employee record.');const b=z.object({marks:z.array(z.object({studentEnrollmentId:id,obtainedMarks:z.coerce.number().min(0).nullable(),isAbsent:z.boolean().optional(),remarks:z.string().max(500).optional()}))}).parse(req.body);ok(res,await exams.saveComponentMarks(componentId,b.marks,actor(req)));}));
teacherRouter.post('/components/:componentId/publish',requireMyEmployee,handle(async(req,res)=>{const componentId=id.parse(req.params.componentId);const comp=await selectOne('SELECT s.class_section_id FROM assessment_components c JOIN assessment_schemes s ON s.id=c.scheme_id WHERE c.id=:id',{id:componentId});if(!comp||!(await employees.teacherSections(req.auth.userId)).some(section=>Number(section.id)===Number(comp.classSectionId)))throw new AppError(403,'FORBIDDEN','This component is not in one of your sections.');ok(res,await exams.publishComponent(componentId,actor(req)),'Marks published');}));
teacherRouter.post('/sections/:sectionId/results/submit',requireMyEmployee,handle(async(req,res)=>ok(res,await exams.submitSectionResults(await assertMySection(req),actor(req)))));
teacherRouter.get('/leave-balances',requireMyEmployee,handle(async(req,res)=>ok(res,await time.employeeLeaveBalance(req.employee.id))));
teacherRouter.get('/leave-requests',requireMyEmployee,handle(async(req,res)=>ok(res,await time.listLeaveRequests({employeeId:req.employee.id}))));
teacherRouter.post('/leave-requests',requireMyEmployee,handle(async(req,res)=>{const b=z.object({leaveTypeId:id,fromDate:z.iso.date(),toDate:z.iso.date(),days:z.coerce.number().positive().max(90),reason:z.string().trim().min(5).max(1000)}).parse(req.body);created(res,await time.requestLeave(req.employee.id,b,actor(req)),'Leave request submitted');}));

publicRouter.get('/careers/vacancies', handle(async (request, response) => {
  const { category } = z.object({ category: z.enum(['teaching', 'non_teaching']).optional() }).parse(request.query);
  ok(response, await listOpenVacancies({ category }));
}));

// The token comes in the body so that it is never written to a request log (HR22).
const offerToken = z.string().trim().min(20).max(200);
publicRouter.post('/careers/offer', publicReadLimiter, handle(async (request, response) => {
  const { token } = z.object({ token: offerToken }).parse(request.body);
  ok(response, await offers.viewOffer(token));
}));
publicRouter.post('/careers/offer/decision', publicFormLimiter, handle(async (request, response) => {
  const { token, ...answer } = z.object({ token: offerToken, decision: z.enum(['accepted', 'declined']), reason: z.string().trim().max(400).optional() }).parse(request.body);
  ok(response, await offers.answerOffer(token, answer, auditContext(request)));
}));

publicRouter.get('/careers/vacancies/:slug', handle(async (request, response) => {
  const vacancy = await getVacancy(slug.parse(request.params.slug));
  if (!vacancy) throw notFound('This vacancy is closed or does not exist');
  ok(response, vacancy);
}));

publicRouter.post('/careers/vacancies/:slug/applications', publicFormLimiter, memoryUpload.single('cv'), honeypot, handle(async (request, response) => {
  const application = applicationSchema.parse(request.body);
  const result = await applyToVacancy(slug.parse(request.params.slug), application, request.file);
  created(response, result, 'Application received. Keep your reference number for future correspondence.');
}));
