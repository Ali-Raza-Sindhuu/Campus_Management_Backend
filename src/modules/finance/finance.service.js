import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { AppError } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';
import { insertRow, select, selectOne, toApi } from '../../shared/db/query.js';

const money = ['amount', 'total', 'paid', 'balance'];

export async function financeOverview() {
  const [totals, payments, refunds] = await Promise.all([
    selectOne(`SELECT COALESCE(SUM(total),0) billed,COALESCE(SUM(paid),0) collected,COALESCE(SUM(balance),0) outstanding,
      SUM(status='overdue') overdue_count FROM invoices WHERE status<>'cancelled'`, {}, ['billed','collected','outstanding']),
    selectOne("SELECT COUNT(*) pending_count FROM payments WHERE status='pending_verification'"),
    selectOne("SELECT COUNT(*) pending_count FROM refunds WHERE status='requested'").catch(() => ({ pendingCount: 0 })),
  ]);
  return { ...totals, collectionRate: totals.billed ? Math.round(totals.collected / totals.billed * 10000) / 100 : 0,
    pendingPayments: payments.pendingCount, pendingRefunds: refunds.pendingCount };
}

export async function listFeeHeads() { return select('SELECT id,code,name,is_refundable,is_one_time,sort_order FROM fee_heads ORDER BY sort_order,name'); }
export async function saveFeeHead(data, id, actor = {}) {
  if (id) {
    const [_, affected] = await sequelize.query('UPDATE fee_heads SET name=:name,is_refundable=:refundable,is_one_time=:oneTime,sort_order=:sortOrder WHERE id=:id', { replacements: { ...data, id }, type: QueryTypes.UPDATE });
    if (!affected) throw new AppError(404,'NOT_FOUND','Fee head not found');
    await audit({ userId:actor.userId, action:'update', entityType:'fee_head', entityId:id, after:data, context:actor.context }); return { id, ...data };
  }
  const newId = await insertRow('fee_heads',{ code:data.code,name:data.name,isRefundable:data.refundable?1:0,isOneTime:data.oneTime?1:0,sortOrder:data.sortOrder });
  await audit({ userId:actor.userId, action:'create', entityType:'fee_head', entityId:newId, after:data, context:actor.context }); return { id:newId,...data };
}

export async function listAdminFeeStructures() {
  const rows=await select(`SELECT fs.id,fs.name,fs.basis,fs.academic_year_label,fs.status,fs.version,p.code program_code,p.name program_name
    FROM fee_structures fs JOIN programs p ON p.id=fs.program_id ORDER BY fs.created_at DESC`);
  if(!rows.length)return [];
  const lines=await select('SELECT l.id,l.fee_structure_id,l.fee_head_id,h.code fee_head_code,h.name fee_head_name,l.amount FROM fee_structure_lines l JOIN fee_heads h ON h.id=l.fee_head_id WHERE l.fee_structure_id IN (:ids) ORDER BY h.sort_order',{ids:rows.map(x=>x.id)},['amount']);
  return rows.map(row=>({...row,lines:lines.filter(line=>line.feeStructureId===row.id)}));
}
export async function createFeeStructure(data, actor) {
  const [[program]]=await sequelize.query('SELECT id FROM programs WHERE id=:id',{replacements:{id:data.programId},type:QueryTypes.SELECT});
  if(!program)throw new AppError(404,'NOT_FOUND','Programme not found');
  const id=await sequelize.transaction(async transaction=>{
    const newId=await insertRow('fee_structures',{programId:data.programId,name:data.name,basis:data.basis,academicYearLabel:data.academicYearLabel,status:'draft',createdBy:actor.userId},transaction);
    for(const line of data.lines)await insertRow('fee_structure_lines',{feeStructureId:newId,feeHeadId:line.feeHeadId,amount:line.amount},transaction);
    return newId;
  });
  await audit({userId:actor.userId,action:'create',entityType:'fee_structure',entityId:id,after:data,context:actor.context});
  return {id,...data,status:'draft',version:1};
}
export async function approveFeeStructure(id,version,actor) {
  const row=await selectOne('SELECT id,status,version,created_by FROM fee_structures WHERE id=:id',{id});
  if(!row)throw new AppError(404,'NOT_FOUND','Fee structure not found');
  if(row.status!=='draft')throw new AppError(409,'VALIDATION_FAILED','Only a draft fee structure can be approved.');
  if(Number(row.version)!==version)throw new AppError(409,'VERSION_CONFLICT','This fee structure changed. Reload and try again.');
  if(Number(actor.userId)===Number(row.createdBy))throw new AppError(403,'SOD_VIOLATION','The creator cannot approve this fee structure.');
  await sequelize.query("UPDATE fee_structures SET status='approved',version=version+1 WHERE id=:id AND version=:version",{replacements:{id,version}});
  await audit({userId:actor.userId,action:'approve',entityType:'fee_structure',entityId:id,before:{status:'draft'},after:{status:'approved'},context:actor.context});
  return selectOne('SELECT id,name,basis,academic_year_label,status,version FROM fee_structures WHERE id=:id',{id});
}
export async function listInvoices(filters={}) {
  return select(`SELECT i.id,i.public_id,i.invoice_no,i.payer_type,i.payer_id,i.term_id,i.issue_date,i.due_date,i.total,i.paid,i.balance,i.status,
      COALESCE(s.registration_no,a.application_no) payer_reference,COALESCE(s.full_name,JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName'))) payer_name
    FROM invoices i LEFT JOIN students s ON i.payer_type='student' AND s.id=i.payer_id LEFT JOIN admission_applications a ON i.payer_type='applicant' AND a.id=i.payer_id
    WHERE (:status IS NULL OR i.status=:status) ORDER BY i.created_at DESC LIMIT 500`,{status:filters.status??null},money);
}
export async function createInvoice(data,actor) {
  if(data.payerType==='student'&&!await selectOne('SELECT id FROM students WHERE id=:id',{id:data.payerId}))throw new AppError(404,'NOT_FOUND','Student not found');
  if(data.payerType==='applicant'&&!await selectOne('SELECT id FROM admission_applications WHERE id=:id',{id:data.payerId}))throw new AppError(404,'NOT_FOUND','Admission application not found');
  const total=data.lines.reduce((sum,line)=>sum+line.amount,0);if(total<=0)throw new AppError(422,'VALIDATION_FAILED','Invoice total must be positive.');
  const publicId=randomUUID();const stamp=Date.now().toString(36).toUpperCase();
  const id=await sequelize.transaction(async transaction=>{
    const invoiceId=await insertRow('invoices',{publicId,invoiceNo:`INV-${stamp}-${randomUUID().slice(0,6).toUpperCase()}`,payerType:data.payerType,payerId:data.payerId,termId:data.termId??null,issueDate:data.issueDate,dueDate:data.dueDate,total,paid:0,balance:total,status:'issued'},transaction);
    for(const line of data.lines)await insertRow('invoice_lines',{invoiceId,feeHeadId:line.feeHeadId,description:line.description,amount:line.amount,sourceType:line.sourceType??null,sourceId:line.sourceId??null},transaction);
    await insertRow('challans',{invoiceId,challanNo:`CH-${stamp}-${randomUUID().slice(0,6).toUpperCase()}`,validUntil:data.dueDate,status:'active'},transaction);
    return invoiceId;
  });
  await audit({userId:actor.userId,action:'issue',entityType:'invoice',entityId:id,after:{payerType:data.payerType,payerId:data.payerId,total},context:actor.context});
  return selectOne('SELECT id,public_id,invoice_no,payer_type,payer_id,total,balance,status FROM invoices WHERE id=:id',{id},['total','balance']);
}

