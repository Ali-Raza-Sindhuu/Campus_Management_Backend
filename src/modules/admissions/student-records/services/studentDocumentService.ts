import { QueryTypes, type Transaction } from 'sequelize';
import { ApplicationDocument } from '../../../../models/index.js';
import { StudentDocument } from '../../../../models/studentSIS.js';
import { audit } from '../../../../services/admission/auditLog.js';

export async function linkVerifiedAdmissionDocuments(input: { studentUserId: number; applicationId: number; actorId: number | null; transaction: Transaction }): Promise<StudentDocument[]> {
  const documents = await ApplicationDocument.findAll({ where: { applicationId: input.applicationId, isActive: true, verificationStatus: 'VERIFIED' }, transaction: input.transaction });
  const linked: StudentDocument[] = [];
  for (const document of documents) {
    const [row] = await StudentDocument.findOrCreate({
      where: { sourceApplicationDocumentId: document.id },
      defaults: {
        studentUserId: input.studentUserId, documentType: document.documentType, storageKey: document.filePath,
        originalName: document.originalFilename, mimeType: document.mimeType, sizeBytes: document.fileSize, version: 1,
        status: 'VERIFIED', originalSighted: document.verificationMode === 'ORIGINAL_SIGHTED', expiryDate: document.expiresAt,
        verifierId: document.verifiedBy, notes: document.verificationRemarks, sourceApplicationDocumentId: document.id,
      }, transaction: input.transaction,
    });
    linked.push(row);
  }
  if (linked.length) await audit(input.actorId, 'SIS_ADMISSION_DOCUMENTS_LINKED', 'StudentDocument', linked[0].id, { applicationId: input.applicationId, count: linked.length }, input.transaction);
  return linked;
}

export async function missingDocuments(studentUserId: number): Promise<Array<{ documentType: string; reason: string }>> {
  const rows = await (await import('../../../../db/connection.js')).sequelize.query<{ documentType: string; required: number }>(`SELECT DISTINCT dt.code AS documentType, ci.is_required AS required FROM student_admission_records sar JOIN admission_document_checklist_items ci ON ci.program_admission_session_id=(SELECT program_admission_session_id FROM admission_applications WHERE id=sar.application_id) JOIN admission_document_types dt ON dt.id=ci.document_type_id WHERE sar.student_user_id=:studentUserId AND ci.is_required=1`, { replacements: { studentUserId }, type: QueryTypes.SELECT });
  const documents = await StudentDocument.findAll({ where: { studentUserId } });
  return rows.filter((required) => { const matches = documents.filter((document) => document.documentType === required.documentType); return !matches.some((document) => document.status === 'VERIFIED' && (!document.expiryDate || new Date(document.expiryDate).getTime() >= Date.now())); }).map((row) => ({ documentType: row.documentType, reason: documents.some((document) => document.documentType === row.documentType && document.expiryDate && new Date(document.expiryDate).getTime() < Date.now()) ? 'EXPIRED' : 'MISSING' }));
}
