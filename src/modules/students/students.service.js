import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne, toApi } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const fail=(status,code,message)=>new AppError(status,code,message);
const publicId=()=>randomUUID().replaceAll('-','').slice(0,26).toUpperCase();
const registrationNo=(termCode,applicationId)=>`NBU-${String(termCode).replace(/[^A-Za-z0-9]/g,'').slice(-6).toUpperCase()}-${String(applicationId).padStart(6,'0')}`;

/** Called by Admissions inside its enrollment transaction; safe to retry by handoff id. */
/** `students.address` / `guardians.address` are JSON columns; an application may hold the address as plain text. */
const addressJson=(value)=>{
  if(value===null||value===undefined||value==='')return null;
  if(typeof value==='object')return value;
  return {current:String(value)};
};

export async function provisionEnrollment(handoffId,transaction) {
  // QueryTypes.SELECT resolves to the rows array itself — never destructure it as [rows, meta].
  const handoffRows=await sequelize.query(`SELECT h.*,a.email AS applicant_email,a.phone AS applicant_phone,a.password_hash AS applicant_password,c.code AS term_code
    FROM admission_enrollment_handoffs h JOIN applicant_accounts a ON a.id=h.applicant_account_id JOIN terms c ON c.id=h.admission_term_id WHERE h.id=:handoffId`,{replacements:{handoffId},type:QueryTypes.SELECT,transaction});
  const handoff=handoffRows[0]?toApi(handoffRows[0]):null;
  if(!handoff)throw notFound('Enrollment handoff not found');
  if(handoff.provisionedStudentId)return Number(handoff.provisionedStudentId);
  const existsRows=await sequelize.query('SELECT id FROM students WHERE application_id=:applicationId',{replacements:{applicationId:handoff.applicationId},type:QueryTypes.SELECT,transaction});
  const exists=existsRows[0]??null;
  if(exists)return Number(exists.id);
  const regNo=registrationNo(handoff.termCode,handoff.applicationId);
  // docs/01 §6.1: enrolment allocates batch *and* section. Fill the section with the most free seats.
  const sectionRows=handoff.batchId?await sequelize.query(`SELECT bs.id,bs.capacity,(SELECT COUNT(*) FROM students st WHERE st.batch_section_id=bs.id) AS taken
    FROM batch_sections bs WHERE bs.batch_id=:batchId ORDER BY (bs.capacity-(SELECT COUNT(*) FROM students st WHERE st.batch_section_id=bs.id)) DESC,bs.code ASC LIMIT 1`,{replacements:{batchId:handoff.batchId},type:QueryTypes.SELECT,transaction}):[];
  const section=sectionRows[0]&&Number(sectionRows[0].capacity)>Number(sectionRows[0].taken)?sectionRows[0]:null;
  const conflictingUsers=await sequelize.query('SELECT id FROM users WHERE email=:email OR username=:username',{replacements:{email:handoff.applicantEmail,username:regNo},type:QueryTypes.SELECT,transaction});
  const conflictingUser=conflictingUsers[0]??null;
  if(conflictingUser)throw fail(409,'IDENTITY_CONFLICT','The applicant email or registration number already belongs to another member account.');
  const account=await sequelize.query(`INSERT INTO users (public_id,username,email,personal_email,phone,full_name,password_hash,must_change_password,status)
    VALUES (:publicId,:username,:email,:personalEmail,:phone,:fullName,:passwordHash,0,'active')`,{replacements:{publicId:publicId(),username:regNo,email:handoff.applicantEmail,personalEmail:handoff.applicantEmail,phone:handoff.applicantPhone,fullName:handoff.fullName,passwordHash:handoff.applicantPassword},type:QueryTypes.INSERT,transaction});
  const userId=account[0];
  const snapshot=json(handoff.personalSnapshot,{});
  const studentId=await insertRow('students',{publicId:publicId(),userId,registrationNo:regNo,rollNo:regNo,applicationId:handoff.applicationId,programId:handoff.programId,batchId:handoff.batchId,batchSectionId:section?.id??null,admissionTermId:handoff.admissionTermId,fullName:handoff.fullName,fatherName:handoff.fatherName,dob:snapshot.dateOfBirth??snapshot.dob??null,gender:snapshot.gender??null,nationality:snapshot.nationality??'Pakistani',domicile:snapshot.domicile??null,phone:handoff.applicantPhone,personalEmail:handoff.applicantEmail,address:addressJson(snapshot.address),status:'active'},transaction);
  const guardian=snapshot.guardian??{};const guardianName=guardian.fullName??guardian.name??handoff.fatherName;
  if(guardianName){const guardianId=await insertRow('guardians',{publicId:publicId(),fullName:guardianName,relation:guardian.relation??'parent',phone:guardian.phone??null,email:guardian.email??null,occupation:guardian.occupation??null,address:addressJson(guardian.address??snapshot.address)},transaction);await sequelize.query('INSERT INTO student_guardians (student_id,guardian_id,is_primary,is_emergency_contact) VALUES (:studentId,:guardianId,1,1)',{replacements:{studentId,guardianId},type:QueryTypes.INSERT,transaction});}
  await insertRow('student_status_history',{studentId,fromStatus:null,toStatus:'active',reason:'Enrolled through Admissions',effectiveOn:new Date().toISOString().slice(0,10)},transaction);
  await sequelize.query("UPDATE admission_enrollment_handoffs SET status='provisioned',provisioned_student_id=:studentId WHERE id=:handoffId",{replacements:{studentId,handoffId},type:QueryTypes.BULKUPDATE,transaction});
  return Number(studentId);
}