export async function generateTermInvoices(data, actor) {
  const term = await selectOne('SELECT id,name FROM terms WHERE id=:id', { id: data.termId });
  if (!term) throw new AppError(404, 'NOT_FOUND', 'Term not found.');
  const structure = await selectOne("SELECT id,name FROM fee_structures WHERE id=:id AND status='approved'", { id: data.feeStructureId });
  if (!structure) throw new AppError(422, 'VALIDATION_FAILED', 'An approved fee structure is required.');
  const students = await select(`SELECT s.id FROM students s JOIN student_enrollments e ON e.student_id=s.id
    WHERE e.term_id=:termId AND e.status='registered' ${data.studentIds?.length ? 'AND s.id IN (:studentIds)' : ''}
    GROUP BY s.id`, { termId: data.termId, studentIds: data.studentIds?.length ? data.studentIds : null });
  const lines = await select('SELECT fee_head_id,amount FROM fee_structure_lines WHERE fee_structure_id=:id', { id: data.feeStructureId }, ['amount']);
  if (!students.length || !lines.length) return { created: 0, skipped: 0 };
  let createdCount = 0; let skipped = 0;
  await sequelize.transaction(async (transaction) => {
    for (const student of students) {
      const existing = await selectOne("SELECT id FROM invoices WHERE payer_type='student' AND payer_id=:payerId AND term_id=:termId AND status<>'cancelled'", { payerId: student.id, termId: data.termId });
      if (existing) { skipped += 1; continue; }
      const total = lines.reduce((sum, line) => sum + Number(line.amount), 0);
      const invoiceId = await insertRow('invoices', { publicId: randomUUID(), invoiceNo: `INV-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`, payerType: 'student', payerId: student.id, termId: data.termId, issueDate: data.issueDate, dueDate: data.dueDate, total, paid: 0, balance: total, status: 'issued' }, transaction);
      for (const line of lines) await insertRow('invoice_lines', { invoiceId, feeHeadId: line.feeHeadId, description: structure.name, amount: line.amount, sourceType: 'term_fee', sourceId: data.termId }, transaction);
      await insertRow('challans', { invoiceId, challanNo: `CH-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`, validUntil: data.dueDate, status: 'active' }, transaction);
      createdCount += 1;
    }
  });
  await audit({ userId: actor.userId, action: 'generate', entityType: 'term_invoices', entityId: data.termId, after: { created: createdCount, skipped }, context: actor.context });
  return { created: createdCount, skipped, termId: data.termId };
}
export async function listStudentInvoices(userId) {
  const student=await selectOne('SELECT id FROM students WHERE user_id=:userId',{userId});if(!student)throw new AppError(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');
  return select(`SELECT i.public_id,i.invoice_no,i.term_id,i.issue_date,i.due_date,i.total,i.paid,i.balance,i.status,c.challan_no,c.valid_until
    FROM invoices i LEFT JOIN challans c ON c.invoice_id=i.id AND c.status='active' WHERE i.payer_type='student' AND i.payer_id=:studentId ORDER BY i.created_at DESC`,{studentId:student.id},money);
}
export async function listStudentPayments(userId) {
  const student=await selectOne('SELECT id FROM students WHERE user_id=:userId',{userId});if(!student)throw new AppError(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');
  return select('SELECT p.receipt_no,p.amount,p.method,p.bank_reference,p.paid_on,p.status FROM payments p WHERE p.payer_type=\'student\' AND p.payer_id=:studentId ORDER BY p.paid_on DESC',{studentId:student.id},['amount']);
}
export async function createPayment(data,idempotencyKey,actor) {
  if(!idempotencyKey||idempotencyKey.length>100)throw new AppError(422,'VALIDATION_FAILED','A valid Idempotency-Key header is required.');
  const existing=await selectOne('SELECT id,receipt_no,status FROM payments WHERE idempotency_key=:key',{key:idempotencyKey});if(existing)return existing;
  const total=data.allocations.reduce((sum,line)=>sum+line.amount,0);if(Math.abs(total-data.amount)>0.01)throw new AppError(422,'VALIDATION_FAILED','Allocation amounts must equal the payment amount.');
  const stamp=Date.now().toString(36).toUpperCase();
  const result=await sequelize.transaction(async transaction=>{
    for(const line of data.allocations){const [invoiceRow]=await sequelize.query('SELECT payer_type,payer_id,balance,status FROM invoices WHERE id=:id FOR UPDATE',{replacements:{id:line.invoiceId},type:QueryTypes.SELECT,transaction});const invoice=invoiceRow?toApi(invoiceRow,['balance']):null;if(!invoice||invoice.status==='cancelled'||invoice.payerType!==data.payerType||Number(invoice.payerId)!==Number(data.payerId)||line.amount>invoice.balance)throw new AppError(409,'VALIDATION_FAILED','Payment allocations must match open invoices for the same payer and stay within each balance.');}
    const receiptNo=`RCP-${stamp}-${randomUUID().slice(0,6).toUpperCase()}`;
    const paymentId=await insertRow('payments',{receiptNo,payerType:data.payerType,payerId:data.payerId,amount:data.amount,method:data.method,bankReference:data.bankReference??null,paidOn:data.paidOn,status:'pending_verification',idempotencyKey,createdBy:actor.userId},transaction);
    for(const line of data.allocations)await insertRow('payment_allocations',{paymentId,invoiceId:line.invoiceId,amount:line.amount},transaction);
    if(data.payerType==='applicant')await sequelize.query("UPDATE admission_applications SET fee_status='pending' WHERE id=:id AND fee_status<>'paid'",{replacements:{id:data.payerId},transaction});
    return {id:paymentId,receiptNo,status:'pending_verification',amount:data.amount};
  });
  await audit({userId:actor.userId,action:'record',entityType:'payment',entityId:result.id,after:{amount:data.amount},context:actor.context});return result;
}
export async function listPayments() { return select('SELECT id,receipt_no,payer_type,payer_id,amount,method,bank_reference,paid_on,status,created_by,verified_by FROM payments ORDER BY created_at DESC LIMIT 500',{},['amount']); }
export async function listJournals() { return select(`SELECT j.id,j.entry_no,j.entry_date,j.source_type,j.source_id,j.narration,j.status,
    COALESCE(SUM(l.debit),0) debit_total,COALESCE(SUM(l.credit),0) credit_total,u.full_name created_by_name
    FROM journal_entries j LEFT JOIN journal_lines l ON l.journal_entry_id=j.id LEFT JOIN users u ON u.id=j.created_by
    GROUP BY j.id ORDER BY j.entry_date DESC,j.id DESC LIMIT 500`,{},['debitTotal','creditTotal']); }

export async function listScholarshipSchemes(){return select('SELECT id,code,name,scheme_type,funding_source,value_type,value,summary,eligibility,how_to_apply,renewal_min_cgpa,is_public,status,version FROM scholarship_schemes ORDER BY name',{},['value','renewalMinCgpa']);}
export async function saveScholarshipScheme(data,actor,id){
  if(id){const row=await selectOne('SELECT status,version FROM scholarship_schemes WHERE id=:id',{id});if(!row)throw new AppError(404,'NOT_FOUND','Scholarship scheme not found');if(row.version!==data.version)throw new AppError(409,'VERSION_CONFLICT','This scheme changed. Reload and try again.');
    await sequelize.query(`UPDATE scholarship_schemes SET name=:name,scheme_type=:type,funding_source=:funding,value_type=:valueType,value=:value,summary=:summary,eligibility=:eligibility,how_to_apply=:howToApply,renewal_min_cgpa=:renewalMinCgpa,is_public=:isPublic,status=:status,version=version+1 WHERE id=:id`,{replacements:{...data,id,isPublic:data.isPublic?1:0}});await audit({userId:actor.userId,action:'update',entityType:'scholarship_scheme',entityId:id,after:data,context:actor.context});return {id};}
  const newId=await insertRow('scholarship_schemes',{code:data.code,name:data.name,schemeType:data.type,fundingSource:data.funding??null,valueType:data.valueType,value:data.value,summary:data.summary??null,eligibility:data.eligibility??null,howToApply:data.howToApply??null,renewalMinCgpa:data.renewalMinCgpa??null,isPublic:data.isPublic?1:0,status:'active',version:1});await audit({userId:actor.userId,action:'create',entityType:'scholarship_scheme',entityId:newId,after:data,context:actor.context});return {id:newId,status:'active',version:1};
}
export async function listScholarshipApplications(){return select(`SELECT a.id,a.scheme_id,a.student_id,a.application_id,a.status,a.statement,a.documents,a.version,s.code scheme_code,s.name scheme_name,st.registration_no,st.full_name
  FROM scholarship_applications a JOIN scholarship_schemes s ON s.id=a.scheme_id LEFT JOIN students st ON st.id=a.student_id ORDER BY a.created_at DESC`);}
export async function applyForScholarship(userId,schemeId,statement){const student=await selectOne('SELECT id FROM students WHERE user_id=:userId',{userId});if(!student)throw new AppError(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');const scheme=await selectOne("SELECT id FROM scholarship_schemes WHERE id=:id AND status='active'",{id:schemeId});if(!scheme)throw new AppError(404,'NOT_FOUND','Scholarship scheme not found.');const exists=await selectOne("SELECT id FROM scholarship_applications WHERE scheme_id=:schemeId AND student_id=:studentId AND status IN ('submitted','approved')",{schemeId,studentId:student.id});if(exists)throw new AppError(409,'VALIDATION_FAILED','An active application already exists for this scheme.');const id=await insertRow('scholarship_applications',{schemeId,studentId:student.id,applicationId:null,documents:null,statement,status:'submitted'});await audit({userId,action:'apply',entityType:'scholarship_application',entityId:id});return id;}
export async function listStudentScholarshipApplications(userId){const student=await selectOne('SELECT id FROM students WHERE user_id=:userId',{userId});if(!student)throw new AppError(403,'STUDENT_RECORD_REQUIRED','No student record is linked to this account.');return select('SELECT a.id,a.status,a.statement,a.created_at,s.code scheme_code,s.name scheme_name FROM scholarship_applications a JOIN scholarship_schemes s ON s.id=a.scheme_id WHERE a.student_id=:studentId ORDER BY a.created_at DESC',{studentId:student.id});}
export async function reviewScholarshipApplication(id,decision,data,actor){const app=await selectOne('SELECT id,scheme_id,student_id,status,version FROM scholarship_applications WHERE id=:id',{id});if(!app)throw new AppError(404,'NOT_FOUND','Scholarship application not found.');if(app.status!=='submitted')throw new AppError(409,'VALIDATION_FAILED','Only submitted applications can be reviewed.');if(decision==='approve'&&app.studentId){const scheme=await selectOne('SELECT value,value_type FROM scholarship_schemes WHERE id=:id',{id:app.schemeId},['value']);const value=data.value??scheme.value;if(data.version!==app.version)throw new AppError(409,'VERSION_CONFLICT','This application changed. Reload and try again.');await sequelize.transaction(async transaction=>{await sequelize.query("UPDATE scholarship_applications SET status='approved',reviewed_by=:userId,reviewed_at=NOW(3),version=version+1 WHERE id=:id AND status='submitted' AND version=:version",{replacements:{id,userId:actor.userId,version:data.version},transaction});await insertRow('scholarship_awards',{schemeId:app.schemeId,studentId:app.studentId,termFromId:data.termFromId,termToId:data.termToId,value,status:'active',approvedBy:actor.userId},transaction);});}else{await sequelize.query('UPDATE scholarship_applications SET status=:status,reviewed_by=:userId,reviewed_at=NOW(3),version=version+1 WHERE id=:id AND version=:version',{replacements:{id,status:decision==='approve'?'approved':'rejected',userId:actor.userId,version:data.version}});}await audit({userId:actor.userId,action:decision,entityType:'scholarship_application',entityId:id,context:actor.context});return selectOne('SELECT id,status,version FROM scholarship_applications WHERE id=:id',{id});}
export async function listScholarshipAwards(){return select(`SELECT a.id,a.value,a.status,a.term_from_id,a.term_to_id,s.code scheme_code,s.name scheme_name,st.registration_no,st.full_name FROM scholarship_awards a JOIN scholarship_schemes s ON s.id=a.scheme_id JOIN students st ON st.id=a.student_id ORDER BY a.created_at DESC`,{},['value']);}
export async function listRefunds(){return select(`SELECT r.id,r.refund_no,r.payer_type,r.payer_id,r.invoice_id,r.amount,r.reason,r.status,r.version,i.invoice_no,COALESCE(s.full_name,JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName'))) payer_name FROM refunds r JOIN invoices i ON i.id=r.invoice_id LEFT JOIN students s ON r.payer_type='student' AND s.id=r.payer_id LEFT JOIN admission_applications a ON r.payer_type='applicant' AND a.id=r.payer_id ORDER BY r.created_at DESC`,{},['amount']);}
export async function requestRefund(data,actor){const invoice=await selectOne('SELECT payer_type,payer_id,paid,status FROM invoices WHERE id=:id',{id:data.invoiceId},['paid']);if(!invoice||invoice.payerType!==data.payerType||Number(invoice.payerId)!==Number(data.payerId))throw new AppError(404,'NOT_FOUND','Invoice does not match this payer.');const refundable=await selectOne('SELECT COALESCE(SUM(amount),0) amount FROM invoice_lines l JOIN fee_heads h ON h.id=l.fee_head_id WHERE l.invoice_id=:id AND h.is_refundable=1',{id:data.invoiceId},['amount']);const used=await selectOne("SELECT COALESCE(SUM(amount),0) amount FROM refunds WHERE invoice_id=:id AND status IN ('requested','approved','paid')",{id:data.invoiceId},['amount']);if(data.amount>Math.max(0,Math.min(invoice.paid,refundable.amount)-used.amount))throw new AppError(422,'VALIDATION_FAILED','Refund exceeds the refundable amount paid on this invoice.');const refundNo=`REF-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0,6).toUpperCase()}`;const id=await insertRow('refunds',{refundNo,payerType:data.payerType,payerId:data.payerId,invoiceId:data.invoiceId,amount:data.amount,reason:data.reason,status:'requested',requestedBy:actor.userId,version:1});await audit({userId:actor.userId,action:'request',entityType:'refund',entityId:id,after:data,context:actor.context});return {id,refundNo,status:'requested'};}
export async function transitionRefund(id,action,version,actor){const row=await selectOne('SELECT status,version,requested_by,approved_by,amount,invoice_id FROM refunds WHERE id=:id',{id},['amount']);if(!row)throw new AppError(404,'NOT_FOUND','Refund not found.');if(row.version!==version)throw new AppError(409,'VERSION_CONFLICT','This refund changed.');const allowed={approve:['requested','approved'],reject:['requested','rejected'],pay:['approved','paid']}[action];if(!allowed||row.status!==allowed[0])throw new AppError(409,'VALIDATION_FAILED','Refund cannot make that transition.');if(action!=='reject'&&Number(row.requestedBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The requester cannot approve or pay their own refund.');if(action==='pay'&&Number(row.approvedBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The approver cannot pay the same refund.');const field=action==='approve'?'approved_by':action==='pay'?'paid_by':null;const status=allowed[1];await sequelize.transaction(async transaction=>{await sequelize.query(`UPDATE refunds SET status=:status,${field?`${field}=:userId,`:''}version=version+1 WHERE id=:id AND version=:version`,{replacements:{id,status,userId:actor.userId,version},transaction});if(action==='pay'){await sequelize.query('UPDATE invoices SET paid=GREATEST(0,paid-:amount),balance=LEAST(total,balance+:amount),version=version+1 WHERE id=:invoiceId',{replacements:{amount:row.amount,invoiceId:row.invoiceId},transaction});await createAutomaticJournal({sourceType:'refund',sourceId:id,date:new Date().toISOString().slice(0,10),amount:row.amount,debitCode:'REFUND_EXPENSE',debitName:'Refunds and Adjustments',debitType:'expense',creditCode:'CASH',creditName:'Cash and Bank',creditType:'asset',narration:`Paid refund ${id}`,createdBy:actor.userId},transaction);}});await audit({userId:actor.userId,action,entityType:'refund',entityId:id,context:actor.context});return selectOne('SELECT id,refund_no,status,version FROM refunds WHERE id=:id',{id});}
export async function listFines(){return select(`SELECT f.id,f.student_id,f.fine_type,f.amount,f.reason,f.source_type,f.source_id,f.status,s.registration_no,s.full_name FROM fines f JOIN students s ON s.id=f.student_id ORDER BY f.created_at DESC`,{},['amount']);}
export async function createFine(data,actor){const id=await insertRow('fines',{studentId:data.studentId,fineType:data.type,amount:data.amount,reason:data.reason,sourceType:data.sourceType??null,sourceId:data.sourceId??null,invoiceLineId:null,status:'pending',createdBy:actor.userId,waivedBy:null});await audit({userId:actor.userId,action:'create',entityType:'fine',entityId:id,after:data,context:actor.context});return {id,status:'pending'};}
export async function waiveFine(id,reason,actor){const row=await selectOne("SELECT status,created_by FROM fines WHERE id=:id",{id});if(!row)throw new AppError(404,'NOT_FOUND','Fine not found.');if(row.status!=='pending')throw new AppError(409,'VALIDATION_FAILED','Only pending fines may be waived.');if(Number(row.createdBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The fine creator cannot waive it.');await sequelize.query("UPDATE fines SET status='waived',reason=CONCAT(reason,' | Waived: ',:reason),waived_by=:userId WHERE id=:id",{replacements:{id,reason,userId:actor.userId}});await audit({userId:actor.userId,action:'waive',entityType:'fine',entityId:id,context:actor.context});return {id,status:'waived'};}
export async function invoiceFine(id, data, actor) {
  const fine = await selectOne("SELECT f.id,f.student_id,f.amount,f.status,h.id fee_head_id FROM fines f LEFT JOIN fee_heads h ON h.code='FINE' WHERE f.id=:id", { id }, ['amount']);
  if (!fine) throw new AppError(404, 'NOT_FOUND', 'Fine not found.');
  if (fine.status !== 'pending') throw new AppError(409, 'VALIDATION_FAILED', 'Only pending fines may be invoiced.');
  const feeHead = fine.feeHeadId ?? (await selectOne('SELECT id FROM fee_heads ORDER BY sort_order,id LIMIT 1'))?.id;
  if (!feeHead) throw new AppError(422, 'VALIDATION_FAILED', 'Create a fee head before invoicing fines.');
  const invoice = await createInvoice({ payerType: 'student', payerId: fine.studentId, termId: data.termId ?? null, issueDate: data.issueDate, dueDate: data.dueDate, lines: [{ feeHeadId: feeHead, description: `Fine: ${fine.id}`, amount: fine.amount, sourceType: 'fine', sourceId: fine.id }] }, actor);
  await sequelize.query("UPDATE fines SET status='invoiced',invoice_line_id=(SELECT id FROM invoice_lines WHERE invoice_id=:invoiceId LIMIT 1) WHERE id=:id AND status='pending'", { replacements: { id, invoiceId: invoice.id } });
  return invoice;
}

async function ensureLedgerAccount(code, name, accountType, transaction) {
  const existing = await selectOne('SELECT id FROM chart_of_accounts WHERE code=:code', { code });
  if (existing) return existing.id;
  return insertRow('chart_of_accounts', { code, name, accountType, isPostable: 1, status: 'active' }, transaction);
}

async function createAutomaticJournal({ sourceType, sourceId, date, amount, debitCode, debitName, debitType, creditCode, creditName, creditType, narration, createdBy }, transaction) {
  const existing = await selectOne('SELECT id FROM journal_entries WHERE source_type=:sourceType AND source_id=:sourceId', { sourceType, sourceId });
  if (existing) return existing.id;
  const period = await selectOne("SELECT id FROM fiscal_periods WHERE status='open' AND starts_on<=:date AND ends_on>=:date LIMIT 1", { date });
  if (!period) throw new AppError(409, 'VALIDATION_FAILED', `Create an open fiscal period covering ${date}.`);
  const debit = await ensureLedgerAccount(debitCode, debitName, debitType, transaction);
  const credit = await ensureLedgerAccount(creditCode, creditName, creditType, transaction);
  const entryId = await insertRow('journal_entries', { entryNo: `JE-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`, entryDate: date, fiscalPeriodId: period.id, sourceType, sourceId, narration, status: 'posted', version: 1, createdBy, postedBy: createdBy, postedAt: new Date() }, transaction);
  await insertRow('journal_lines', { journalEntryId: entryId, accountId: debit, debit: amount, credit: 0, memo: narration }, transaction);
  await insertRow('journal_lines', { journalEntryId: entryId, accountId: credit, debit: 0, credit: amount, memo: narration }, transaction);
  return entryId;
}
export async function importBankStatement(data,actor){const id=await insertRow('bank_statement_imports',{bankAccountId:data.bankAccountId??null,fileName:data.fileName,importedBy:actor.userId,lineCount:data.lines.length,status:'imported'});await sequelize.transaction(async transaction=>{for(const line of data.lines){const match=line.bankReference?await sequelize.query("SELECT id FROM payments WHERE bank_reference=:reference AND amount=:amount AND status='verified' LIMIT 1",{replacements:{reference:line.bankReference,amount:line.amount},type:QueryTypes.SELECT,transaction}):[];await insertRow('bank_statement_lines',{importId:id,transactionDate:line.date,bankReference:line.bankReference??null,description:line.description??null,amount:line.amount,paymentId:match[0]?.id??null,matchStatus:match.length?'suggested':'unmatched'},transaction);}});return {id,lineCount:data.lines.length};}
export async function listBankStatementLines(){return select(`SELECT l.id,l.import_id,l.transaction_date,l.bank_reference,l.description,l.amount,l.payment_id,l.match_status,p.receipt_no FROM bank_statement_lines l LEFT JOIN payments p ON p.id=l.payment_id ORDER BY l.id DESC LIMIT 1000`,{},['amount']);}
export async function confirmBankMatch(id,paymentId,actor){const [line,payment]=await Promise.all([selectOne('SELECT id,amount,match_status FROM bank_statement_lines WHERE id=:id',{id},['amount']),selectOne("SELECT id,amount,status,bank_reference FROM payments WHERE id=:paymentId",{paymentId},['amount'])]);if(!line||!payment)throw new AppError(404,'NOT_FOUND','Statement line or payment not found.');if(payment.status!=='verified'||Number(payment.amount)!==Number(line.amount))throw new AppError(422,'VALIDATION_FAILED','Only verified payments with the exact amount can be matched.');await sequelize.query("UPDATE bank_statement_lines SET payment_id=:paymentId,match_status='matched' WHERE id=:id",{replacements:{id,paymentId}});await audit({userId:actor.userId,action:'match',entityType:'bank_statement_line',entityId:id,context:actor.context});return {id,paymentId,matchStatus:'matched'};}

export async function listAccounts(){return select('SELECT id,code,name,account_type,parent_id,is_postable,status FROM chart_of_accounts ORDER BY code');}
export async function createAccount(data,actor){if(data.parentId&&!await selectOne('SELECT id FROM chart_of_accounts WHERE id=:id',{id:data.parentId}))throw new AppError(404,'NOT_FOUND','Parent account not found.');const id=await insertRow('chart_of_accounts',{code:data.code,name:data.name,accountType:data.accountType,parentId:data.parentId??null,isPostable:data.isPostable?1:0,status:'active'});await audit({userId:actor.userId,action:'create',entityType:'chart_of_account',entityId:id,after:data,context:actor.context});return {id,...data};}
export async function listBudgets(){return select(`SELECT b.id,b.name,b.amount,b.spent,b.status,b.version,y.code fiscal_year_code FROM budgets b JOIN fiscal_years y ON y.id=b.fiscal_year_id ORDER BY y.starts_on DESC,b.name`,{},['amount','spent']);}
export async function createBudget(data,actor){const year=await selectOne('SELECT id FROM fiscal_years WHERE id=:id',{id:data.fiscalYearId});if(!year)throw new AppError(404,'NOT_FOUND','Fiscal year not found.');const id=await insertRow('budgets',{fiscalYearId:data.fiscalYearId,departmentId:data.departmentId??null,name:data.name,amount:data.amount,spent:0,status:'draft',version:1,createdBy:actor.userId});await audit({userId:actor.userId,action:'create',entityType:'budget',entityId:id,after:data,context:actor.context});return {id,status:'draft'};}
export async function approveBudget(id,version,actor){const row=await selectOne('SELECT status,version,created_by FROM budgets WHERE id=:id',{id});if(!row)throw new AppError(404,'NOT_FOUND','Budget not found.');if(row.status!=='draft'||row.version!==version)throw new AppError(409,'VERSION_CONFLICT','Only the current draft budget can be approved.');if(Number(row.createdBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The budget creator cannot approve it.');await sequelize.query("UPDATE budgets SET status='approved',version=version+1 WHERE id=:id AND version=:version",{replacements:{id,version}});return selectOne('SELECT id,status,version FROM budgets WHERE id=:id',{id});}
export async function listVendors(){return select('SELECT id,code,name,tax_id,email,phone,address,status FROM vendors ORDER BY name');}
export async function createVendor(data,actor){const id=await insertRow('vendors',{code:data.code,name:data.name,taxId:data.taxId??null,email:data.email??null,phone:data.phone??null,address:data.address??null,status:'active',createdBy:actor.userId});return {id,...data,status:'active'};}
export async function listBills(){return select(`SELECT b.id,b.bill_no,b.bill_date,b.due_date,b.description,b.subtotal,b.tax,b.total,b.paid,b.status,v.code vendor_code,v.name vendor_name FROM bills b JOIN vendors v ON v.id=b.vendor_id ORDER BY b.bill_date DESC,b.id DESC`,{},['subtotal','tax','total','paid']);}
export async function createBill(data,actor){const vendor=await selectOne('SELECT id FROM vendors WHERE id=:id AND status=\'active\'',{id:data.vendorId});if(!vendor)throw new AppError(404,'NOT_FOUND','Vendor not found.');const subtotal=data.lines.reduce((sum,line)=>sum+line.amount,0);const total=subtotal+data.tax;const id=await sequelize.transaction(async transaction=>{const billId=await insertRow('bills',{vendorId:data.vendorId,billNo:data.billNo,billDate:data.billDate,dueDate:data.dueDate??null,description:data.description,subtotal,tax:data.tax,total,paid:0,status:'draft',createdBy:actor.userId},transaction);for(const line of data.lines)await insertRow('bill_lines',{billId,description:line.description,amount:line.amount,expenseAccountId:line.expenseAccountId??null},transaction);return billId;});await audit({userId:actor.userId,action:'create',entityType:'bill',entityId:id,after:data,context:actor.context});return {id,status:'draft',total};}
export async function approveBill(id,actor){const bill=await selectOne("SELECT id,status,total,created_by FROM bills WHERE id=:id",{id},['total']);if(!bill)throw new AppError(404,'NOT_FOUND','Bill not found.');if(bill.status!=='draft')throw new AppError(409,'VALIDATION_FAILED','Only draft bills can be approved.');if(Number(bill.createdBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The bill creator cannot approve it.');await sequelize.query("UPDATE bills SET status='approved',approved_by=:userId WHERE id=:id AND status='draft'",{replacements:{id,userId:actor.userId}});return selectOne('SELECT id,status,total FROM bills WHERE id=:id',{id},['total']);}
export async function listFiscalPeriods(){return select('SELECT p.id,p.code,p.starts_on,p.ends_on,p.status,y.id fiscal_year_id,y.code fiscal_year_code FROM fiscal_periods p JOIN fiscal_years y ON y.id=p.fiscal_year_id ORDER BY p.starts_on DESC');}
export async function listFiscalYears(){return select('SELECT id,code,starts_on,ends_on,status FROM fiscal_years ORDER BY starts_on DESC');}
export async function createFiscalYear(data,actor){const id=await insertRow('fiscal_years',{code:data.code,startsOn:data.startsOn,endsOn:data.endsOn,status:'open'});await audit({userId:actor.userId,action:'create',entityType:'fiscal_year',entityId:id,after:data,context:actor.context});return {id,...data,status:'open'};}
export async function createFiscalPeriod(data,actor){const year=await selectOne('SELECT starts_on,ends_on FROM fiscal_years WHERE id=:id AND status=\'open\'',{id:data.fiscalYearId});if(!year||data.startsOn<year.startsOn||data.endsOn>year.endsOn)throw new AppError(422,'VALIDATION_FAILED','Period dates must fall within an open fiscal year.');const id=await insertRow('fiscal_periods',{fiscalYearId:data.fiscalYearId,code:data.code,startsOn:data.startsOn,endsOn:data.endsOn,status:'open'});await audit({userId:actor.userId,action:'create',entityType:'fiscal_period',entityId:id,after:data,context:actor.context});return {id,...data,status:'open'};}
export async function createJournal(data,actor){const totalDebit=data.lines.reduce((sum,line)=>sum+line.debit,0);const totalCredit=data.lines.reduce((sum,line)=>sum+line.credit,0);if(data.lines.length<2||Math.abs(totalDebit-totalCredit)>0.005)throw new AppError(422,'VALIDATION_FAILED','Journal requires at least two balanced lines.');const period=await selectOne("SELECT id FROM fiscal_periods WHERE id=:id AND status='open' AND starts_on<=:date AND ends_on>=:date",{id:data.fiscalPeriodId,date:data.entryDate});if(!period)throw new AppError(422,'VALIDATION_FAILED','Entry date must fall within the selected open fiscal period.');for(const line of data.lines){const account=await selectOne("SELECT id FROM chart_of_accounts WHERE id=:id AND status='active' AND is_postable=1",{id:line.accountId});if(!account)throw new AppError(422,'VALIDATION_FAILED','Every journal line must use an active, postable account.');if(line.debit>0&&line.credit>0)throw new AppError(422,'VALIDATION_FAILED','A line cannot contain both debit and credit.');}
const entryNo=`JE-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0,6).toUpperCase()}`;const id=await sequelize.transaction(async transaction=>{const journalId=await insertRow('journal_entries',{entryNo,entryDate:data.entryDate,fiscalPeriodId:data.fiscalPeriodId,sourceType:null,sourceId:null,narration:data.narration,status:'draft',version:1,createdBy:actor.userId},transaction);for(const line of data.lines)await insertRow('journal_lines',{journalEntryId:journalId,accountId:line.accountId,debit:line.debit,credit:line.credit,costCenterId:line.costCenterId??null,memo:line.memo??null},transaction);return journalId;});await audit({userId:actor.userId,action:'create',entityType:'journal_entry',entityId:id,after:{entryNo,narration:data.narration,totalDebit},context:actor.context});return {id,entryNo,status:'draft',debitTotal:totalDebit,creditTotal:totalCredit};}
export async function createPayrollJournal(runId,actor){const run=await selectOne('SELECT id,month,status,gross_total,net_total,deductions_total,tax_total,version FROM payroll_runs WHERE id=:id',{id:runId},['grossTotal','netTotal','deductionsTotal','taxTotal']);if(!run)throw new AppError(404,'NOT_FOUND','Payroll run not found.');if(run.status!=='approved')throw new AppError(409,'VALIDATION_FAILED','Only an approved payroll run can be sent to Finance.');const existing=await selectOne("SELECT id,entry_no,status FROM journal_entries WHERE source_type='payroll_run' AND source_id=:id",{id:runId});if(existing)return existing;const [year,month]=run.month.split('-');const entryDate=new Date(Date.UTC(Number(year),Number(month),0)).toISOString().slice(0,10);const period=await selectOne("SELECT id FROM fiscal_periods WHERE status='open' AND starts_on<=:date AND ends_on>=:date",{date:entryDate});if(!period)throw new AppError(409,'VALIDATION_FAILED','Create an open fiscal period covering this payroll month-end.');const expense=await selectOne("SELECT id FROM chart_of_accounts WHERE code='PAYROLL_EXPENSE' AND account_type='expense' AND is_postable=1 AND status='active'",{});const liability=await selectOne("SELECT id FROM chart_of_accounts WHERE code='PAYROLL_PAYABLE' AND account_type='liability' AND is_postable=1 AND status='active'",{});if(!expense||!liability)throw new AppError(409,'VALIDATION_FAILED','Add postable PAYROLL_EXPENSE and PAYROLL_PAYABLE accounts before sending payroll to Finance.');const lines=[{accountId:expense.id,debit:run.grossTotal,credit:0,memo:`Payroll ${run.month}`},{accountId:liability.id,debit:0,credit:run.grossTotal,memo:`Net pay, tax and deductions for ${run.month}`}];const createdEntry=await createJournal({entryDate,fiscalPeriodId:period.id,narration:`Payroll run ${run.month}`,lines},actor);await sequelize.query("UPDATE journal_entries SET source_type='payroll_run',source_id=:runId WHERE id=:id",{replacements:{runId,id:createdEntry.id}});return createdEntry;}
export async function postJournal(id,actor){const result=await sequelize.transaction(async transaction=>{const [row]=await sequelize.query('SELECT id,entry_no,status,created_by,fiscal_period_id,source_type,source_id FROM journal_entries WHERE id=:id FOR UPDATE',{replacements:{id},type:QueryTypes.SELECT,transaction});if(!row)throw new AppError(404,'NOT_FOUND','Journal entry not found.');if(row.status!=='draft')throw new AppError(409,'VALIDATION_FAILED','Only draft journals can be posted.');if(Number(row.created_by)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The journal creator cannot post it.');const [period]=await sequelize.query("SELECT status FROM fiscal_periods WHERE id=:id FOR UPDATE",{replacements:{id:row.fiscal_period_id},type:QueryTypes.SELECT,transaction});if(period?.status!=='open')throw new AppError(409,'VALIDATION_FAILED','Journal period is not open.');const [totals]=await sequelize.query('SELECT COALESCE(SUM(debit),0) debit,COALESCE(SUM(credit),0) credit,COUNT(*) lines FROM journal_lines WHERE journal_entry_id=:id',{replacements:{id},type:QueryTypes.SELECT,transaction});if(Number(totals.lines)<2||Math.abs(Number(totals.debit)-Number(totals.credit))>0.005)throw new AppError(422,'VALIDATION_FAILED','Journal is not balanced.');await sequelize.query("UPDATE journal_entries SET status='posted',posted_by=:userId,posted_at=NOW(3),version=version+1 WHERE id=:id AND status='draft'",{replacements:{id,userId:actor.userId},transaction});if(row.source_type==='payroll_run'){await sequelize.query("UPDATE payroll_runs SET status='posted',posted_at=NOW(3),version=version+1 WHERE id=:runId AND status='approved'",{replacements:{runId:row.source_id},transaction});await sequelize.query("UPDATE payslips SET status='posted' WHERE payroll_run_id=:runId AND status='approved'",{replacements:{runId:row.source_id},transaction});}return {id,entryNo:row.entry_no,status:'posted'};});await audit({userId:actor.userId,action:'post',entityType:'journal_entry',entityId:id,after:{status:'posted'},context:actor.context});return result;}
export async function reverseJournal(id,reason,actor){const original=await selectOne("SELECT id,entry_no,entry_date,fiscal_period_id,created_by,status FROM journal_entries WHERE id=:id",{id});if(!original)throw new AppError(404,'NOT_FOUND','Journal entry not found.');if(original.status!=='posted')throw new AppError(409,'VALIDATION_FAILED','Only posted journals can be reversed.');if(Number(original.createdBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The journal creator cannot reverse it.');const period=await selectOne("SELECT id FROM fiscal_periods WHERE id=:id AND status='open' AND starts_on<=:date AND ends_on>=:date",{id:original.fiscalPeriodId,date:original.entryDate});if(!period)throw new AppError(409,'VALIDATION_FAILED','The journal period is not open for reversal.');const lines=await select('SELECT account_id,debit,credit,cost_center_id,memo FROM journal_lines WHERE journal_entry_id=:id',{id},['debit','credit']);const reverse=await createJournal({entryDate:original.entryDate,fiscalPeriodId:original.fiscalPeriodId,narration:`Reversal of ${original.entryNo}: ${reason}`,lines:lines.map(line=>({accountId:line.accountId,debit:line.credit,credit:line.debit,costCenterId:line.costCenterId,memo:line.memo}))},actor);await sequelize.query("UPDATE journal_entries SET status='reversed',version=version+1 WHERE id=:id",{replacements:{id}});await audit({userId:actor.userId,action:'reverse',entityType:'journal_entry',entityId:id,after:{reversalId:reverse.id,reason},context:actor.context});return {...reverse,reverses:id};}

export async function financeReport(name,filters={}){
  if(name==='trial-balance')return select(`SELECT a.code,a.name,a.account_type,SUM(l.debit) debit,SUM(l.credit) credit,SUM(l.debit-l.credit) balance FROM chart_of_accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries j ON j.id=l.journal_entry_id AND j.status='posted' WHERE (:fromDate IS NULL OR j.entry_date>=:fromDate) AND (:toDate IS NULL OR j.entry_date<=:toDate) GROUP BY a.id ORDER BY a.code`,filters,['debit','credit','balance']);
  if(name==='income-statement')return select(`SELECT a.code,a.name,a.account_type,SUM(IF(a.account_type='revenue',l.credit-l.debit,l.debit-l.credit)) amount FROM chart_of_accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries j ON j.id=l.journal_entry_id AND j.status='posted' WHERE a.account_type IN ('revenue','expense') AND (:fromDate IS NULL OR j.entry_date>=:fromDate) AND (:toDate IS NULL OR j.entry_date<=:toDate) GROUP BY a.id ORDER BY a.account_type,a.code`,filters,['amount']);
  if(name==='balance-sheet')return select(`SELECT a.code,a.name,a.account_type,SUM(IF(a.account_type='asset',l.debit-l.credit,l.credit-l.debit)) balance FROM chart_of_accounts a JOIN journal_lines l ON l.account_id=a.id JOIN journal_entries j ON j.id=l.journal_entry_id AND j.status='posted' WHERE a.account_type IN ('asset','liability','equity') AND (:toDate IS NULL OR j.entry_date<=:toDate) GROUP BY a.id ORDER BY a.account_type,a.code`,filters,['balance']);
  if(name==='aging')return select(`SELECT CASE WHEN DATEDIFF(CURRENT_DATE,due_date)<=30 THEN '0-30' WHEN DATEDIFF(CURRENT_DATE,due_date)<=60 THEN '31-60' WHEN DATEDIFF(CURRENT_DATE,due_date)<=90 THEN '61-90' ELSE '90+' END bucket,COUNT(*) invoice_count,SUM(balance) amount FROM invoices WHERE balance>0 AND status<>'cancelled' AND due_date<CURRENT_DATE GROUP BY bucket ORDER BY FIELD(bucket,'0-30','31-60','61-90','90+')`,{},['amount']);
  if(name==='defaulters')return select(`SELECT i.invoice_no,i.payer_type,i.payer_id,i.due_date,i.balance,COALESCE(s.registration_no,a.application_no) payer_reference,COALESCE(s.full_name,JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName'))) payer_name,DATEDIFF(CURRENT_DATE,i.due_date) days_overdue FROM invoices i LEFT JOIN students s ON i.payer_type='student' AND s.id=i.payer_id LEFT JOIN admission_applications a ON i.payer_type='applicant' AND a.id=i.payer_id WHERE i.balance>0 AND i.status<>'cancelled' AND i.due_date<CURRENT_DATE ORDER BY i.due_date`,{},['balance']);
  if(name==='collections')return select(`SELECT paid_on,method,COUNT(*) payment_count,SUM(amount) amount FROM payments WHERE status='verified' AND (:fromDate IS NULL OR paid_on>=:fromDate) AND (:toDate IS NULL OR paid_on<=:toDate) GROUP BY paid_on,method ORDER BY paid_on DESC,method`,filters,['amount']);
  if(name==='scholarships')return select(`SELECT s.code,s.name,COUNT(a.id) award_count,COALESCE(SUM(a.value),0) awarded_value FROM scholarship_schemes s LEFT JOIN scholarship_awards a ON a.scheme_id=s.id AND a.status='active' GROUP BY s.id ORDER BY s.name`,{},['awardedValue']);
  throw new AppError(404,'NOT_FOUND','Finance report not found.');
}
export async function verifyPayment(id,decision,actor) {
  const payment=await selectOne('SELECT id,status,created_by,amount,paid_on FROM payments WHERE id=:id',{id},['amount']);
  if(!payment)throw new AppError(404,'NOT_FOUND','Payment not found');
  if(payment.status!=='pending_verification')throw new AppError(409,'VALIDATION_FAILED','Only pending payments can be reviewed.');
  if(Number(payment.createdBy)===Number(actor.userId))throw new AppError(403,'SOD_VIOLATION','The recorder cannot verify their own payment.');
  await sequelize.transaction(async transaction=>{
    await sequelize.query('UPDATE payments SET status=:status,verified_by=:userId,verified_at=NOW(3) WHERE id=:id AND status=\'pending_verification\'',{replacements:{id,status:decision,userId:actor.userId},transaction});
    if(decision==='verified'){
      const allocations=await sequelize.query('SELECT invoice_id,amount FROM payment_allocations WHERE payment_id=:id',{replacements:{id},type:QueryTypes.SELECT,transaction});
      for(const item of allocations)await sequelize.query(`UPDATE invoices SET paid=paid+:amount,status=IF(GREATEST(0,balance-:amount)<=0,'paid','partially_paid'),balance=GREATEST(0,balance-:amount),version=version+1 WHERE id=:id`,{replacements:{id:item.invoice_id,amount:item.amount},transaction});
      const payer=await sequelize.query('SELECT payer_type,payer_id FROM payments WHERE id=:id',{replacements:{id},type:QueryTypes.SELECT,transaction});
      if(payer[0]?.payer_type==='applicant')await sequelize.query("UPDATE admission_applications SET fee_status='paid',fee_reference=(SELECT receipt_no FROM payments WHERE id=:id) WHERE id=:applicationId AND EXISTS (SELECT 1 FROM invoices i JOIN payment_allocations a ON a.invoice_id=i.id WHERE a.payment_id=:id AND i.payer_type='applicant' AND i.payer_id=:applicationId AND i.balance=0)",{replacements:{id,applicationId:payer[0].payer_id},transaction});
      if(payer[0]?.payer_type==='student')await sequelize.query("UPDATE challans c JOIN invoices i ON i.id=c.invoice_id JOIN payment_allocations a ON a.invoice_id=i.id SET c.status='paid' WHERE a.payment_id=:id AND i.balance=0",{replacements:{id},transaction});
      await createAutomaticJournal({ sourceType: 'payment', sourceId: id, date: payment.paidOn ?? new Date().toISOString().slice(0, 10), amount: payment.amount, debitCode: 'CASH', debitName: 'Cash and Bank', debitType: 'asset', creditCode: 'TUITION_REVENUE', creditName: 'Tuition Revenue', creditType: 'revenue', narration: `Verified payment ${payment.id}`, createdBy: actor.userId }, transaction);
    } else {const payer=await sequelize.query('SELECT payer_type,payer_id FROM payments WHERE id=:id',{replacements:{id},type:QueryTypes.SELECT,transaction});if(payer[0]?.payer_type==='applicant')await sequelize.query("UPDATE admission_applications SET fee_status='unpaid' WHERE id=:id AND fee_status='pending'",{replacements:{id:payer[0].payer_id},transaction});}
  });
  await audit({userId:actor.userId,action:decision,entityType:'payment',entityId:id,context:actor.context});
  return selectOne('SELECT id,receipt_no,status,verified_by,verified_at FROM payments WHERE id=:id',{id});
}

/** Approved fee structure for each public programme (or one programme by code). */
export async function listFeeStructures({ program } = {}) {
  const structures = await select(`SELECT fs.id, fs.name, fs.basis, fs.academic_year_label, p.code AS program_code, p.name AS program_name,
      p.total_semesters, dl.name AS level_name
    FROM fee_structures fs JOIN programs p ON p.id = fs.program_id JOIN degree_levels dl ON dl.id = p.degree_level_id
    WHERE fs.status = 'approved' AND p.is_public = 1 AND p.status = 'active' ${program ? 'AND p.code = :program' : ''}
    ORDER BY dl.sort_order, p.name`, { program });
  if (structures.length === 0) return [];
  const lines = await select(`SELECT l.fee_structure_id, h.code, h.name, h.is_one_time, h.is_refundable, l.amount
    FROM fee_structure_lines l JOIN fee_heads h ON h.id = l.fee_head_id
    WHERE l.fee_structure_id IN (:ids) ORDER BY h.sort_order`, { ids: structures.map((structure) => structure.id) }, ['amount']);
  return structures.map(({ id, ...structure }) => {
    const own = lines.filter((line) => line.feeStructureId === id).map(({ feeStructureId, ...line }) => line);
    const oneTime = own.filter((line) => line.isOneTime);
    const perSemester = own.filter((line) => !line.isOneTime);
    const semesterTotal = perSemester.reduce((sum, line) => sum + line.amount, 0);
    const oneTimeTotal = oneTime.reduce((sum, line) => sum + line.amount, 0);
    return {
      ...structure,
      oneTime,
      perSemester,
      semesterTotal,
      oneTimeTotal,
      firstSemesterTotal: semesterTotal + oneTimeTotal,
      programTotal: semesterTotal * structure.totalSemesters + oneTimeTotal,
    };
  });
}

export async function listPublicScholarships() {
  return select(`SELECT id,code, name, scheme_type, funding_source, value_type, value, summary, eligibility, how_to_apply, renewal_min_cgpa
    FROM scholarship_schemes WHERE is_public = 1 AND status = 'active' ORDER BY FIELD(scheme_type, 'merit', 'need_based', 'external', 'sports', 'hafiz', 'employee_ward'), value DESC`, {}, ['value', 'renewalMinCgpa']);
}
