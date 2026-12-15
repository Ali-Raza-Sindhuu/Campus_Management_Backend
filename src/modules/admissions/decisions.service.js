import { QueryTypes } from 'sequelize';
import { randomUUID } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';
import { provisionEnrollment } from '../students/index.js';

const conflict=(message)=>new AppError(409,'INVALID_STATE',message);
const invalid=(path,message)=>new AppError(422,'VALIDATION_FAILED','Please correct the highlighted fields',[{path,message}]);

export async function listMeritRuns({cycleId}={}) {
  return select(`SELECT mr.id,mr.cycle_program_id,mr.quota_type_id,mr.run_no,mr.formula_snapshot,mr.status,mr.published_at,cp.cycle_id,c.code AS cycle_code,p.code AS program_code,p.name AS program_name,qt.code AS quota_code,qt.name AS quota_name,
    (SELECT COUNT(*) FROM merit_list_entries e WHERE e.merit_run_id=mr.id) AS entry_count
    FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN admission_cycles c ON c.id=cp.cycle_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=mr.quota_type_id ${cycleId?'WHERE cp.cycle_id=:cycleId':''} ORDER BY mr.id DESC`,{cycleId},['entryCount']);
}

export async function getMeritRun(id) {
  const run=await selectOne(`SELECT mr.*,cp.cycle_id,c.code AS cycle_code,c.name AS cycle_name,p.code AS program_code,p.name AS program_name,qt.name AS quota_name FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN admission_cycles c ON c.id=cp.cycle_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=mr.quota_type_id WHERE mr.id=:id`,{id});
  if(!run)throw notFound('Merit run not found');
  run.formulaSnapshot=json(run.formulaSnapshot,{});
  run.entries=await select(`SELECT e.id,e.application_id,e.aggregate,e.components,e.position,e.decision,a.application_no,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name
    FROM merit_list_entries e JOIN admission_applications a ON a.id=e.application_id WHERE e.merit_run_id=:id ORDER BY e.position`,{id},['aggregate']);
  for(const entry of run.entries)entry.components=json(entry.components,{});
  return run;
}

export async function runMerit({cycleProgramId,quotaTypeId},actor) {
  const setting=await selectOne(`SELECT cp.id,cp.cycle_id,cp.program_id,cp.total_seats,cp.merit_formula_id,c.code AS cycle_code,c.intake_term_id,p.code AS program_code,mf.weights,mf.tie_breakers
    FROM admission_cycle_programs cp JOIN admission_cycles c ON c.id=cp.cycle_id JOIN programs p ON p.id=cp.program_id LEFT JOIN merit_formulas mf ON mf.id=cp.merit_formula_id WHERE cp.id=:cycleProgramId AND c.status IN ('open','closed')`,{cycleProgramId});
  if(!setting)throw invalid('cycleProgramId','Choose a programme in an open or closed admission cycle.');
  if(!setting.meritFormulaId||!setting.weights)throw invalid('meritFormulaId','Assign a merit formula to this programme in cycle setup.');
  const quota=await selectOne('SELECT id,code,name FROM quota_types WHERE id=:quotaTypeId AND status=\'active\'',{quotaTypeId});
  if(!quota)throw invalid('quotaTypeId','Choose an active quota.');
  const allocations=await selectOne('SELECT seats FROM admission_seat_quotas WHERE cycle_program_id=:cycleProgramId AND quota_type_id=:quotaTypeId',{cycleProgramId,quotaTypeId});
  const seats=Number(allocations?.seats??setting.totalSeats);
  const weights=json(setting.weights,{}),tieBreakers=json(setting.tieBreakers,[]);
  const applicants=await select(`SELECT DISTINCT a.id,a.application_no FROM admission_applications a JOIN admission_application_preferences ap ON ap.application_id=a.id
    WHERE a.cycle_id=:cycleId AND ap.cycle_program_id=:cycleProgramId AND ap.quota_type_id=:quotaTypeId AND a.status='eligible' ORDER BY a.application_no`,{cycleId:setting.cycleId,cycleProgramId,quotaTypeId});
  const ranked=[];
  for(const applicant of applicants){
    const quals=await select('SELECT level,percent FROM admission_application_qualifications WHERE application_id=:id',{id:applicant.id},['percent']);
    const tests=await select(`SELECT tc.marks FROM admission_test_candidates tc JOIN admission_test_sessions s ON s.id=tc.session_id WHERE tc.application_id=:id AND s.cycle_id=:cycleId AND tc.status='results_published' ORDER BY s.starts_at DESC LIMIT 1`,{id:applicant.id,cycleId:setting.cycleId},['marks']);
    const interviews=await select('SELECT score FROM admission_interviews WHERE application_id=:id AND status=\'scored\' ORDER BY scheduled_at DESC LIMIT 1',{id:applicant.id},['score']);
    const components={matric:Number(quals.find((q)=>['matric','o_level'].includes(q.level))?.percent??0),intermediate:Number(quals.find((q)=>['intermediate','a_level'].includes(q.level))?.percent??0),bachelor:Number(quals.find((q)=>['bachelor','master'].includes(q.level))?.percent??0),test:Number(tests[0]?.marks??0),interview:Number(interviews[0]?.score??0)};
    const weighted=Object.entries(weights).reduce((sum,[key,weight])=>sum+(components[key]??0)*Number(weight)/100,0);
    const tie= tieBreakers.map((key)=>components[key]??0);
    ranked.push({applicationId:applicant.id,applicationNo:applicant.applicationNo,aggregate:Math.round(weighted*1000)/1000,components,tie});
  }
  ranked.sort((a,b)=>{
    if(b.aggregate!==a.aggregate)return b.aggregate-a.aggregate;
    for(let i=0;i<Math.max(a.tie.length,b.tie.length);i++){const difference=(b.tie[i]??0)-(a.tie[i]??0);if(difference)return difference;}
    return a.applicationNo.localeCompare(b.applicationNo);
  });
  const runNoRow=await selectOne('SELECT COALESCE(MAX(run_no),0) AS run_no FROM merit_runs WHERE cycle_program_id=:cycleProgramId AND quota_type_id=:quotaTypeId',{cycleProgramId,quotaTypeId},['runNo']);
  const tx=await sequelize.transaction();
  let runId;
  try{
    runId=await insertRow('merit_runs',{cycleProgramId,quotaTypeId,runNo:Number(runNoRow.runNo)+1,formulaSnapshot:{formulaId:setting.meritFormulaId,weights,tieBreakers},status:'draft'},tx);
    for(let index=0;index<ranked.length;index++)await insertRow('merit_list_entries',{meritRunId:runId,applicationId:ranked[index].applicationId,aggregate:ranked[index].aggregate,components:ranked[index].components,position:index+1,decision:index<seats?'offer':index<seats*2?'waitlist':'none'},tx);
    await tx.commit();
  }catch(error){await tx.rollback();throw error;}
  await audit({userId:actor.userId,action:'run',entityType:'merit_run',entityId:runId,after:{cycleProgramId,quotaTypeId,entryCount:ranked.length},context:actor.context});
  return getMeritRun(runId);
}