const studentSelect=`SELECT s.id,s.public_id,s.registration_no,s.roll_no,s.full_name,s.father_name,s.status,s.cgpa,s.earned_credits,s.phone,s.personal_email,s.program_id,s.batch_id,s.admission_term_id,s.application_id,s.version,p.code AS program_code,p.name AS program_name,b.code AS batch_code,t.code AS admission_term_code,u.email AS university_email,
  (SELECT COUNT(*) FROM student_holds h WHERE h.student_id=s.id AND h.released_at IS NULL) AS active_holds
  FROM students s JOIN programs p ON p.id=s.program_id LEFT JOIN batches b ON b.id=s.batch_id JOIN terms t ON t.id=s.admission_term_id JOIN users u ON u.id=s.user_id`;

export async function listStudents({search,filters={},orderBy='s.registration_no',limit=50,offset=0}={}){
  const clauses=[];const replacements={search:`%${search??''}%`,limit,offset};
  if(search)clauses.push('(s.registration_no LIKE :search OR s.full_name LIKE :search OR s.personal_email LIKE :search OR p.code LIKE :search)');
  if(filters.status){clauses.push('s.status=:status');replacements.status=filters.status;}
  if(filters.programId){clauses.push('s.program_id=:programId');replacements.programId=filters.programId;}
  if(filters.batchId){clauses.push('s.batch_id=:batchId');replacements.batchId=filters.batchId;}
  const where=clauses.length?`WHERE ${clauses.join(' AND ')}`:'';
  const rows=await select(`${studentSelect} ${where} ORDER BY ${orderBy},s.id DESC LIMIT :limit OFFSET :offset`,replacements,['cgpa','earnedCredits','activeHolds']);
  const total=await selectOne(`SELECT COUNT(*) AS total FROM students s JOIN programs p ON p.id=s.program_id ${where}`,replacements,['total']);
  return {rows,count:Number(total.total)};
}

export async function getStudent(id){
  const student=await selectOne(`${studentSelect} WHERE s.id=:id OR s.public_id=:id`,{id},['cgpa','earnedCredits','activeHolds']);
  if(!student)throw notFound('Student not found');
  student.holds=await select('SELECT id,hold_type,blocks,reason,placed_at,released_at FROM student_holds WHERE student_id=:id ORDER BY placed_at DESC',{id});
  for(const hold of student.holds)hold.blocks=json(hold.blocks,[]);
  student.statusHistory=await select('SELECT from_status,to_status,reason,effective_on,created_at FROM student_status_history WHERE student_id=:id ORDER BY id DESC',{id});
  student.guardians=await select('SELECT g.full_name,g.relation,g.phone,g.email,sg.is_primary,sg.is_emergency_contact FROM student_guardians sg JOIN guardians g ON g.id=sg.guardian_id WHERE sg.student_id=:id',{id});
  student.application=await selectOne('SELECT application_no,status,fee_status FROM admission_applications WHERE id=:id',{id:student.applicationId});
  return student;
}

