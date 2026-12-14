import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalidState = (message) => new AppError(409,'INVALID_STATE',message);
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

export async function listApplications({ search, filters, orderBy, limit, offset }) {
  const clauses=[];
  if(search) clauses.push('(a.application_no LIKE :search OR JSON_UNQUOTE(JSON_EXTRACT(a.personal,\'$.fullName\')) LIKE :search OR JSON_UNQUOTE(JSON_EXTRACT(a.personal,\'$.name\')) LIKE :search)');
  if(filters.cycleId) clauses.push('a.cycle_id=:cycleId');
  if(filters.status) clauses.push('a.status=:status');
  if(filters.program) clauses.push('first_program.code=:program');
  if(filters.quotaId) clauses.push('first_pref.quota_type_id=:quotaId');
  if(filters.feeStatus) clauses.push('a.fee_status=:feeStatus');
  if(filters.international !== undefined) clauses.push('a.is_international=:international');
  if(filters.from) clauses.push('DATE(a.submitted_at)>=:from');
  if(filters.to) clauses.push('DATE(a.submitted_at)<=:to');
  const replacements={search:`%${search}%`,...filters,limit,offset};
  const base=`FROM admission_applications a JOIN admission_cycles c ON c.id=a.cycle_id
    LEFT JOIN admission_application_preferences first_pref ON first_pref.application_id=a.id AND first_pref.preference_order=1
    LEFT JOIN admission_cycle_programs first_cp ON first_cp.id=first_pref.cycle_program_id LEFT JOIN programs first_program ON first_program.id=first_cp.program_id`;
  const rows=await select(`SELECT a.id,a.public_id,a.application_no,a.cycle_id,a.status,a.fee_status,a.is_international,a.submitted_at,a.version,c.code AS cycle_code,
      COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name,
      JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.cnic')) AS cnic,
      first_program.code AS first_program_code,first_program.name AS first_program_name,first_pref.quota_type_id,qt.name AS quota_name,
      (SELECT COUNT(*) FROM admission_application_documents d WHERE d.application_id=a.id AND d.status='verified') AS verified_documents,
      (SELECT COUNT(*) FROM admission_application_documents d WHERE d.application_id=a.id) AS total_documents
    ${base} LEFT JOIN quota_types qt ON qt.id=first_pref.quota_type_id ${where(clauses)} ORDER BY ${orderBy},a.id DESC LIMIT :limit OFFSET :offset`,replacements,['isInternational','verifiedDocuments','totalDocuments']);
  const {total}=await selectOne(`SELECT COUNT(*) AS total ${base} ${where(clauses)}`,replacements,['total']);
  return {rows,count:total};
}

export async function getApplication(id) {
  const application=await selectOne(`SELECT a.id,a.public_id,a.application_no,a.applicant_account_id,a.cycle_id,a.personal,a.guardian,a.is_international,a.fee_status,a.fee_reference,a.status,a.submitted_at,a.decision_at,a.version,c.code AS cycle_code,c.name AS cycle_name,c.status AS cycle_status,c.closes_at
    FROM admission_applications a JOIN admission_cycles c ON c.id=a.cycle_id WHERE a.id=:id`,{id},['isInternational']);
  if(!application) throw notFound('Application not found');
  application.personal=json(application.personal,{});application.guardian=json(application.guardian,{});
  application.qualifications=await select('SELECT id,level,board_university,institution,passing_year,roll_no,total_marks,obtained_marks,percent,subjects FROM admission_application_qualifications WHERE application_id=:id ORDER BY passing_year',{id},['totalMarks','obtainedMarks','percent']);
  for(const row of application.qualifications) row.subjects=json(row.subjects,[]);
  application.preferences=await select(`SELECT ap.id,ap.preference_order,ap.status,ap.quota_type_id,qt.code AS quota_code,qt.name AS quota_name,p.code AS program_code,p.name AS program_name,cp.total_seats,ers.name AS eligibility_rule_set_name,mf.name AS merit_formula_name
    FROM admission_application_preferences ap JOIN admission_cycle_programs cp ON cp.id=ap.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=ap.quota_type_id LEFT JOIN eligibility_rule_sets ers ON ers.id=cp.eligibility_rule_set_id LEFT JOIN merit_formulas mf ON mf.id=cp.merit_formula_id WHERE ap.application_id=:id ORDER BY ap.preference_order`,{id});
  application.documents=await select(`SELECT d.id,d.document_type_id,d.file_id,d.status,d.remarks,d.is_public_remark,d.version,t.code AS document_code,t.name AS document_name,t.is_mandatory,f.original_name,f.mime
    FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id LEFT JOIN files f ON f.id=d.file_id WHERE d.application_id=:id ORDER BY t.name`,{id},['isPublicRemark','isMandatory']);
  application.events=await select(`SELECT e.id,e.from_status,e.to_status,e.note,e.is_public,e.created_at,u.full_name AS actor_name FROM admission_application_events e LEFT JOIN users u ON u.id=e.actor_user_id WHERE e.application_id=:id ORDER BY e.created_at,e.id`,{id},['isPublic']);
  application.tests=await select(`SELECT s.id AS session_id,s.test_name,s.starts_at,s.status AS session_status,tc.roll_no,tc.seat_no,tc.attendance,tc.marks,tc.status FROM admission_test_candidates tc JOIN admission_test_sessions s ON s.id=tc.session_id WHERE tc.application_id=:id ORDER BY s.starts_at DESC`,{id},['marks']);
  application.interviews=await select(`SELECT i.id,i.scheduled_at,i.duration_min,i.score,i.remarks,i.status,r.code AS room_code FROM admission_interviews i LEFT JOIN rooms r ON r.id=i.room_id WHERE i.application_id=:id ORDER BY i.scheduled_at`,{id},['score']);
  application.offers=await select(`SELECT o.id,o.offer_no,o.expires_at,o.status,p.code AS program_code,p.name AS program_name,qt.name AS quota_name FROM admission_offers o JOIN admission_cycle_programs cp ON cp.id=o.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=o.quota_type_id WHERE o.application_id=:id ORDER BY o.id DESC`,{id});
  application.merit=await select(`SELECT mr.id AS run_id,mr.status AS run_status,mle.aggregate,mle.position,mle.decision,mle.components,p.code AS program_code,qt.name AS quota_name FROM merit_list_entries mle JOIN merit_runs mr ON mr.id=mle.merit_run_id JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=mr.quota_type_id WHERE mle.application_id=:id ORDER BY mr.id DESC`,{id},['aggregate']);
  return application;
}

