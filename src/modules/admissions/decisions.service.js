import { QueryTypes } from 'sequelize';
import { randomUUID } from 'node:crypto';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';
import { provisionEnrollment } from '../students/index.js';
import { createChallan } from './fees.service.js';
import { syncAdmissionInvoices } from '../finance/index.js';

const conflict=(message)=>new AppError(409,'INVALID_STATE',message);
const invalid=(path,message)=>new AppError(422,'VALIDATION_FAILED','Please correct the highlighted fields',[{path,message}]);

export async function listMeritRuns({cycleId}={}) {
  return select(`SELECT mr.id,mr.cycle_program_id,mr.quota_type_id,mr.run_no,mr.formula_snapshot,mr.status,mr.published_at,cp.cycle_id,c.code AS cycle_code,p.code AS program_code,p.name AS program_name,qt.code AS quota_code,qt.name AS quota_name,
    (SELECT COUNT(*) FROM merit_list_entries e WHERE e.merit_run_id=mr.id) AS entry_count
    FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN admission_cycles c ON c.id=cp.cycle_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=mr.quota_type_id ${cycleId?'WHERE cp.cycle_id=:cycleId':''} ORDER BY mr.id DESC`,{cycleId},['entryCount']);
}

/** AD10: seats a quota still has — allocated quota seats (or the programme total) minus seats held by live offers and confirmed enrollments. */
async function quotaSeats(cycleProgramId,quotaTypeId){
  const row=await selectOne(`SELECT COALESCE(q.seats,cp.total_seats) AS seats,
    (SELECT COUNT(*) FROM admission_seat_ledger l WHERE l.cycle_program_id=cp.id AND l.quota_type_id=:quotaTypeId AND l.movement='hold') AS held,
    (SELECT COUNT(*) FROM admission_seat_ledger l WHERE l.cycle_program_id=cp.id AND l.quota_type_id=:quotaTypeId AND l.movement='confirm') AS confirmed
    FROM admission_cycle_programs cp LEFT JOIN admission_seat_quotas q ON q.cycle_program_id=cp.id AND q.quota_type_id=:quotaTypeId WHERE cp.id=:cycleProgramId`,{cycleProgramId,quotaTypeId},['seats','held','confirmed']);
  const seats=row?.seats??0,held=row?.held??0,confirmed=row?.confirmed??0;
  return {seats,held,confirmed,free:Math.max(0,seats-held-confirmed)};
}

export async function getMeritRun(id) {
  const run=await selectOne(`SELECT mr.*,cp.cycle_id,c.code AS cycle_code,c.name AS cycle_name,p.code AS program_code,p.name AS program_name,qt.name AS quota_name FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN admission_cycles c ON c.id=cp.cycle_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=mr.quota_type_id WHERE mr.id=:id`,{id});
  if(!run)throw notFound('Merit run not found');
  run.formulaSnapshot=json(run.formulaSnapshot,{});
  run.seats=await quotaSeats(run.cycleProgramId,run.quotaTypeId);
  run.label=`Merit list ${run.runNo}`;
  run.entries=await select(`SELECT e.id,e.application_id,e.aggregate,e.components,e.position,e.decision,a.application_no,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name
    FROM merit_list_entries e JOIN admission_applications a ON a.id=e.application_id WHERE e.merit_run_id=:id ORDER BY e.position`,{id},['aggregate']);
  for(const entry of run.entries)entry.components=json(entry.components,{});
  return run;
}

/** AD9: applicants who still wait for the result of a choice they put above this one (no published list without an offer, and seats left). */
async function waitingForHigherChoice(applicationIds,{cycleProgramId,quotaTypeId}){
  if(!applicationIds.length)return new Set();
  const higher=await select(`SELECT h.application_id,h.cycle_program_id,h.quota_type_id,EXISTS (SELECT 1 FROM merit_list_entries e JOIN merit_runs r ON r.id=e.merit_run_id
      WHERE e.application_id=h.application_id AND r.cycle_program_id=h.cycle_program_id AND r.quota_type_id=h.quota_type_id AND r.status='published' AND e.decision<>'offer') AS passed_over
    FROM admission_application_preferences h JOIN admission_application_preferences mine ON mine.application_id=h.application_id AND mine.cycle_program_id=:cycleProgramId AND mine.quota_type_id=:quotaTypeId
    WHERE h.application_id IN (:applicationIds) AND h.preference_order<mine.preference_order`,{applicationIds,cycleProgramId,quotaTypeId},['passedOver']);
  const free=new Map();const waiting=new Set();
  for(const row of higher){
    if(row.passedOver)continue;
    const key=`${row.cycleProgramId}-${row.quotaTypeId}`;
    if(!free.has(key))free.set(key,(await quotaSeats(row.cycleProgramId,row.quotaTypeId)).free);
    if(free.get(key)>0)waiting.add(Number(row.applicationId));
  }
  return waiting;
}