export async function dashboard(userId){
  const student=await selectOne(`${studentSelect} JOIN users current_user ON current_user.id=s.user_id WHERE current_user.id=:userId`,{userId},['cgpa','earnedCredits','activeHolds']);
  if(!student)throw fail(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');
  student.holds=await select('SELECT hold_type,blocks,reason,placed_at FROM student_holds WHERE student_id=:id AND released_at IS NULL ORDER BY placed_at DESC',{id:student.id});
  for(const hold of student.holds)hold.blocks=json(hold.blocks,[]);
  const term=await selectOne('SELECT id,code,name,starts_on,ends_on FROM terms WHERE id=:id',{id:student.admissionTermId});
  const progress=await selectOne("SELECT COUNT(*) AS courses FROM student_enrollments WHERE student_id=:id AND status='registered'",{id:student.id},['courses']).catch(()=>({courses:0}));
  return {student,term,kpis:{cgpa:student.cgpa,earnedCredits:student.earnedCredits,activeHolds:student.activeHolds,registeredCourses:progress.courses},todayClasses:[],deadlines:[],announcements:[]};
}

export async function profile(userId){
  const student=await selectOne(`${studentSelect} JOIN users current_user ON current_user.id=s.user_id WHERE current_user.id=:userId`,{userId},['cgpa','earnedCredits','activeHolds']);
  if(!student)throw fail(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');
  return getStudent(student.id);
}

export async function createHold(studentId,{holdType,blocks,reason},actor){
  if(!await selectOne('SELECT id FROM students WHERE id=:studentId',{studentId}))throw notFound('Student not found');
  const id=await insertRow('student_holds',{studentId,holdType,blocks,reason,placedBy:actor.userId??null});
  await audit({userId:actor.userId??null,action:'place_hold',entityType:'student_hold',entityId:id,after:{studentId,holdType,blocks,reason},context:actor.context});
  return id;
}
export async function releaseHold(id,actor){
  const hold=await selectOne('SELECT * FROM student_holds WHERE id=:id AND released_at IS NULL',{id});if(!hold)throw notFound('Active student hold not found');
  await sequelize.query('UPDATE student_holds SET released_by=:userId,released_at=NOW(3) WHERE id=:id',{replacements:{id,userId:actor.userId},type:QueryTypes.BULKUPDATE});
  await audit({userId:actor.userId,action:'release_hold',entityType:'student_hold',entityId:id,before:{holdType:hold.holdType},context:actor.context});return true;
}
export async function listHolds(){return select(`SELECT h.id,h.student_id,h.hold_type,h.blocks,h.reason,h.placed_at,h.released_at,s.registration_no,s.full_name FROM student_holds h JOIN students s ON s.id=h.student_id ORDER BY h.released_at IS NULL DESC,h.placed_at DESC`,{},[]).then(rows=>rows.map(row=>({...row,blocks:json(row.blocks,[])})));}

export async function listStatusRequests(status){return select(`SELECT r.id,r.public_id,r.student_id,r.request_type,r.reason,r.status,r.version,r.created_at,s.registration_no,s.full_name FROM student_status_requests r JOIN students s ON s.id=r.student_id ${status?`WHERE r.status=:status`:''} ORDER BY r.created_at`,{status});}
export async function reviewStatusRequest(id,{decision,note,version},actor){
  const req=await selectOne('SELECT * FROM student_status_requests WHERE id=:id',{id});if(!req)throw notFound('Status request not found');if(req.version!==version)throw fail(409,'VERSION_CONFLICT','This request changed. Reload and try again.');
  if(req.status!=='pending')throw fail(409,'INVALID_STATE','Only pending requests can be reviewed.');
  const next=decision==='approve'?'approved':'rejected';const tx=await sequelize.transaction();
  try{
    await sequelize.query('UPDATE student_status_requests SET status=:next,reviewed_by=:userId,reviewed_at=NOW(3),version=version+1 WHERE id=:id',{replacements:{next,userId:actor.userId,id},type:QueryTypes.BULKUPDATE,transaction:tx});
    if(next==='approved'){
      const nextStudentStatus={freeze_semester:'on_leave',withdraw:'withdrawn',readmit:'active',rusticate:'suspended'}[req.requestType];
      if(nextStudentStatus){
      const row=await selectOne('SELECT status FROM students WHERE id=:id',{id:req.studentId});
      await sequelize.query('UPDATE students SET status=:status,version=version+1 WHERE id=:id',{replacements:{id:req.studentId,status:nextStudentStatus},type:QueryTypes.BULKUPDATE,transaction:tx});
      await insertRow('student_status_history',{studentId:req.studentId,fromStatus:row.status,toStatus:nextStudentStatus,reason:note??req.reason,effectiveOn:new Date().toISOString().slice(0,10),approvedBy:actor.userId},tx);
      }
    }
    await tx.commit();
  }catch(e){await tx.rollback();throw e;}
  await audit({userId:actor.userId,action:next,entityType:'student_status_request',entityId:id,after:{note},context:actor.context});return listStatusRequests();
}

export async function listTransfers(){return select('SELECT t.*,s.registration_no,s.full_name,p1.code AS from_program_code,p2.code AS to_program_code FROM student_program_transfers t JOIN students s ON s.id=t.student_id JOIN programs p1 ON p1.id=t.from_program_id JOIN programs p2 ON p2.id=t.to_program_id ORDER BY t.id DESC',{},['creditsTransferred']);}
export async function studentPrograms(){return select("SELECT id,code,name FROM programs WHERE status='active' AND deleted_at IS NULL ORDER BY name");}
export async function requestTransfer(userId,toProgramId,reason){const student=await selectOne('SELECT id,program_id FROM students WHERE user_id=:userId',{userId});if(!student)throw fail(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');if(Number(student.programId)===Number(toProgramId))throw fail(422,'VALIDATION_FAILED','Choose a different programme.');if(!await selectOne("SELECT id FROM programs WHERE id=:id AND status='active' AND deleted_at IS NULL",{id:toProgramId}))throw fail(422,'VALIDATION_FAILED','Choose an active Academic programme.');if(await selectOne("SELECT id FROM student_program_transfers WHERE student_id=:studentId AND status='pending'",{studentId:student.id}))throw fail(409,'INVALID_STATE','You already have a transfer request under review.');return insertRow('student_program_transfers',{publicId:publicId(),studentId:student.id,fromProgramId:student.programId,toProgramId,creditsTransferred:0,reason,status:'pending'});}
export async function reviewTransfer(id,{decision,creditsTransferred,version},actor){const request=await selectOne('SELECT * FROM student_program_transfers WHERE id=:id',{id});if(!request)throw notFound('Transfer request not found');if(Number(request.version)!==Number(version))throw fail(409,'VERSION_CONFLICT','This transfer changed. Reload and try again.');if(request.status!=='pending')throw fail(409,'INVALID_STATE','Only pending transfers can be reviewed.');const status=decision==='approve'?'approved':'rejected';const tx=await sequelize.transaction();try{await sequelize.query('UPDATE student_program_transfers SET status=:status,credits_transferred=:credits,reviewed_by=:userId,reviewed_at=NOW(3),version=version+1 WHERE id=:id',{replacements:{id,status,credits:creditsTransferred??0,userId:actor.userId},type:QueryTypes.BULKUPDATE,transaction:tx});if(decision==='approve'){const student=await selectOne('SELECT program_id,batch_id,admission_term_id FROM students WHERE id=:id',{id:request.studentId});const batch=await selectOne("SELECT id FROM batches WHERE program_id=:programId AND intake_term_id=:termId AND status IN ('active','planned') ORDER BY id DESC LIMIT 1",{programId:request.toProgramId,termId:student.admissionTermId});await sequelize.query('UPDATE students SET program_id=:programId,batch_id=:batchId,version=version+1 WHERE id=:id',{replacements:{id:request.studentId,programId:request.toProgramId,batchId:batch?.id??null},type:QueryTypes.BULKUPDATE,transaction:tx});}await tx.commit();}catch(error){await tx.rollback();throw error;}await audit({userId:actor.userId,action:status,entityType:'student_program_transfer',entityId:id,after:{creditsTransferred},context:actor.context});return listTransfers();}
export async function listDiscipline(){return select('SELECT d.*,s.registration_no,s.full_name FROM disciplinary_cases d JOIN students s ON s.id=d.student_id ORDER BY d.incident_date DESC');}
export async function createDiscipline(input,actor){const id=await insertRow('disciplinary_cases',{caseNo:`DC-${Date.now()}`,studentId:input.studentId,incidentDate:input.incidentDate,description:input.description,status:'open'});await audit({userId:actor.userId,action:'create',entityType:'disciplinary_case',entityId:id,after:input,context:actor.context});return id;}
export async function listCards(){return select('SELECT c.*,s.registration_no,s.full_name,p.code AS program_code FROM id_cards c JOIN students s ON s.id=c.student_id JOIN programs p ON p.id=s.program_id ORDER BY c.issued_on DESC');}
export async function issueCard(studentId,actor){const student=await selectOne('SELECT id,registration_no FROM students WHERE id=:studentId',{studentId});if(!student)throw notFound('Student not found');const exists=await selectOne("SELECT id FROM id_cards WHERE student_id=:studentId AND status='issued'",{studentId});if(exists)throw fail(409,'INVALID_STATE','Student already has an active ID card.');const id=await insertRow('id_cards',{cardNo:`ID-${student.registrationNo}`,studentId,issuedOn:new Date().toISOString().slice(0,10),status:'issued'});await audit({userId:actor.userId,action:'issue',entityType:'id_card',entityId:id,context:actor.context});return id;}
export async function listClearance(){return select('SELECT r.id,r.public_id,r.purpose,r.status,r.version,r.created_at,s.registration_no,s.full_name,COUNT(i.id) AS total_items,SUM(i.status=\'cleared\') AS cleared_items FROM clearance_requests r JOIN students s ON s.id=r.student_id LEFT JOIN clearance_items i ON i.request_id=r.id GROUP BY r.id,s.registration_no,s.full_name ORDER BY r.created_at DESC',{},['totalItems','clearedItems']);}
export async function getClearance(id){const request=await selectOne('SELECT r.id,r.purpose,r.status,s.registration_no,s.full_name FROM clearance_requests r JOIN students s ON s.id=r.student_id WHERE r.id=:id',{id});if(!request)throw notFound('Clearance request not found');request.items=await select('SELECT id,office,status,cleared_by,remarks,updated_at FROM clearance_items WHERE request_id=:id ORDER BY office',{id});return request;}
export async function startClearance(studentId,purpose,actor){const prior=await selectOne("SELECT id FROM clearance_requests WHERE student_id=:studentId AND purpose=:purpose AND status='in_progress'",{studentId,purpose});if(prior)return prior.id;const id=await insertRow('clearance_requests',{publicId:publicId(),studentId,purpose,status:'in_progress'});for(const office of ['library','finance','hostel','department','transport'])await insertRow('clearance_items',{requestId:id,office,status:'pending'});await audit({userId:actor.userId??null,action:'start',entityType:'clearance_request',entityId:id,context:actor.context});return id;}
export async function updateClearanceItem(id,{status,remarks},actor){const item=await selectOne('SELECT * FROM clearance_items WHERE id=:id',{id});if(!item)throw notFound('Clearance item not found');await sequelize.query('UPDATE clearance_items SET status=:status,remarks=:remarks,cleared_by=:userId WHERE id=:id',{replacements:{id,status,remarks:remarks??null,userId:actor.userId},type:QueryTypes.BULKUPDATE});const pending=await selectOne("SELECT COUNT(*) AS total FROM clearance_items WHERE request_id=:id AND status<>'cleared'",{id:item.requestId},['total']);if(!pending.total)await sequelize.query("UPDATE clearance_requests SET status='cleared',version=version+1 WHERE id=:id",{replacements:{id:item.requestId},type:QueryTypes.BULKUPDATE});await audit({userId:actor.userId,action:'update_item',entityType:'clearance_item',entityId:id,after:{status,remarks},context:actor.context});return listClearance();}

export async function createStatusRequest(userId,{requestType,reason}){const student=await selectOne('SELECT id FROM students WHERE user_id=:userId',{userId});if(!student)throw fail(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');return insertRow('student_status_requests',{publicId:publicId(),studentId:student.id,requestType,reason,status:'pending'});}
