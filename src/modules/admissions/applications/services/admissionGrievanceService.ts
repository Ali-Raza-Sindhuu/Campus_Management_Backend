import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, ApplicationDocument } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { requestAmendment } from './admissionTestMarksService.js';
import { requestAdmissionRefund } from './admissionPaymentService.js';

export type GrievanceType = 'MERIT_CALCULATION' | 'DOCUMENT_REJECTION' | 'TEST_MARKS_RECHECK' | 'INTERVIEW' | 'FEE_OR_REFUND' | 'OTHER';
export type GrievanceStatus = 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED' | 'ESCALATED';

export class AdmissionGrievanceError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

async function escalateOverdue(transaction: Transaction): Promise<number> {
  const [result] = await sequelize.query(
    `UPDATE admission_grievances
        SET status='ESCALATED', escalated_at=COALESCE(escalated_at,NOW()), updated_at=NOW()
      WHERE status IN ('OPEN','UNDER_REVIEW') AND sla_due_at < NOW()`,
    { type: QueryTypes.UPDATE, transaction },
  );
  return Number((result as unknown as { affectedRows?: number })?.affectedRows ?? 0);
}

export async function createGrievance(input: {
  applicationId: number;
  type: GrievanceType;
  description: string;
  attachments?: unknown[];
  assignedTo?: number | null;
  actorId: number | null;
}): Promise<Record<string, unknown>> {
  const transaction = await sequelize.transaction();
  try {
    const application = await AdmissionApplication.findByPk(input.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new AdmissionGrievanceError(404, 'Application not found.');
    if (!input.description.trim()) throw new AdmissionGrievanceError(422, 'Description is required.');
    const typeRows = await sequelize.query<{ id: number; slaHours: number }>(
      `SELECT id, sla_hours AS slaHours FROM admission_grievance_types WHERE code=:code AND is_active=1`,
      { replacements: { code: input.type }, type: QueryTypes.SELECT, transaction },
    );
    const slaHours = Number(typeRows[0]?.slaHours ?? 72);
    const [insert] = await sequelize.query(
      `INSERT INTO admission_grievances
       (application_id,applicant_id,type,description,attachments,status,assigned_to,sla_due_at,created_by,updated_by,created_at,updated_at)
       VALUES (:applicationId,:applicantId,:type,:description,:attachments,'OPEN',:assignedTo,DATE_ADD(NOW(),INTERVAL :slaHours HOUR),:actorId,:actorId,NOW(),NOW())`,
      {
        replacements: {
          applicationId: input.applicationId,
          applicantId: application.applicantId ?? null,
          type: input.type,
          description: input.description.trim(),
          attachments: JSON.stringify(input.attachments ?? []),
          assignedTo: input.assignedTo ?? null,
          slaHours,
          actorId: input.actorId,
        },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
    const grievanceId = Number((insert as unknown as { insertId?: number }).insertId);
    await audit(input.actorId, 'ADMISSION_GRIEVANCE_CREATED', 'AdmissionGrievance', grievanceId, { applicationId: input.applicationId, type: input.type }, transaction);
    await transaction.commit();
    return getGrievance(grievanceId, true);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function getGrievance(grievanceId: number, includeInternal = false): Promise<Record<string, unknown>> {
  const transaction = await sequelize.transaction();
  try {
    await escalateOverdue(transaction);
    const rows = await sequelize.query<Record<string, unknown>>(
      `SELECT g.*, applicant.name AS applicantName, applicant.email AS applicantEmail
         FROM admission_grievances g
         LEFT JOIN admission_applications application ON application.id=g.application_id
         LEFT JOIN admission_applicants applicant ON applicant.id=application.applicant_id
        WHERE g.id=:id`,
      { replacements: { id: grievanceId }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows[0]) throw new AdmissionGrievanceError(404, 'Grievance not found.');
    const comments = await sequelize.query<Record<string, unknown>>(
      `SELECT id,author_id AS authorId,comment,is_internal AS isInternal,created_at AS createdAt
         FROM admission_grievance_comments
        WHERE grievance_id=:id ${includeInternal ? '' : 'AND is_internal=0'}
        ORDER BY created_at ASC,id ASC`,
      { replacements: { id: grievanceId }, type: QueryTypes.SELECT, transaction },
    );
    const followups = await sequelize.query<Record<string, unknown>>(
      `SELECT id,action_type AS actionType,reference_type AS referenceType,reference_id AS referenceId,status,result,created_at AS createdAt
         FROM admission_grievance_followups WHERE grievance_id=:id ORDER BY id ASC`,
      { replacements: { id: grievanceId }, type: QueryTypes.SELECT, transaction },
    );
    await transaction.commit();
    return { ...rows[0], comments, followups };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function listGrievances(input: {
  status?: GrievanceStatus;
  type?: GrievanceType;
  assignedTo?: number;
  overdue?: boolean;
  applicationId?: number;
  page: number;
  pageSize: number;
}): Promise<{ items: Record<string, unknown>[]; total: number; page: number; pageSize: number }> {
  const transaction = await sequelize.transaction();
  try {
    await escalateOverdue(transaction);
    const conditions: string[] = [];
    const replacements: Record<string, unknown> = { limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
    if (input.status) { conditions.push('g.status=:status'); replacements.status = input.status; }
    if (input.type) { conditions.push('g.type=:type'); replacements.type = input.type; }
    if (input.assignedTo) { conditions.push('g.assigned_to=:assignedTo'); replacements.assignedTo = input.assignedTo; }
    if (input.applicationId) { conditions.push('g.application_id=:applicationId'); replacements.applicationId = input.applicationId; }
    if (input.overdue) { conditions.push("g.sla_due_at<NOW() AND g.status IN ('OPEN','UNDER_REVIEW','ESCALATED')"); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [items, totals] = await Promise.all([
      sequelize.query<Record<string, unknown>>(
        `SELECT g.*,applicant.name AS applicantName
           FROM admission_grievances g
           LEFT JOIN admission_applications application ON application.id=g.application_id
           LEFT JOIN admission_applicants applicant ON applicant.id=application.applicant_id
          ${where} ORDER BY g.sla_due_at ASC,g.id DESC LIMIT :limit OFFSET :offset`,
        { replacements, type: QueryTypes.SELECT, transaction },
      ),
      sequelize.query<{ total: number }>(
        `SELECT COUNT(*) AS total FROM admission_grievances g ${where}`,
        { replacements, type: QueryTypes.SELECT, transaction },
      ),
    ]);
    await transaction.commit();
    return { items, total: Number(totals[0]?.total ?? 0), page: input.page, pageSize: input.pageSize };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function assignGrievance(grievanceId: number, assignedTo: number, actorId: number | null): Promise<Record<string, unknown>> {
  const transaction = await sequelize.transaction();
  try {
    await sequelize.query('SELECT id FROM admission_grievances WHERE id=:id FOR UPDATE', { replacements: { id: grievanceId }, type: QueryTypes.SELECT, transaction });
    await sequelize.query('UPDATE admission_grievances SET assigned_to=:assignedTo,updated_by=:actorId,updated_at=NOW() WHERE id=:id', { replacements: { assignedTo, actorId, id: grievanceId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADMISSION_GRIEVANCE_ASSIGNED', 'AdmissionGrievance', grievanceId, { assignedTo }, transaction);
    await transaction.commit();
    return getGrievance(grievanceId, true);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function commentGrievance(input: { grievanceId: number; comment: string; isInternal: boolean; actorId: number | null }): Promise<Record<string, unknown>> {
  if (!input.comment.trim()) throw new AdmissionGrievanceError(422, 'Comment is required.');
  const transaction = await sequelize.transaction();
  try {
    const exists = await sequelize.query<{ id: number }>('SELECT id FROM admission_grievances WHERE id=:id FOR UPDATE', { replacements: { id: input.grievanceId }, type: QueryTypes.SELECT, transaction });
    if (!exists[0]) throw new AdmissionGrievanceError(404, 'Grievance not found.');
    await sequelize.query(
      `INSERT INTO admission_grievance_comments (grievance_id,author_id,comment,is_internal,created_at,updated_at)
       VALUES (:grievanceId,:actorId,:comment,:isInternal,NOW(),NOW())`,
      { replacements: { grievanceId: input.grievanceId, actorId: input.actorId, comment: input.comment.trim(), isInternal: input.isInternal }, type: QueryTypes.INSERT, transaction },
    );
    await audit(input.actorId, 'ADMISSION_GRIEVANCE_COMMENTED', 'AdmissionGrievance', input.grievanceId, { isInternal: input.isInternal }, transaction);
    await transaction.commit();
    return getGrievance(input.grievanceId, true);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function changeGrievanceStatus(input: {
  grievanceId: number;
  status: 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED' | 'ESCALATED';
  decisionNote?: string;
  actorId: number | null;
}): Promise<Record<string, unknown>> {
  const transaction = await sequelize.transaction();
  try {
    const rows = await sequelize.query<{ status: GrievanceStatus }>('SELECT status FROM admission_grievances WHERE id=:id FOR UPDATE', { replacements: { id: input.grievanceId }, type: QueryTypes.SELECT, transaction });
    if (!rows[0]) throw new AdmissionGrievanceError(404, 'Grievance not found.');
    const current = rows[0].status;
    if (current === 'RESOLVED' || current === 'REJECTED') throw new AdmissionGrievanceError(409, 'A terminal grievance status cannot be changed.');
    if (['RESOLVED', 'REJECTED'].includes(input.status) && !input.decisionNote?.trim()) throw new AdmissionGrievanceError(422, 'A decision note is required.');
    await sequelize.query(
      `UPDATE admission_grievances
          SET status=:status, decision_note=:decisionNote,
              resolved_at=CASE WHEN :status IN ('RESOLVED','REJECTED') THEN NOW() ELSE resolved_at END,
              escalated_at=CASE WHEN :status='ESCALATED' THEN COALESCE(escalated_at,NOW()) ELSE escalated_at END,
              updated_by=:actorId,updated_at=NOW()
        WHERE id=:id`,
      { replacements: { id: input.grievanceId, status: input.status, decisionNote: input.decisionNote?.trim() ?? null, actorId: input.actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(input.actorId, `ADMISSION_GRIEVANCE_${input.status}`, 'AdmissionGrievance', input.grievanceId, { decisionNote: input.decisionNote?.trim() ?? null }, transaction);
    await transaction.commit();
    return getGrievance(input.grievanceId, true);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function triggerGrievanceFollowup(input: {
  grievanceId: number;
  actorId: number | null;
  payload: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const transaction = await sequelize.transaction();
  try {
    const rows = await sequelize.query<{ applicationId: number; type: GrievanceType }>(
      'SELECT application_id AS applicationId,type FROM admission_grievances WHERE id=:id FOR UPDATE',
      { replacements: { id: input.grievanceId }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows[0]) throw new AdmissionGrievanceError(404, 'Grievance not found.');
    let actionType = 'OTHER';
    let referenceType = 'AdmissionGrievance';
    let referenceId: number | null = null;
    let result: Record<string, unknown> = {};

    if (rows[0].type === 'TEST_MARKS_RECHECK') {
      actionType = 'TEST_MARK_AMENDMENT_REQUEST';
      referenceType = 'AdmissionTestMarkAmendment';
      const sessionId = Number(input.payload.sessionId);
      const rollNumber = String(input.payload.rollNumber ?? '');
      const newMarks = input.payload.newMarks == null ? null : Number(input.payload.newMarks);
      const newIsAbsent = Boolean(input.payload.newIsAbsent);
      await requestAmendment(sessionId, rollNumber, newMarks, newIsAbsent, String(input.payload.reason ?? 'Applicant grievance recheck'), input.actorId);
      const amendment = await sequelize.query<{ id: number }>(
        'SELECT id FROM admission_test_mark_amendments WHERE requested_by=:actorId ORDER BY id DESC LIMIT 1',
        { replacements: { actorId: input.actorId }, type: QueryTypes.SELECT, transaction },
      );
      referenceId = amendment[0]?.id ?? null;
      result = { sessionId, rollNumber, newMarks, newIsAbsent };
    } else if (rows[0].type === 'DOCUMENT_REJECTION') {
      actionType = 'DOCUMENT_REOPEN';
      referenceType = 'ApplicationDocument';
      const documentId = Number(input.payload.documentId);
      const document = await ApplicationDocument.findByPk(documentId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!document || document.applicationId !== rows[0].applicationId) throw new AdmissionGrievanceError(404, 'Document not found for this application.');
      await document.update({ verificationStatus: 'PENDING', verifiedBy: null, verifiedAt: null, reasonCode: null, verificationRemarks: 'Reopened by grievance follow-up.' }, { transaction });
      referenceId = document.id;
      result = { documentId, status: 'PENDING' };
    } else if (rows[0].type === 'FEE_OR_REFUND') {
      actionType = input.payload.action === 'PAYMENT_REVIEW' ? 'PAYMENT_REVIEW' : 'REFUND_REQUEST';
      referenceType = actionType === 'REFUND_REQUEST' ? 'RefundRequest' : 'FeePayment';
      if (actionType === 'REFUND_REQUEST') {
        const reason = String(input.payload.reason ?? 'OTHER');
        const refund = await requestAdmissionRefund({
          applicationId: rows[0].applicationId,
          reason: reason as 'OTHER',
          effectiveDate: input.payload.effectiveDate ? String(input.payload.effectiveDate) : undefined,
          actorId: input.actorId,
        });
        referenceId = Number(refund.id);
        result = { refundId: referenceId };
      } else {
        const paymentId = Number(input.payload.paymentId);
        const [update] = await sequelize.query(
          'UPDATE fee_payments SET status=\'PENDING_VERIFICATION\',rejection_reason=:reason,updated_at=NOW() WHERE id=:paymentId AND application_id=:applicationId',
          { replacements: { paymentId, applicationId: rows[0].applicationId, reason: 'Grievance payment review requested' }, type: QueryTypes.UPDATE, transaction },
        );
        void update;
        referenceId = paymentId;
        result = { paymentId };
      }
    }

    await sequelize.query(
      `INSERT INTO admission_grievance_followups
       (grievance_id,action_type,reference_type,reference_id,status,result,created_by,created_at,updated_at)
       VALUES (:grievanceId,:actionType,:referenceType,:referenceId,'CREATED',:result,:actorId,NOW(),NOW())`,
      {
        replacements: { grievanceId: input.grievanceId, actionType, referenceType, referenceId, result: JSON.stringify(result), actorId: input.actorId },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
    await audit(input.actorId, 'ADMISSION_GRIEVANCE_FOLLOWUP_CREATED', 'AdmissionGrievance', input.grievanceId, { actionType, referenceType, referenceId }, transaction);
    await transaction.commit();
    return getGrievance(input.grievanceId, true);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function grievanceSummary(): Promise<Record<string, unknown>> {
  const transaction = await sequelize.transaction();
  try {
    await escalateOverdue(transaction);
    const statuses = await sequelize.query<{ status: string; count: number }>(
      'SELECT status,COUNT(*) AS count FROM admission_grievances GROUP BY status',
      { type: QueryTypes.SELECT, transaction },
    );
    const overdue = await sequelize.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM admission_grievances WHERE sla_due_at<NOW() AND status IN ('OPEN','UNDER_REVIEW','ESCALATED')",
      { type: QueryTypes.SELECT, transaction },
    );
    await transaction.commit();
    return { byStatus: statuses, overdue: Number(overdue[0]?.count ?? 0) };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}
