import { Router } from 'express';
import { z } from 'zod';
import { ok, paginated, created, handle } from '../../shared/http/response.js';
import { parseListQuery } from '../../shared/http/listQuery.js';
import { requirePermission, requirePortal, auditContext } from '../identity/index.js';
import { requireSession } from '../identity/guards.js';
import * as students from './students.service.js';

export { provisionEnrollment } from './students.service.js';
const id=z.coerce.number().int().positive();
const actor=(req)=>({userId:req.auth.userId,context:auditContext(req)});
export const adminRouter=Router();
adminRouter.get('/students',requirePermission('students.students.view'),handle(async(req,res)=>{
  const query=parseListQuery(req.query,{sorts:{registration:'s.registration_no',name:'s.full_name',cgpa:'s.cgpa',status:'s.status'},defaultSort:'registration',filters:{status:z.enum(['active','on_leave','probation','suspended','withdrawn','dismissed','graduated']),programId:id,batchId:id}});
  const result=await students.listStudents(query);paginated(res,result,query);
}));
adminRouter.post('/students/:id/holds',requirePermission('students.holds.create'),handle(async(req,res)=>{
  const body=z.object({holdType:z.enum(['FINANCE','ACADEMIC','LIBRARY','DISCIPLINE','DOCUMENTS','HOSTEL']),blocks:z.array(z.enum(['registration','results','transcript'])).min(1),reason:z.string().trim().min(3).max(1000)}).parse(req.body);
  created(res,{id:await students.createHold(id.parse(req.params.id),body,actor(req))},'Student hold placed');
}));
adminRouter.post('/students/holds/:holdId/release',requirePermission('students.holds.update'),handle(async(req,res)=>ok(res,await students.releaseHold(id.parse(req.params.holdId),actor(req)),'Hold released')));
adminRouter.get('/students/holds',requirePermission('students.holds.view'),handle(async(_req,res)=>ok(res,await students.listHolds())));
adminRouter.get('/students/status-requests',requirePermission('students.status-requests.view'),handle(async(req,res)=>ok(res,await students.listStatusRequests(req.query.status))));
adminRouter.post('/students/status-requests/:id/review',requirePermission('students.status-requests.approve'),handle(async(req,res)=>{
  const body=z.object({decision:z.enum(['approve','reject']),note:z.string().trim().max(1000).optional(),version:z.coerce.number().int().positive()}).parse(req.body);
  ok(res,await students.reviewStatusRequest(id.parse(req.params.id),body,actor(req)),'Student status request reviewed');
}));
adminRouter.get('/students/transfers',requirePermission('students.transfers.view'),handle(async(_req,res)=>ok(res,await students.listTransfers())));
adminRouter.post('/students/transfers/:id/review',requirePermission('students.transfers.approve'),handle(async(req,res)=>{const body=z.object({decision:z.enum(['approve','reject']),creditsTransferred:z.coerce.number().min(0).max(500).optional(),version:z.coerce.number().int().positive()}).parse(req.body);ok(res,await students.reviewTransfer(id.parse(req.params.id),body,actor(req)),'Programme transfer reviewed');}));
adminRouter.get('/students/discipline-cases',requirePermission('students.discipline-cases.view'),handle(async(_req,res)=>ok(res,await students.listDiscipline())));
adminRouter.post('/students/discipline-cases',requirePermission('students.discipline-cases.create'),handle(async(req,res)=>{
  const body=z.object({studentId:id,incidentDate:z.iso.date(),description:z.string().trim().min(5).max(5000)}).parse(req.body);
  created(res,{id:await students.createDiscipline(body,actor(req))},'Discipline case created');
}));
adminRouter.get('/students/id-cards',requirePermission('students.id-cards.view'),handle(async(_req,res)=>ok(res,await students.listCards())));
adminRouter.post('/students/:id/id-card',requirePermission('students.id-cards.create'),handle(async(req,res)=>created(res,{id:await students.issueCard(id.parse(req.params.id),actor(req))},'ID card issued')));
adminRouter.get('/students/clearance',requirePermission('students.clearance.view'),handle(async(_req,res)=>ok(res,await students.listClearance())));
adminRouter.get('/students/clearance/:id',requirePermission('students.clearance.view'),handle(async(req,res)=>ok(res,await students.getClearance(id.parse(req.params.id)))));
adminRouter.patch('/students/clearance/items/:id',requirePermission('students.clearance.approve'),handle(async(req,res)=>{
  const body=z.object({status:z.enum(['pending','cleared','blocked']),remarks:z.string().trim().max(1000).nullable().optional()}).parse(req.body);
  ok(res,await students.updateClearanceItem(id.parse(req.params.id),body,actor(req)),'Clearance updated');
}));
adminRouter.get('/students/:id',requirePermission('students.students.view'),handle(async(req,res)=>ok(res,await students.getStudent(id.parse(req.params.id)))));

export const studentRouter=Router();
studentRouter.use(requireSession(),requirePortal('student'));
studentRouter.get('/dashboard',handle(async(req,res)=>ok(res,await students.dashboard(req.auth.userId))));
studentRouter.get('/profile',handle(async(req,res)=>ok(res,await students.profile(req.auth.userId))));
studentRouter.get('/programs',handle(async(_req,res)=>ok(res,await students.studentPrograms())));
studentRouter.post('/status-requests',handle(async(req,res)=>{
  const body=z.object({requestType:z.enum(['freeze_semester','withdraw','readmit','rusticate']),reason:z.string().trim().min(5).max(2000)}).parse(req.body);
  created(res,{id:await students.createStatusRequest(req.auth.userId,body)},'Request submitted');
}));
studentRouter.post('/transfers',handle(async(req,res)=>{const body=z.object({toProgramId:id,reason:z.string().trim().min(10).max(2000)}).parse(req.body);created(res,{id:await students.requestTransfer(req.auth.userId,body.toProgramId,body.reason)},'Programme transfer request submitted');}));
studentRouter.post('/clearance',handle(async(req,res)=>{
  const body=z.object({purpose:z.enum(['graduation','withdrawal'])}).parse(req.body);
  const profile=await students.profile(req.auth.userId);created(res,{id:await students.startClearance(profile.id,body.purpose,{userId:req.auth.userId,context:auditContext(req)})},'Clearance started');
}));