export async function runMerit({cycleProgramId,quotaTypeId},actor) {
  const setting=await selectOne(`SELECT cp.id,cp.cycle_id,cp.program_id,cp.total_seats,cp.merit_formula_id,cp.requires_test,cp.requires_interview,c.code AS cycle_code,c.intake_term_id,p.code AS program_code,mf.weights,mf.tie_breakers
    FROM admission_cycle_programs cp JOIN admission_cycles c ON c.id=cp.cycle_id JOIN programs p ON p.id=cp.program_id LEFT JOIN merit_formulas mf ON mf.id=cp.merit_formula_id WHERE cp.id=:cycleProgramId AND c.status IN ('open','closed')`,{cycleProgramId});
  if(!setting)throw invalid('cycleProgramId','Choose a programme in an open or closed admission cycle.');
  if(!setting.meritFormulaId||!setting.weights)throw invalid('meritFormulaId','Assign a merit formula to this programme in cycle setup.');
  const quota=await selectOne('SELECT id,code,name FROM quota_types WHERE id=:quotaTypeId AND status=\'active\'',{quotaTypeId});
  if(!quota)throw invalid('quotaTypeId','Choose an active quota.');
  if(await selectOne("SELECT id FROM merit_runs WHERE cycle_program_id=:cycleProgramId AND quota_type_id=:quotaTypeId AND status='draft'",{cycleProgramId,quotaTypeId}))throw conflict('Publish or review the existing draft merit list for this programme and quota first.');
  const seats=(await quotaSeats(cycleProgramId,quotaTypeId)).free;
  if(!seats)throw conflict('Every seat in this quota is already held or confirmed. Wait for declines or expiries before the next merit list.');
  const weights=json(setting.weights,{}),tieBreakers=json(setting.tieBreakers,[]);
  const applicants=await select(`SELECT DISTINCT a.id,a.application_no FROM admission_applications a JOIN admission_application_preferences ap ON ap.application_id=a.id
    WHERE a.cycle_id=:cycleId AND ap.cycle_program_id=:cycleProgramId AND ap.quota_type_id=:quotaTypeId AND a.status='eligible' ORDER BY a.application_no`,{cycleId:setting.cycleId,cycleProgramId,quotaTypeId});
  const waiting=await waitingForHigherChoice(applicants.map((row)=>row.id),{cycleProgramId,quotaTypeId});
  const ranked=[];
  for(const applicant of applicants){
    if(waiting.has(Number(applicant.id)))continue;
    const quals=await select('SELECT level,percent FROM admission_application_qualifications WHERE application_id=:id',{id:applicant.id},['percent']);
    const tests=await select(`SELECT tc.marks FROM admission_test_candidates tc JOIN admission_test_sessions s ON s.id=tc.session_id WHERE tc.application_id=:id AND s.cycle_id=:cycleId AND tc.status='results_published' AND tc.attendance='present' ORDER BY s.starts_at DESC LIMIT 1`,{id:applicant.id,cycleId:setting.cycleId},['marks']);
    const interviews=await select('SELECT score FROM admission_interviews WHERE application_id=:id AND status=\'scored\' ORDER BY scheduled_at DESC LIMIT 1',{id:applicant.id},['score']);
    // AD9: programmes with a test rank only applicants whose test result is published; with an interview, only scored ones.
    if(setting.requiresTest&&!tests.length)continue;
    if(setting.requiresInterview&&!interviews.length)continue;
    const components={matric:Number(quals.find((q)=>['matric','o_level'].includes(q.level))?.percent??0),intermediate:Number(quals.find((q)=>['intermediate','a_level'].includes(q.level))?.percent??0),bachelor:Number(quals.find((q)=>['bachelor','master'].includes(q.level))?.percent??0),test:Number(tests[0]?.marks??0),interview:Number(interviews[0]?.score??0)};
    const weighted=Object.entries(weights).reduce((sum,[key,weight])=>sum+(components[key]??0)*Number(weight)/100,0);
    const tie= tieBreakers.map((key)=>components[key]??0);
    ranked.push({applicationId:applicant.id,applicationNo:applicant.applicationNo,aggregate:Math.round(weighted*1000)/1000,components,tie});
  }
  if(!ranked.length)throw conflict(setting.requiresTest||setting.requiresInterview?'No eligible applicant is ready for this list. Publish the test results (and score the interviews) first; applicants with a higher choice wait for the list of that choice.':'No eligible applicant is waiting for this programme and quota.');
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

/** AD12: offers still `issued` after their expiry become `expired`; the held seat and the unpaid voucher are released. */
export async function expireOverdueOffers(){
  const overdue=await select("SELECT id,application_id FROM admission_offers WHERE status='issued' AND expires_at < NOW(3)");
  for(const offer of overdue){
    await sequelize.transaction(async(transaction)=>{
      await sequelize.query("UPDATE admission_offers SET status='expired',version=version+1 WHERE id=:id AND status='issued'",{replacements:{id:offer.id},transaction});
      await sequelize.query("UPDATE admission_seat_ledger SET movement='release' WHERE offer_id=:id AND movement='hold'",{replacements:{id:offer.id},transaction});
      await sequelize.query("UPDATE admission_fee_challans SET status='void',version=version+1 WHERE offer_id=:id AND status='unpaid'",{replacements:{id:offer.id},transaction});
    await syncAdmissionInvoices(transaction);
      await sequelize.query("UPDATE admission_applications SET status='offer_expired',version=version+1 WHERE id=:applicationId AND status='offered'",{replacements:{applicationId:offer.applicationId},transaction});
      await insertRow('admission_application_events',{applicationId:offer.applicationId,fromStatus:'offered',toStatus:'offer_expired',isPublic:1,note:'The offer expired without a response; the seat moved to the next merit list.'},transaction);
    });
  }
  return overdue.length;
}

export async function listOffers({status,cycleId}={}) {
  await expireOverdueOffers();
  const clauses=[];if(status)clauses.push('o.status=:status');if(cycleId)clauses.push('c.id=:cycleId');
  const filter=clauses.length?`WHERE ${clauses.join(' AND ')}`:'';
  return select(`SELECT o.id,o.public_id,o.offer_no,o.application_id,o.cycle_program_id,o.quota_type_id,o.expires_at,o.status,o.version,a.application_no,a.fee_status,a.cycle_id,c.code AS cycle_code,
    COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name,p.code AS program_code,p.name AS program_name,qt.name AS quota_name,
    (SELECT COUNT(*) FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=a.id AND t.is_mandatory=1 AND d.status='verified') AS verified_required_documents,
    (SELECT COUNT(*) FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=a.id AND t.is_mandatory=1) AS required_documents,
    ch.id AS challan_id,ch.challan_no,ch.amount AS challan_amount,ch.status AS challan_status,ch.due_on AS challan_due_on,
    (SELECT b.code FROM batches b JOIN admission_cycles cy ON cy.id=a.cycle_id WHERE b.program_id=cp.program_id AND b.intake_term_id=cy.intake_term_id AND b.status IN ('active','planned') ORDER BY b.id DESC LIMIT 1) AS intake_batch_code,
    (SELECT s.registration_no FROM students s WHERE s.application_id=a.id LIMIT 1) AS registration_no
    FROM admission_offers o JOIN admission_applications a ON a.id=o.application_id JOIN admission_cycles c ON c.id=a.cycle_id JOIN admission_cycle_programs cp ON cp.id=o.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=o.quota_type_id LEFT JOIN admission_fee_challans ch ON ch.offer_id=o.id AND ch.kind='admission' AND ch.status<>'void' ${filter} ORDER BY o.id DESC`,{status,cycleId},['verifiedRequiredDocuments','requiredDocuments','challanAmount']);
}

export async function issueOffers({meritRunId,expiresAt},actor) {
  if(new Date(expiresAt)<=new Date())throw invalid('expiresAt','Choose an offer expiry in the future.');
  const run=await selectOne(`SELECT mr.id,mr.status,mr.cycle_program_id,mr.quota_type_id,c.code AS cycle_code,c.admission_fee FROM merit_runs mr JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN admission_cycles c ON c.id=cp.cycle_id WHERE mr.id=:meritRunId`,{meritRunId});
  if(!run)throw notFound('Merit run not found');
  if(run.status!=='published')throw conflict('Publish the merit list before issuing offers.');
  const entries=await select(`SELECT e.id AS merit_entry_id,e.application_id FROM merit_list_entries e JOIN admission_applications a ON a.id=e.application_id LEFT JOIN admission_offers o ON o.merit_entry_id=e.id WHERE e.merit_run_id=:meritRunId AND e.decision='offer' AND o.id IS NULL AND a.status='eligible' ORDER BY e.position`,{meritRunId});
  if(!entries.length)throw conflict('Every applicant above the cut-off already has an offer or has left the pool.');
  const tx=await sequelize.transaction();const ids=[];
  try{
    for(const entry of entries){
      const offerId=await insertRow('admission_offers',{publicId:randomPublicId(),offerNo:`TEMP-${randomPublicId().slice(0,8)}`,applicationId:entry.applicationId,cycleProgramId:run.cycleProgramId,quotaTypeId:run.quotaTypeId,meritEntryId:entry.meritEntryId,expiresAt,status:'issued'},tx);
      const offerNo=`O-${run.cycleCode}-${String(offerId).padStart(6,'0')}`;
      await sequelize.query('UPDATE admission_offers SET offer_no=:offerNo WHERE id=:offerId',{replacements:{offerNo,offerId},type:QueryTypes.BULKUPDATE,transaction:tx});
      await insertRow('admission_seat_ledger',{cycleProgramId:run.cycleProgramId,quotaTypeId:run.quotaTypeId,offerId,movement:'hold'},tx);
      // AD11: the admission-fee voucher goes only to applicants on a published list.
      await createChallan({applicationId:entry.applicationId,offerId,kind:'admission',amount:run.admissionFee??0,dueOn:expiresAt,cycleCode:run.cycleCode},tx);
      await insertRow('admission_application_events',{applicationId:entry.applicationId,fromStatus:'eligible',toStatus:'offered',actorUserId:actor.userId,isPublic:1,note:`Offer ${offerNo} issued — admission fee challan generated, respond before ${new Date(expiresAt).toISOString().slice(0,10)}.`},tx);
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
    if(new Date(expiresAt)<=new Date())throw invalid('expiresAt','Choose a new expiry in the future.');
    await sequelize.query('UPDATE admission_offers SET expires_at=:expiresAt,version=version+1 WHERE id=:id',{replacements:{id,expiresAt},type:QueryTypes.BULKUPDATE});
    await sequelize.query("UPDATE admission_fee_challans SET due_on=:dueOn,version=version+1 WHERE offer_id=:id AND status='unpaid'",{replacements:{id,dueOn:new Date(expiresAt).toISOString().slice(0,10)},type:QueryTypes.BULKUPDATE});
    await syncAdmissionInvoices();
  }else if(action==='revoke'){
    if(!['issued','accepted','fee_paid'].includes(offer.status))throw conflict('This offer can no longer be revoked.');
    await sequelize.query("UPDATE admission_offers SET status='revoked',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE});
    await sequelize.query("UPDATE admission_fee_challans SET status='void',version=version+1 WHERE offer_id=:id AND status='unpaid'",{replacements:{id},type:QueryTypes.BULKUPDATE});
    await syncAdmissionInvoices();
    await insertRow('admission_application_events',{applicationId:offer.applicationId,fromStatus:offer.applicationStatus,toStatus:null,actorUserId:actor.userId,isPublic:1,note:`Offer ${offer.offerNo} was withdrawn by the admissions office.${reason?` ${reason}`:''}`});
    await sequelize.query("UPDATE admission_seat_ledger SET movement='release' WHERE offer_id=:id AND movement='hold'",{replacements:{id},type:QueryTypes.BULKUPDATE});
  }else if(action==='accept'||action==='decline'){
    if(offer.status!=='issued')throw conflict('Only an offer that is still open can be accepted or declined.');
    if(action==='accept'){
      if(offer.expiresAt&&new Date(offer.expiresAt)<new Date())throw conflict('This offer has expired. Extend the expiry before recording an acceptance.');
      const paid=await selectOne("SELECT id FROM admission_fee_challans WHERE offer_id=:id AND kind='admission' AND status='paid'",{id});
      await sequelize.query("UPDATE admission_offers SET status=:status,version=version+1 WHERE id=:id",{replacements:{id,status:paid?'fee_paid':'accepted'},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_applications SET status='offer_accepted',version=version+1 WHERE id=:applicationId",{replacements:{applicationId:offer.applicationId},type:QueryTypes.BULKUPDATE});
    }else{
      await sequelize.query("UPDATE admission_offers SET status='declined',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_applications SET status='offer_declined',version=version+1 WHERE id=:applicationId",{replacements:{applicationId:offer.applicationId},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_seat_ledger SET movement='release' WHERE offer_id=:id AND movement='hold'",{replacements:{id},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_fee_challans SET status='void',version=version+1 WHERE offer_id=:id AND status='unpaid'",{replacements:{id},type:QueryTypes.BULKUPDATE});
      await syncAdmissionInvoices();
    }
    await insertRow('admission_application_events',{applicationId:offer.applicationId,fromStatus:'offered',toStatus:action==='accept'?'offer_accepted':'offer_declined',actorUserId:actor.userId,isPublic:1,note:reason||(action==='accept'?'Offer accepted.':'Offer declined.')});
  }else if(action==='confirm-enrollment'){
    if(offer.status!=='fee_paid')throw conflict('Confirm enrollment after the applicant accepts the offer and the admission-fee challan is paid.');
    const documents=await selectOne(`SELECT COUNT(*) AS total FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=:applicationId AND t.is_mandatory=1 AND d.status<>'verified'`,{applicationId:offer.applicationId},['total']);
    if(documents.total)throw conflict('Verify all required application documents before enrollment.');
    const [cycle] = await sequelize.query('SELECT personal,guardian FROM admission_applications WHERE id=:id',{replacements:{id:offer.applicationId},type:QueryTypes.SELECT});
    const personal=json(cycle.personal,{}),guardian=json(cycle.guardian,{});
    const batch=await selectOne('SELECT id FROM batches WHERE program_id=:programId AND intake_term_id=:termId AND status IN (\'active\',\'planned\') ORDER BY id DESC LIMIT 1',{programId:offer.programId,termId:offer.intakeTermId});
    // AD2/AD13: Academic must have the intake batch before Admissions hands the student over.
    if(!batch)throw conflict('No intake batch exists for this programme and intake term. Create it in Academics → Term planning → Batches first.');
    const existing=await selectOne('SELECT id FROM admission_enrollment_handoffs WHERE application_id=:applicationId',{applicationId:offer.applicationId});
    const tx=await sequelize.transaction();
    try{
      let handoffId=existing?.id;
      if(!existing)handoffId=await insertRow('admission_enrollment_handoffs',{applicationId:offer.applicationId,applicantAccountId:offer.applicantAccountId,programId:offer.programId,admissionTermId:offer.intakeTermId,batchId:batch?.id??null,fullName:personal.fullName??personal.name??'Applicant',fatherName:personal.fatherName??guardian.name??null,personalSnapshot:{...personal,guardian}},tx);
      await provisionEnrollment(handoffId,tx);
      await sequelize.query("UPDATE admission_offers SET status='enrolled',version=version+1 WHERE id=:id",{replacements:{id},type:QueryTypes.BULKUPDATE,transaction:tx});
      await sequelize.query("UPDATE admission_applications SET status='enrolled',decision_at=NOW(3),version=version+1 WHERE id=:applicationId",{replacements:{applicationId:offer.applicationId},type:QueryTypes.BULKUPDATE,transaction:tx});
      // The held seat becomes a confirmed seat (one ledger row per offer, never counted twice).
      const converted=await sequelize.query("UPDATE admission_seat_ledger SET movement='confirm' WHERE offer_id=:id AND movement='hold'",{replacements:{id},type:QueryTypes.BULKUPDATE,transaction:tx});
      if(!converted&&!existing)await insertRow('admission_seat_ledger',{cycleProgramId:offer.cycleProgramId,quotaTypeId:offer.quotaTypeId,offerId:id,movement:'confirm'},tx);
      await insertRow('admission_application_events',{applicationId:offer.applicationId,fromStatus:offer.applicationStatus,toStatus:'enrolled',actorUserId:actor.userId,isPublic:1,note:'Enrollment confirmed — the student record and portal login were created.'},tx);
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