export async function changeApplicationStatus(id, action, { note='', isPublic=false }, actor) {
  const app=await selectOne('SELECT id,status,version FROM admission_applications WHERE id=:id',{id});
  if(!app) throw notFound('Application not found');
  const transitions={
    request_correction:{from:['submitted','under_scrutiny'],to:'correction_requested'},
    mark_eligible:{from:['submitted','under_scrutiny'],to:'eligible'},
    mark_ineligible:{from:['submitted','under_scrutiny','eligible'],to:'ineligible'},
    start_scrutiny:{from:['submitted'],to:'under_scrutiny'},
  };
  const transition=transitions[action];
  if(!transition||!transition.from.includes(app.status)) throw invalidState(`Cannot ${action.replaceAll('_',' ')} an application in ${app.status} status.`);
  if(action==='mark_eligible') {
    const missing=await selectOne(`SELECT COUNT(*) AS total FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=:id AND t.is_mandatory=1 AND d.status<>'verified'`,{id},['total']);
    if(missing.total) throw invalidState('Verify every required document before marking the application eligible.');
  }
  const affected=await sequelize.query('UPDATE admission_applications SET status=:status,decision_at=:decisionAt,version=version+1 WHERE id=:id AND version=:version',{replacements:{id,status:transition.to,decisionAt:action==='mark_eligible'||action==='mark_ineligible'?new Date():null,version:app.version},type:QueryTypes.BULKUPDATE});
  if(!affected) throw new AppError(409,'VERSION_CONFLICT','This application changed elsewhere. Reload and try again.');
  await sequelize.query('INSERT INTO admission_application_events (application_id,from_status,to_status,actor_user_id,note,is_public) VALUES (:id,:from,:to,:actorId,:note,:isPublic)',{replacements:{id,from:app.status,to:transition.to,actorId:actor.userId,note:note||null,isPublic:Number(isPublic)},type:QueryTypes.INSERT});
  await audit({userId:actor.userId,action,entityType:'admission_application',entityId:id,before:{status:app.status},after:{status:transition.to,note,isPublic},context:actor.context});
  return getApplication(id);
}

export async function verifyApplicationDocument(applicationId,documentId,{status,remarks,isPublicRemark,version},actor) {
  const document=await selectOne('SELECT id,status,version FROM admission_application_documents WHERE id=:documentId AND application_id=:applicationId',{documentId,applicationId});
  if(!document) throw notFound('Application document not found');
  if(!['verified','rejected'].includes(status)) throw new AppError(422,'VALIDATION_FAILED','Document status must be verified or rejected.');
  const affected=await sequelize.query('UPDATE admission_application_documents SET status=:status,reviewer_id=:reviewerId,remarks=:remarks,is_public_remark=:isPublicRemark,version=version+1 WHERE id=:documentId AND application_id=:applicationId AND version=:version',{replacements:{status,reviewerId:actor.userId,remarks:remarks??null,isPublicRemark:Number(isPublicRemark),documentId,applicationId,version},type:QueryTypes.BULKUPDATE});
  if(!affected) throw new AppError(409,'VERSION_CONFLICT','This document changed elsewhere. Reload and try again.');
  await audit({userId:actor.userId,action:`document_${status}`,entityType:'admission_application_document',entityId:documentId,before:{status:document.status},after:{status,remarks,isPublicRemark},context:actor.context});
  return getApplication(applicationId);
}