export async function publishMeritRun(id,actor) {
  const run=await selectOne('SELECT id,status FROM merit_runs WHERE id=:id',{id});
  if(!run)throw notFound('Merit run not found');
  if(run.status!=='draft')throw conflict('Only a draft merit run can be published.');
  const count=await selectOne('SELECT COUNT(*) AS total FROM merit_list_entries WHERE merit_run_id=:id',{id},['total']);
  if(!count.total)throw conflict('Run merit before publishing this list.');
  await sequelize.query("UPDATE merit_runs SET status='published',published_at=NOW(3) WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE});
  await audit({userId:actor.userId,action:'publish',entityType:'merit_run',entityId:id,before:{status:run.status},after:{status:'published'},context:actor.context});
  return getMeritRun(id);
}

export async function listOffers({status,cycleId}={}) {
  const clauses=[];if(status)clauses.push('o.status=:status');if(cycleId)clauses.push('c.id=:cycleId');
  const filter=clauses.length?`WHERE ${clauses.join(' AND ')}`:'';
  return select(`SELECT o.id,o.public_id,o.offer_no,o.application_id,o.cycle_program_id,o.quota_type_id,o.expires_at,o.status,o.version,a.application_no,a.fee_status,a.cycle_id,c.code AS cycle_code,
    COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name,p.code AS program_code,p.name AS program_name,qt.name AS quota_name,
    (SELECT COUNT(*) FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=a.id AND t.is_mandatory=1 AND d.status='verified') AS verified_required_documents
    FROM admission_offers o JOIN admission_applications a ON a.id=o.application_id JOIN admission_cycles c ON c.id=a.cycle_id JOIN admission_cycle_programs cp ON cp.id=o.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=o.quota_type_id ${filter} ORDER BY o.id DESC`,{status,cycleId},['verifiedRequiredDocuments']);
}

export async function issueOffers({meritRunId,expiresAt},actor) {
  const run=await selectOne(`SELECT mr.id,mr.status,mr.cycle_program_id,mr.quota_type_id,c.code AS cycle_code FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN admission_cycles c ON c.id=cp.cycle_id WHERE mr.id=:meritRunId`,{meritRunId});
  if(!run)throw notFound('Merit run not found');
  if(run.status!=='published')throw conflict('Publish the merit list before issuing offers.');
  const entries=await select(`SELECT e.id AS merit_entry_id,e.application_id FROM merit_list_entries e LEFT JOIN admission_offers o ON o.merit_entry_id=e.id WHERE e.merit_run_id=:meritRunId AND e.decision='offer' AND o.id IS NULL ORDER BY e.position`,{meritRunId});
  const tx=await sequelize.transaction();const ids=[];
  try{
    for(const entry of entries){
      const offerId=await insertRow('admission_offers',{publicId:randomPublicId(),offerNo:`TEMP-${randomPublicId().slice(0,8)}`,applicationId:entry.applicationId,cycleProgramId:run.cycleProgramId,quotaTypeId:run.quotaTypeId,meritEntryId:entry.meritEntryId,expiresAt,status:'issued'},tx);
      const offerNo=`O-${run.cycleCode}-${String(offerId).padStart(6,'0')}`;
      await sequelize.query('UPDATE admission_offers SET offer_no=:offerNo WHERE id=:offerId',{replacements:{offerNo,offerId},type:QueryTypes.BULKUPDATE,transaction:tx});
      await insertRow('admission_seat_ledger',{cycleProgramId:run.cycleProgramId,quotaTypeId:run.quotaTypeId,offerId,movement:'hold'},tx);
      await sequelize.query("UPDATE admission_applications SET status='offered',version=version+1 WHERE id=:applicationId",{replacements:{applicationId:entry.applicationId},type:QueryTypes.BULKUPDATE,transaction:tx});
      ids.push(offerId);
    }
    await tx.commit();
  }catch(error){await tx.rollback();throw error;}
  await audit({userId:actor.userId,action:'issue',entityType:'admission_offer',after:{meritRunId,offerIds:ids},context:actor.context});
  return listOffers({});
}

function randomPublicId(){return randomUUID().replaceAll('-','').slice(0,26).toUpperCase();}

export async function updateOffer(id,action,{expiresAt,reason},actor) {
  const offer=await selectOne(`SELECT o.*,a.status AS application_status,a.fee_status,a.personal,a.guardian,a.applicant_account_id,c.intake_term_id,cp.program_id FROM admission_offers o JOIN admission_applications a ON a.id=o.application_id JOIN admission_cycles c ON c.id=a.cycle_id JOIN admission_cycle_programs cp ON cp.id=o.cycle_program_id WHERE o.id=:id`,{id});
  if(!offer)throw notFound('Offer not found');
  if(action==='extend'){
    if(!['issued','accepted'].includes(offer.status))throw conflict('Only a live offer can have its expiry extended.');
    await sequelize.query('UPDATE admission_offers SET expires_at=:expiresAt,version=version+1 WHERE id=:id',{replacements:{id,expiresAt},type:QueryTypes.BULKUPDATE});
  }else if(action==='revoke'){
    if(!['issued','accepted'].includes(offer.status))throw conflict('This offer can no longer be revoked.');
    await sequelize.query("UPDATE admission_offers SET status='revoked',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE});
    await sequelize.query("UPDATE admission_seat_ledger SET movement='release' WHERE offer_id=:id AND movement='hold'",{replacements:{id},type:QueryTypes.BULKUPDATE});
  }else if(action==='accept'||action==='decline'){
    if(offer.status!=='issued')throw conflict('Only an offer that is still open can be accepted or declined.');
    if(action==='accept'){
      if(offer.expiresAt&&new Date(offer.expiresAt)<new Date())throw conflict('This offer has expired. Extend the expiry before recording an acceptance.');
      await sequelize.query("UPDATE admission_offers SET status='accepted',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_applications SET status='offer_accepted',version=version+1 WHERE id=:applicationId",{replacements:{applicationId:offer.applicationId},type:QueryTypes.BULKUPDATE});
    }else{
      await sequelize.query("UPDATE admission_offers SET status='declined',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_applications SET status='offer_declined',version=version+1 WHERE id=:applicationId",{replacements:{applicationId:offer.applicationId},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_seat_ledger SET movement='release' WHERE offer_id=:id AND movement='hold'",{replacements:{id},type:QueryTypes.BULKUPDATE});
    }
  }else if(action==='confirm-enrollment'){
    if(!['accepted','fee_paid'].includes(offer.status)||offer.feeStatus!=='paid')throw conflict('Confirm enrollment after the applicant accepts and Finance marks the admission fee paid.');
    const documents=await selectOne(`SELECT COUNT(*) AS total FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=:applicationId AND t.is_mandatory=1 AND d.status<>'verified'`,{applicationId:offer.applicationId},['total']);
    if(documents.total)throw conflict('Verify all required application documents before enrollment.');
    const [cycle] = await sequelize.query('SELECT personal,guardian FROM admission_applications WHERE id=:id',{replacements:{id:offer.applicationId},type:QueryTypes.SELECT});
    const personal=json(cycle.personal,{}),guardian=json(cycle.guardian,{});
    const batch=await selectOne('SELECT id FROM batches WHERE program_id=:programId AND intake_term_id=:termId AND status IN (\'active\',\'planned\') ORDER BY id DESC LIMIT 1',{programId:offer.programId,termId:offer.intakeTermId});
    const existing=await selectOne('SELECT id FROM admission_enrollment_handoffs WHERE application_id=:applicationId',{applicationId:offer.applicationId});
    const tx=await sequelize.transaction();
    try{
      let handoffId=existing?.id;
      if(!existing)handoffId=await insertRow('admission_enrollment_handoffs',{applicationId:offer.applicationId,applicantAccountId:offer.applicantAccountId,programId:offer.programId,admissionTermId:offer.intakeTermId,batchId:batch?.id??null,fullName:personal.fullName??personal.name??'Applicant',fatherName:personal.fatherName??guardian.name??null,personalSnapshot:{...personal,guardian}},tx);
      await provisionEnrollment(handoffId,tx);
      await sequelize.query("UPDATE admission_offers SET status='enrolled',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE,transaction:tx});
      await sequelize.query("UPDATE admission_applications SET status='enrolled',decision_at=NOW(3),version=version+1 WHERE id=:applicationId",{replacements:{applicationId:offer.applicationId},type:QueryTypes.BULKUPDATE,transaction:tx});
      if(!existing)await insertRow('admission_seat_ledger',{cycleProgramId:offer.cycleProgramId,quotaTypeId:offer.quotaTypeId,offerId:id,movement:'confirm'},tx);
      await tx.commit();
    }catch(error){await tx.rollback();throw error;}
  }else throw invalid('action','Unsupported offer action.');
  await audit({userId:actor.userId,action,entityType:'admission_offer',entityId:id,before:{status:offer.status},after:{status:action,reason,expiresAt},context:actor.context});
  return listOffers({});
}

export async function seatLedger(cycleProgramId) {
  const rows=await select(`SELECT cp.id,cp.total_seats,p.code AS program_code,p.name AS program_name,qt.id AS quota_type_id,qt.code AS quota_code,qt.name AS quota_name,COALESCE(q.seats,cp.total_seats) AS seats,
    SUM(l.movement='hold') AS held,SUM(l.movement='confirm') AS confirmed
    FROM admission_cycle_programs cp JOIN programs p ON p.id=cp.program_id JOIN quota_types qt LEFT JOIN admission_seat_quotas q ON q.cycle_program_id=cp.id AND q.quota_type_id=qt.id LEFT JOIN admission_seat_ledger l ON l.cycle_program_id=cp.id AND l.quota_type_id=qt.id
    WHERE cp.id=:cycleProgramId AND qt.status='active' GROUP BY cp.id,p.code,p.name,qt.id,qt.code,qt.name,q.seats`,{cycleProgramId},['totalSeats','quotaTypeId','seats','held','confirmed']);
  if(!rows.length)throw notFound('Programme cycle not found');
  return rows.map((item)=>({...item,available:Math.max(0,item.seats-item.held-item.confirmed)}));
}

export async function listGrievances({status}={}) {
  const rows=await select(`SELECT g.id,g.application_id,g.category,g.description,g.status,g.response,g.internal_note,g.resolved_by,g.resolved_at,g.version,g.created_at,a.application_no,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name
    FROM admission_grievances g JOIN admission_applications a ON a.id=g.application_id ${status?'WHERE g.status=:status':''} ORDER BY FIELD(g.status,'open','in_review','resolved'),g.created_at`,{status});
  return rows;
}

export async function respondGrievance(id,{response,internalNote,resolve,version},actor) {
  const grievance=await selectOne('SELECT id,status,version FROM admission_grievances WHERE id=:id',{id});
  if(!grievance)throw notFound('Grievance not found');
  const status=resolve?'resolved':'in_review';
  const affected=await sequelize.query('UPDATE admission_grievances SET response=:response,internal_note=:internalNote,status=:status,resolved_by=:userId,resolved_at=:resolvedAt,version=version+1 WHERE id=:id AND version=:version',{replacements:{id,version,response:response??null,internalNote:internalNote??null,status,userId:resolve?actor.userId:null,resolvedAt:resolve?new Date():null},type:QueryTypes.BULKUPDATE});
  if(!affected)throw new AppError(409,'VERSION_CONFLICT','This grievance changed elsewhere. Reload and try again.');
  await audit({userId:actor.userId,action:resolve?'resolve':'respond',entityType:'admission_grievance',entityId:id,before:{status:grievance.status},after:{status,response,internalNote},context:actor.context});
  return listGrievances({});
}
