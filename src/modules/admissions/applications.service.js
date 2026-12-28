import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { hashPassword, newToken, publicId } from '../identity/crypto.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';
import { createChallan, listChallans, publicChallans } from './fees.service.js';
import { publicGrievances } from './grievances.service.js';
import { syncAdmissionInvoices } from '../finance/index.js';

const invalidState = (message) => new AppError(409,'INVALID_STATE',message);
const where = (parts) => parts.length ? `WHERE ${parts.join(' AND ')}` : '';

export async function listApplications({ search, filters, orderBy, limit, offset }) {
  const clauses=[];
  if(search) clauses.push('(a.application_no LIKE :search OR JSON_UNQUOTE(JSON_EXTRACT(a.personal,\'$.fullName\')) LIKE :search OR JSON_UNQUOTE(JSON_EXTRACT(a.personal,\'$.name\')) LIKE :search)');
  if(filters.cycleId) clauses.push('a.cycle_id=:cycleId');
  if(filters.status) clauses.push('a.status=:status');
  if(filters.channel) clauses.push('a.channel=:channel');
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
  const rows=await select(`SELECT a.id,a.public_id,a.application_no,a.cycle_id,a.channel,a.status,a.fee_status,a.is_international,a.submitted_at,a.version,c.code AS cycle_code,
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
  const application=await selectOne(`SELECT a.id,a.public_id,a.application_no,a.applicant_account_id,a.cycle_id,a.channel,(SELECT full_name FROM users WHERE id=a.recorded_by) AS recorded_by_name,a.personal,a.guardian,a.is_international,a.fee_status,a.fee_reference,a.status,a.submitted_at,a.decision_at,a.version,c.code AS cycle_code,c.name AS cycle_name,c.status AS cycle_status,c.closes_at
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
  application.challans=await listChallans(id);
  const lastStage=await selectOne('SELECT MAX(created_at) AS at FROM admission_application_events WHERE application_id=:id AND to_status IS NOT NULL',{id});
  application.stageEnteredAt=lastStage?.at??application.submittedAt;
  await attachEligibility(application);
  application.merit=await select(`SELECT mr.id AS run_id,mr.status AS run_status,mle.aggregate,mle.position,mle.decision,mle.components,p.code AS program_code,qt.name AS quota_name FROM merit_list_entries mle JOIN merit_runs mr ON mr.id=mle.merit_run_id JOIN admission_cycle_programs cp ON cp.id=mr.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=mr.quota_type_id WHERE mle.application_id=:id ORDER BY mr.id DESC`,{id},['aggregate']);
  return application;
}

/**
 * AD6: per-preference eligibility from the programme's rule set — every rule level must be met by a qualification of that
 * level (matric ≈ O-level, intermediate ≈ A-level). A preference with no rule set counts as eligible.
 */
const LEVEL_ALIASES={matric:['matric','o_level'],intermediate:['intermediate','a_level'],bachelor:['bachelor'],master:['master']};
async function attachEligibility(application){
  const ruleRows=await select(`SELECT ap.id AS preference_id,r.qualification_level,r.min_percent FROM admission_application_preferences ap JOIN admission_cycle_programs cp ON cp.id=ap.cycle_program_id
    JOIN eligibility_rules r ON r.rule_set_id=cp.eligibility_rule_set_id WHERE ap.application_id=:id ORDER BY r.id`,{id:application.id},['minPercent']);
  for(const preference of application.preferences){
    preference.eligibility=ruleRows.filter((rule)=>rule.preferenceId===preference.id).map((rule)=>{
      const levels=LEVEL_ALIASES[rule.qualificationLevel]??[rule.qualificationLevel];
      const best=Math.max(-1,...application.qualifications.filter((q)=>levels.includes(q.level)).map((q)=>Number(q.percent)));
      return {level:rule.qualificationLevel,required:rule.minPercent,actual:best<0?null:best,met:best>=rule.minPercent};
    });
    preference.eligible=preference.eligibility.every((rule)=>rule.met);
  }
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
    resubmit:{from:['correction_requested'],to:'submitted'},
    withdraw:{from:['draft','submitted','under_scrutiny','correction_requested','eligible','ineligible','offered','offer_accepted','offer_declined'],to:'withdrawn'},
  };
  const transition=transitions[action];
  if(!transition||!transition.from.includes(app.status)) throw invalidState(`Cannot ${action.replaceAll('_',' ')} an application in ${app.status} status.`);
  if(action==='mark_eligible') {
    const missing=await selectOne(`SELECT COUNT(*) AS total FROM admission_application_documents d JOIN admission_document_types t ON t.id=d.document_type_id WHERE d.application_id=:id AND t.is_mandatory=1 AND d.status<>'verified'`,{id},['total']);
    if(missing.total) throw invalidState('Verify every required document before marking the application eligible.');
    const fee=await selectOne('SELECT fee_status FROM admission_applications WHERE id=:id',{id});
    if(fee.feeStatus!=='paid') throw invalidState('Record the processing-fee payment before marking the application eligible.');
    const full=await getApplication(id);
    if(!full.preferences.some((preference)=>preference.eligible)) throw invalidState('No programme preference meets its eligibility rules. Mark the application ineligible instead.');
  }
  const affected=await sequelize.query('UPDATE admission_applications SET status=:status,decision_at=:decisionAt,version=version+1 WHERE id=:id AND version=:version',{replacements:{id,status:transition.to,decisionAt:action==='mark_eligible'||action==='mark_ineligible'?new Date():null,version:app.version},type:QueryTypes.BULKUPDATE});
  if(!affected) throw new AppError(409,'VERSION_CONFLICT','This application changed elsewhere. Reload and try again.');
  if(action==='withdraw'){
    const live=await select("SELECT id FROM admission_offers WHERE application_id=:id AND status IN ('issued','accepted','fee_paid')",{id});
    for(const offer of live){
      await sequelize.query("UPDATE admission_offers SET status='revoked',version=version+1 WHERE id=:offerId",{replacements:{offerId:offer.id},type:QueryTypes.BULKUPDATE});
      await sequelize.query("UPDATE admission_seat_ledger SET movement='release' WHERE offer_id=:offerId AND movement='hold'",{replacements:{offerId:offer.id},type:QueryTypes.BULKUPDATE});
    }
    await sequelize.query("UPDATE admission_fee_challans SET status='void',version=version+1 WHERE application_id=:id AND status='unpaid'",{replacements:{id},type:QueryTypes.BULKUPDATE});
    await syncAdmissionInvoices();
  }
  await sequelize.query('INSERT INTO admission_application_events (application_id,from_status,to_status,actor_user_id,actor_applicant_id,note,is_public) VALUES (:id,:from,:to,:actorId,:applicantId,:note,:isPublic)',{replacements:{id,from:app.status,to:transition.to,actorId:actor.userId,applicantId:actor.applicantId??null,note:note||null,isPublic:Number(isPublic)},type:QueryTypes.INSERT});
  await audit({userId:actor.userId,realm:actor.applicantId?'applicant':'member',action,entityType:'admission_application',entityId:id,before:{status:app.status},after:{status:transition.to,note,isPublic},context:actor.context});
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

/* ---------- Intake (A-304/A-305, P-04 /apply) — one service for ONLINE and WALK-IN applications ---------- */

/** Next application number for a cycle: APP-<cycle code>-00001. Runs inside the creating transaction. */
async function nextApplicationNo(cycleId, cycleCode, transaction) {
  const [{ total }] = await sequelize.query('SELECT COUNT(*) AS total FROM admission_applications WHERE cycle_id=:cycleId FOR UPDATE', { replacements: { cycleId }, type: QueryTypes.SELECT, transaction });
  return `APP-${cycleCode}-${String(Number(total) + 1).padStart(5, '0')}`;
}

/** What the application form needs: the open cycle, its open programmes (with ids), quota types and required documents. */
export async function applyOptions() {
  const cycle = await selectOne(`SELECT id, code, name, opens_at, closes_at, test_date, merit_list_date, application_fee FROM admission_cycles
    WHERE status='open' AND NOW() BETWEEN opens_at AND closes_at ORDER BY closes_at LIMIT 1`, {}, ['applicationFee']);
  if (!cycle) return { cycle: null, programs: [], quotas: [], documents: [] };
  const programs = await select(`SELECT acp.id AS cycle_program_id, p.code, p.name, dl.name AS level_name, d.name AS department_name, acp.total_seats, acp.requires_test, acp.requires_interview
    FROM admission_cycle_programs acp JOIN programs p ON p.id=acp.program_id JOIN degree_levels dl ON dl.id=p.degree_level_id JOIN departments d ON d.id=p.department_id
    WHERE acp.cycle_id=:cycleId AND acp.status='open' ORDER BY dl.sort_order, p.name`, { cycleId: cycle.id }, ['totalSeats']);
  const quotas = await select("SELECT id, code, name FROM quota_types WHERE status='active' ORDER BY id");
  const documents = await select("SELECT id, code, name, is_mandatory FROM admission_document_types WHERE status='active' ORDER BY is_mandatory DESC, name", {}, ['isMandatory']);
  return { cycle, programs, quotas, documents };
}

/**
 * Creates a SUBMITTED application in one transaction: applicant account, personal/guardian data, ranked preferences,
 * qualifications (percent computed), one pending row per active document type and the first public timeline event.
 * `channel` is 'online' (the applicant, with their own password, or signed in with `accountId`) or 'walk_in' (staff at the admissions office).
 */
export async function createApplication(input, { channel, actor = null, password = null, accountId = null }) {
  const cycle = await selectOne('SELECT id, code, status, application_fee, closes_at FROM admission_cycles WHERE id=:id', { id: input.cycleId }, ['applicationFee']);
  if (!cycle) throw notFound('Admission cycle not found');
  if (cycle.status !== 'open') throw invalidState('Applications can only be submitted while the admission cycle is open.');
  const open = new Set((await select("SELECT id FROM admission_cycle_programs WHERE cycle_id=:cycleId AND status='open'", { cycleId: cycle.id })).map((row) => row.id));
  if (input.preferences.some((preference) => !open.has(preference.cycleProgramId))) throw invalidState('Every preference must be an open programme of this cycle.');
  if (new Set(input.preferences.map((preference) => preference.cycleProgramId)).size !== input.preferences.length) throw new AppError(422, 'VALIDATION_FAILED', 'Choose each programme only once.', [{ path: 'preferences', message: 'Choose each programme only once' }]);
  const duplicate = await selectOne("SELECT application_no FROM admission_applications WHERE cycle_id=:cycleId AND JSON_UNQUOTE(JSON_EXTRACT(personal,'$.cnic'))=:cnic", { cycleId: cycle.id, cnic: input.personal.cnic });
  if (duplicate) throw new AppError(409, 'DUPLICATE_APPLICATION', `An application (${duplicate.applicationNo}) already exists for this CNIC in this admission cycle.`);

  const email = input.personal.email.toLowerCase();
  let challan = null;
  let account = null;
  const id = await sequelize.transaction(async (transaction) => {
    const [existing] = accountId ? [{ id: accountId }] : await sequelize.query('SELECT id FROM applicant_accounts WHERE email=:email', { replacements: { email }, type: QueryTypes.SELECT, transaction });
    if (existing && channel === 'online' && !accountId) throw new AppError(409, 'EMAIL_IN_USE', 'This email already has an applicant account. Sign in to apply.', [{ path: 'personal.email', message: 'This email already has an account. Sign in to apply.' }]);
    account = existing?.id ?? await insertRow('applicant_accounts', {
      publicId: publicId(), email, phone: input.personal.phone, passwordHash: await hashPassword(password ?? newToken()),
      emailVerifiedAt: null, fullName: input.personal.fullName, status: 'active',
    }, transaction);
    const applicationId = await insertRow('admission_applications', {
      publicId: publicId(), applicationNo: await nextApplicationNo(cycle.id, cycle.code, transaction), applicantAccountId: account,
      cycleId: cycle.id, channel, recordedBy: channel === 'walk_in' ? actor.userId : null, personal: input.personal, guardian: input.guardian,
      isInternational: input.isInternational ? 1 : 0, feeStatus: input.feeStatus ?? 'unpaid', feeReference: input.feeReference || null,
      status: 'submitted', submittedAt: new Date(),
    }, transaction);
    for (const [index, preference] of input.preferences.entries()) {
      await insertRow('admission_application_preferences', { applicationId, cycleProgramId: preference.cycleProgramId, preferenceOrder: index + 1, quotaTypeId: preference.quotaTypeId }, transaction);
    }
    for (const qualification of input.qualifications) {
      await insertRow('admission_application_qualifications', {
        applicationId, level: qualification.level, boardUniversity: qualification.boardUniversity, institution: qualification.institution,
        passingYear: qualification.passingYear, rollNo: qualification.rollNo || null, totalMarks: qualification.totalMarks,
        obtainedMarks: qualification.obtainedMarks, percent: Math.round((qualification.obtainedMarks / qualification.totalMarks) * 10000) / 100,
      }, transaction);
    }
    const documentTypes = await sequelize.query("SELECT id FROM admission_document_types WHERE status='active'", { type: QueryTypes.SELECT, transaction });
    // Walk-in (AD4 table): originals the officer saw at the counter are recorded as verified by that officer.
    const seen = new Set(channel === 'walk_in' ? (input.documentsSeen ?? []).map(Number) : []);
    for (const type of documentTypes) await insertRow('admission_application_documents', {
      applicationId, documentTypeId: type.id, status: seen.has(Number(type.id)) ? 'verified' : 'pending',
      reviewerId: seen.has(Number(type.id)) ? actor.userId : null, remarks: seen.has(Number(type.id)) ? 'Original seen at the admissions counter' : null,
    }, transaction);
    // AD4: every submitted application gets its processing-fee challan; a counter payment is recorded on the spot.
    const paidAtCounter = channel === 'walk_in' && input.feeStatus === 'paid';
    challan = await createChallan({ applicationId, kind: 'processing', amount: cycle.applicationFee, dueOn: cycle.closesAt, cycleCode: cycle.code,
      paid: paidAtCounter ? { paidVia: 'counter', reference: input.feeReference || 'Counter receipt', userId: actor.userId } : null }, transaction);
    if (Number(cycle.applicationFee) === 0 && !paidAtCounter) {
      await sequelize.query("UPDATE admission_fee_challans SET status='paid',paid_on=CURDATE(),paid_via='waived',payment_reference='No fee' WHERE id=:id", { replacements: { id: challan.id }, transaction });
      await sequelize.query("UPDATE admission_applications SET fee_status='paid' WHERE id=:id", { replacements: { id: applicationId }, transaction });
    }
    const note = channel === 'walk_in'
      ? `Application entered at the admissions office${input.feeStatus === 'paid' ? '; processing fee received at the counter' : ''}${seen.size ? `; ${plural(seen.size, 'original document')} seen` : ''}.${input.note ? ` ${input.note}` : ''}`
      : 'Application submitted online.';
    await insertRow('admission_application_events', {
      applicationId, fromStatus: null, toStatus: 'submitted', actorUserId: actor?.userId ?? null, actorApplicantId: channel === 'online' ? account : null, isPublic: 1, note,
    }, transaction);
    return applicationId;
  });
  await audit({ userId: actor?.userId ?? null, realm: channel === 'online' ? 'applicant' : 'member', action: 'create', entityType: 'admission_application', entityId: id, after: { channel, cycleId: cycle.id }, context: actor?.context ?? {} });
  return { id, challan, accountId: account };
}

export const createWalkInApplication = async (input, actor) => getApplication((await createApplication(input, { channel: 'walk_in', actor })).id);

/** Public tracking (P-04): application no + CNIC → status and the PUBLIC timeline only (never reviewer names or internal notes). */
export async function trackApplication({ applicationNo, cnic }) {
  const application = await selectOne(`SELECT a.id, a.application_no, a.channel, a.status, a.fee_status, a.submitted_at, c.name AS cycle_name, c.test_date, c.merit_list_date
    FROM admission_applications a JOIN admission_cycles c ON c.id=a.cycle_id
    WHERE a.application_no=:applicationNo AND JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.cnic'))=:cnic`, { applicationNo, cnic });
  if (!application) throw notFound('No application matches this application number and CNIC.');
  const { id, ...rest } = application;
  rest.preferences = await select(`SELECT ap.preference_order, p.code AS program_code, p.name AS program_name, qt.name AS quota_name FROM admission_application_preferences ap
    JOIN admission_cycle_programs cp ON cp.id=ap.cycle_program_id JOIN programs p ON p.id=cp.program_id JOIN quota_types qt ON qt.id=ap.quota_type_id
    WHERE ap.application_id=:id ORDER BY ap.preference_order`, { id });
  rest.challans = await publicChallans(id);
  rest.grievances = await publicGrievances(id);
  rest.events = await publicEvents(id);
  return rest;
}

/** The timeline an applicant may read (AD14). */
export async function publicEvents(id) {
  return (await select('SELECT to_status, note, is_public, created_at FROM admission_application_events WHERE application_id=:id ORDER BY created_at, id', { id }, ['isPublic']))
    .filter((event) => event.toStatus || event.isPublic)
    .map(({ isPublic, note, ...event }) => ({ ...event, note: isPublic ? note : null }));
}
