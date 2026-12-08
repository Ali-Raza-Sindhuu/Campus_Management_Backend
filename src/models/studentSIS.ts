import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db/connection.js';

const uint = (field: string, allowNull = true) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, field });
const statusValues = ['ACTIVE', 'FROZEN', 'ON_LEAVE', 'SUSPENDED', 'WITHDRAWN', 'DISMISSED', 'GRADUATED', 'INACTIVE'] as const;

export class StudentStatus extends Model {
  declare id: number;
  declare studentUserId: number;
  declare status: typeof statusValues[number];
  declare reason: string | null;
  declare version: number;
  declare changedBy: number | null;
}
StudentStatus.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: { ...uint('student_user_id', false), unique: true },
  status: { type: DataTypes.ENUM(...statusValues), allowNull: false },
  reason: { type: DataTypes.TEXT, allowNull: true },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  changedBy: uint('changed_by'),
}, { sequelize, tableName: 'student_statuses', underscored: true, timestamps: true });

export class StudentActivationToken extends Model {
  declare id: number;
  declare studentUserId: number;
  declare tokenHash: string;
  declare expiresAt: Date;
  declare usedAt: Date | null;
  declare createdBy: number | null;
}
StudentActivationToken.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true, field: 'token_hash' },
  expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
  usedAt: { type: DataTypes.DATE, allowNull: true, field: 'used_at' },
  createdBy: uint('created_by'),
}, { sequelize, tableName: 'student_activation_tokens', underscored: true, timestamps: true });

export class StudentStatusHistory extends Model {
  declare id: number;
  declare studentUserId: number;
  declare previousStatus: typeof statusValues[number] | null;
  declare newStatus: typeof statusValues[number];
  declare reason: string;
  declare changedBy: number | null;
  declare changedAt: Date;
  declare requestId: number | null;
  declare effectiveDate: string | null;
}
StudentStatusHistory.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  previousStatus: { type: DataTypes.ENUM(...statusValues), allowNull: true, field: 'previous_status' },
  newStatus: { type: DataTypes.ENUM(...statusValues), allowNull: false, field: 'new_status' },
  reason: { type: DataTypes.TEXT, allowNull: false },
  changedBy: uint('changed_by'),
  changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' },
  requestId: uint('request_id'),
  effectiveDate: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_date' },
}, { sequelize, tableName: 'student_status_history', underscored: true, timestamps: false });

export class StudentEmergencyContact extends Model {
  declare id: number;
  declare studentUserId: number;
  declare name: string;
  declare relationship: string;
  declare phone: string;
  declare email: string | null;
  declare address: string | null;
  declare isPrimary: boolean;
  declare version: number;
}
StudentEmergencyContact.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  name: { type: DataTypes.STRING(150), allowNull: false },
  relationship: { type: DataTypes.STRING(60), allowNull: false },
  phone: { type: DataTypes.STRING(30), allowNull: false },
  email: { type: DataTypes.STRING(190), allowNull: true },
  address: { type: DataTypes.TEXT, allowNull: true },
  isPrimary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_primary' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, { sequelize, tableName: 'student_emergency_contacts', underscored: true, timestamps: true });

export class StudentDocument extends Model {
  declare id: number;
  declare studentUserId: number;
  declare documentType: string;
  declare storageKey: string;
  declare originalName: string;
  declare mimeType: string;
  declare sizeBytes: number;
  declare version: number;
  declare uploadedBy: number | null;
  declare status: 'PENDING' | 'VERIFIED' | 'REJECTED' | 'EXPIRED' | 'NEEDS_ORIGINAL';
  declare originalSighted: boolean;
  declare expiryDate: string | null;
  declare verifierId: number | null;
  declare notes: string | null;
  declare sourceApplicationDocumentId: number | null;
  declare createdAt: Date;
}
StudentDocument.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  documentType: { type: DataTypes.STRING(80), allowNull: false, field: 'document_type' },
  storageKey: { type: DataTypes.STRING(120), allowNull: false, unique: true, field: 'storage_key' },
  originalName: { type: DataTypes.STRING(255), allowNull: false, field: 'original_name' },
  mimeType: { type: DataTypes.STRING(100), allowNull: false, field: 'mime_type' },
  sizeBytes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'size_bytes' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  uploadedBy: uint('uploaded_by'),
  status: { type: DataTypes.ENUM('PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'NEEDS_ORIGINAL'), allowNull: false, defaultValue: 'PENDING' },
  originalSighted: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'original_sighted' },
  expiryDate: { type: DataTypes.DATEONLY, allowNull: true, field: 'expiry_date' },
  verifierId: uint('verifier_id'),
  notes: { type: DataTypes.TEXT, allowNull: true },
  sourceApplicationDocumentId: uint('source_application_document_id'),
}, { sequelize, tableName: 'student_documents', underscored: true, timestamps: true });

export class StudentDisciplineCase extends Model {
  declare id: number;
  declare studentUserId: number;
  declare incidentDate: string;
  declare category: string;
  declare description: string;
  declare actionTaken: string | null;
  declare incidentPlace: string | null;
  declare severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  declare confidentialityLevel: 'NORMAL' | 'RESTRICTED' | 'HIGHLY_RESTRICTED';
  declare sourceModule: string | null;
  declare sourceReference: string | null;
  declare reportedBy: number | null;
  declare status: 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'CLOSED' | 'REPORTED' | 'INVESTIGATION' | 'HEARING_SCHEDULED' | 'DECIDED' | 'APPEAL';
  declare decidedBy: number | null;
  declare version: number;
}
StudentDisciplineCase.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  incidentDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'incident_date' },
  incidentPlace: { type: DataTypes.STRING(255), allowNull: true, field: 'incident_place' },
  category: { type: DataTypes.STRING(100), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: false },
  actionTaken: { type: DataTypes.TEXT, allowNull: true, field: 'action_taken' },
  severity: { type: DataTypes.ENUM('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'), allowNull: false, defaultValue: 'MEDIUM' },
  confidentialityLevel: { type: DataTypes.ENUM('NORMAL', 'RESTRICTED', 'HIGHLY_RESTRICTED'), allowNull: false, defaultValue: 'RESTRICTED', field: 'confidentiality_level' },
  sourceModule: { type: DataTypes.STRING(80), allowNull: true, field: 'source_module' },
  sourceReference: { type: DataTypes.STRING(190), allowNull: true, field: 'source_reference' },
  reportedBy: uint('reported_by'),
  status: { type: DataTypes.ENUM('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED', 'REPORTED', 'INVESTIGATION', 'HEARING_SCHEDULED', 'DECIDED', 'APPEAL'), allowNull: false, defaultValue: 'REPORTED' },
  decidedBy: uint('decided_by'),
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, { sequelize, tableName: 'student_discipline_cases', underscored: true, timestamps: true });

export class StudentCohortHistory extends Model {
  declare id: number;
  declare studentUserId: number;
  declare previousCohortId: number | null;
  declare newCohortId: number;
  declare previousSectionId: number | null;
  declare newSectionId: number | null;
  declare reason: string;
  declare changedBy: number | null;
  declare changedAt: Date;
}
StudentCohortHistory.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  previousCohortId: uint('previous_cohort_id'),
  newCohortId: uint('new_cohort_id', false),
  previousSectionId: uint('previous_section_id'),
  newSectionId: uint('new_section_id'),
  reason: { type: DataTypes.TEXT, allowNull: false },
  changedBy: uint('changed_by'),
  changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' },
}, { sequelize, tableName: 'student_cohort_history', underscored: true, timestamps: false });

export class SisStudentCreationKey extends Model {
  declare id: number;
  declare idempotencyKey: string;
  declare studentUserId: number;
  declare createdFrom: 'ADMISSION' | 'IMPORT' | 'MANUAL';
}
SisStudentCreationKey.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  idempotencyKey: { type: DataTypes.STRING(190), allowNull: false, unique: true, field: 'idempotency_key' },
  studentUserId: uint('student_user_id', false),
  createdFrom: { type: DataTypes.ENUM('ADMISSION', 'IMPORT', 'MANUAL'), allowNull: false, field: 'created_from' },
}, { sequelize, tableName: 'sis_student_creation_keys', underscored: true, timestamps: true });

export class SisImportJob extends Model { declare id: number; declare jobType: 'CREATE_STUDENTS' | 'UPDATE_STUDENTS' | 'GUARDIANS'; declare mapping: Record<string, unknown>; declare rows: unknown[]; declare idempotencyKey: string; declare allowPartial: boolean; declare status: string; declare createdBy: number | null; declare undoUntil: Date | null; }
SisImportJob.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, jobType: { type: DataTypes.ENUM('CREATE_STUDENTS', 'UPDATE_STUDENTS', 'GUARDIANS'), allowNull: false, field: 'job_type' }, mapping: { type: DataTypes.JSON, allowNull: false }, rows: { type: DataTypes.JSON, allowNull: false }, idempotencyKey: { type: DataTypes.STRING(190), allowNull: false, unique: true, field: 'idempotency_key' }, allowPartial: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'allow_partial' }, status: { type: DataTypes.ENUM('DRAFT', 'VALIDATED', 'COMMITTED', 'PARTIAL', 'UNDONE'), allowNull: false, defaultValue: 'DRAFT' }, createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' }, undoUntil: { type: DataTypes.DATE, allowNull: true, field: 'undo_until' } }, { sequelize, tableName: 'sis_import_jobs', underscored: true, timestamps: true });
export class SisImportRowResult extends Model { declare id: number; declare jobId: number; declare rowNumber: number; declare status: string; declare errors: unknown[]; declare studentUserId: number | null; declare details: Record<string, unknown> | null; }
SisImportRowResult.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, jobId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'job_id' }, rowNumber: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'row_number' }, status: { type: DataTypes.ENUM('VALID', 'INVALID', 'CREATED', 'UPDATED', 'SKIPPED', 'FAILED', 'UNDONE'), allowNull: false }, errors: { type: DataTypes.JSON, allowNull: false, defaultValue: [] }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'student_user_id' }, details: { type: DataTypes.JSON, allowNull: true } }, { sequelize, tableName: 'sis_import_row_results', underscored: true, timestamps: true, indexes: [{ unique: true, fields: ['job_id', 'row_number'] }, { fields: ['student_user_id'] }] });

export class SisStatusPolicy extends Model { declare id: number; declare code: string; declare maxLeaveTerms: number; declare approvalSteps: unknown[]; declare withdrawalAfterLimit: boolean; declare updatedBy: number | null; }
SisStatusPolicy.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, code: { type: DataTypes.STRING(60), allowNull: false, unique: true }, maxLeaveTerms: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 2, field: 'max_leave_terms' }, approvalSteps: { type: DataTypes.JSON, allowNull: false, defaultValue: ['REGISTRAR'], field: 'approval_steps' }, withdrawalAfterLimit: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'withdrawal_after_limit' }, updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' } }, { sequelize, tableName: 'sis_status_policies', underscored: true, timestamps: true });
export class SisStatusChangeRequest extends Model { declare id: number; declare studentUserId: number; declare requestType: string; declare reason: string; declare supportingDocumentIds: unknown[]; declare effectiveTermId: number | null; declare effectiveDate: string | null; declare requestedBy: number; declare status: string; declare currentStep: number; declare appliedAt: Date | null; }
SisStatusChangeRequest.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, requestType: { type: DataTypes.ENUM('LEAVE', 'RETURN_FROM_LEAVE', 'WITHDRAWAL', 'READMISSION', 'SUSPENSION', 'REINSTATEMENT', 'DISMISSAL'), allowNull: false, field: 'request_type' }, reason: { type: DataTypes.TEXT, allowNull: false }, supportingDocumentIds: { type: DataTypes.JSON, allowNull: false, defaultValue: [], field: 'supporting_document_ids' }, effectiveTermId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'effective_term_id' }, effectiveDate: { type: DataTypes.DATEONLY, allowNull: true, field: 'effective_date' }, requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' }, status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'APPLIED', 'CANCELLED'), allowNull: false, defaultValue: 'PENDING' }, currentStep: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'current_step' }, appliedAt: { type: DataTypes.DATE, allowNull: true, field: 'applied_at' } }, { sequelize, tableName: 'sis_status_change_requests', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'status'] }, { fields: ['request_type', 'status'] }] });
export class SisStatusChangeApproval extends Model { declare id: number; declare requestId: number; declare stepCode: string; declare stepOrder: number; declare approverUserId: number; declare status: string; declare decidedAt: Date | null; declare notes: string | null; }
SisStatusChangeApproval.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, requestId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'request_id' }, stepCode: { type: DataTypes.STRING(60), allowNull: false, field: 'step_code' }, stepOrder: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'step_order' }, approverUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'approver_user_id' }, status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED'), allowNull: false, defaultValue: 'PENDING' }, decidedAt: { type: DataTypes.DATE, allowNull: true, field: 'decided_at' }, notes: { type: DataTypes.TEXT, allowNull: true } }, { sequelize, tableName: 'sis_status_change_approvals', underscored: true, timestamps: true, indexes: [{ unique: true, fields: ['request_id', 'step_order'] }] });
export class SisStatusEvent extends Model { declare id: number; declare requestId: number | null; declare studentUserId: number; declare eventType: string; declare payload: Record<string, unknown>; }
SisStatusEvent.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, requestId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'request_id' }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, eventType: { type: DataTypes.STRING(80), allowNull: false, field: 'event_type' }, payload: { type: DataTypes.JSON, allowNull: false, defaultValue: {} } }, { sequelize, tableName: 'sis_status_events', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'event_type'] }] });
export class SisStudentHold extends Model { declare id: number; declare studentUserId: number; declare code: string; declare reason: string; declare blocksStatusChange: boolean; declare status: 'ACTIVE' | 'CLEARED'; }
SisStudentHold.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, code: { type: DataTypes.STRING(60), allowNull: false }, reason: { type: DataTypes.TEXT, allowNull: false }, blocksStatusChange: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'blocks_status_change' }, status: { type: DataTypes.ENUM('ACTIVE', 'CLEARED'), allowNull: false, defaultValue: 'ACTIVE' } }, { sequelize, tableName: 'sis_student_holds', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'status'] }] });

export class SisHoldType extends Model { declare id: number; declare code: string; declare name: string; declare blocksRegistration: boolean; declare blocksResults: boolean; declare blocksTranscript: boolean; declare blocksClearance: boolean; declare blocksEnrollment: boolean; declare ownerRole: string; declare status: 'ACTIVE' | 'INACTIVE'; }
SisHoldType.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, code: { type: DataTypes.STRING(40), allowNull: false, unique: true }, name: { type: DataTypes.STRING(100), allowNull: false }, blocksRegistration: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'blocks_registration' }, blocksResults: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'blocks_results' }, blocksTranscript: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'blocks_transcript' }, blocksClearance: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'blocks_clearance' }, blocksEnrollment: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'blocks_enrollment' }, ownerRole: { type: DataTypes.STRING(80), allowNull: false, field: 'owner_role' }, status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), allowNull: false, defaultValue: 'ACTIVE' } }, { sequelize, tableName: 'sis_hold_types', underscored: true });
export class SisHold extends Model { declare id: number; declare studentUserId: number; declare holdTypeId: number; declare sourceModule: string; declare sourceReference: string; declare reason: string; declare effects: Record<string, boolean>; declare placedBy: number; declare placedAt: Date; declare expiresAt: Date | null; declare status: 'ACTIVE' | 'LIFTED' | 'EXPIRED'; declare liftedBy: number | null; declare liftReason: string | null; declare liftedAt: Date | null; }
SisHold.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, holdTypeId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'hold_type_id' }, sourceModule: { type: DataTypes.STRING(80), allowNull: false, field: 'source_module' }, sourceReference: { type: DataTypes.STRING(190), allowNull: false, defaultValue: '', field: 'source_reference' }, reason: { type: DataTypes.TEXT, allowNull: false }, effects: { type: DataTypes.JSON, allowNull: false }, placedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'placed_by' }, placedAt: { type: DataTypes.DATE, allowNull: false, field: 'placed_at' }, expiresAt: { type: DataTypes.DATE, allowNull: true, field: 'expires_at' }, status: { type: DataTypes.ENUM('ACTIVE', 'LIFTED', 'EXPIRED'), allowNull: false, defaultValue: 'ACTIVE' }, liftedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'lifted_by' }, liftReason: { type: DataTypes.TEXT, allowNull: true, field: 'lift_reason' }, liftedAt: { type: DataTypes.DATE, allowNull: true, field: 'lifted_at' } }, { sequelize, tableName: 'sis_holds', underscored: true, timestamps: true, indexes: [{ fields: ['studentUserId', 'status'] }] });

export class SisIdCardTemplate extends Model {}
SisIdCardTemplate.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, code: { type: DataTypes.STRING(50), allowNull: false, unique: true }, name: { type: DataTypes.STRING(150), allowNull: false }, fields: { type: DataTypes.JSON, allowNull: false }, layoutData: { type: DataTypes.JSON, allowNull: false, field: 'layout_data' }, validityRules: { type: DataTypes.JSON, allowNull: false, field: 'validity_rules' }, status: { type: DataTypes.ENUM('DRAFT', 'ACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' } }, { sequelize, tableName: 'sis_id_card_templates', underscored: true, timestamps: true });
export class SisIdCardRequest extends Model {}
SisIdCardRequest.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, templateId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'template_id' }, reason: { type: DataTypes.ENUM('NEW', 'RENEWAL', 'LOST', 'DAMAGED'), allowNull: false }, status: { type: DataTypes.ENUM('REQUESTED', 'FEE_PENDING', 'APPROVED', 'PRINTED', 'ISSUED', 'REVOKED'), allowNull: false, defaultValue: 'REQUESTED' }, cardNumber: { type: DataTypes.STRING(80), allowNull: true, unique: true, field: 'card_number' }, validityFrom: { type: DataTypes.DATEONLY, allowNull: true, field: 'validity_from' }, validityUntil: { type: DataTypes.DATEONLY, allowNull: true, field: 'validity_until' }, challanId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'challan_id' }, requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' }, approvedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'approved_by' }, issuedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'issued_by' }, revokedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'revoked_by' }, revokeReason: { type: DataTypes.TEXT, allowNull: true, field: 'revoke_reason' }, qrTokenHash: { type: DataTypes.STRING(128), allowNull: true, unique: true, field: 'qr_token_hash' } }, { sequelize, tableName: 'sis_id_card_requests', underscored: true, timestamps: true });
export class SisIdCardPrintBatch extends Model {}
SisIdCardPrintBatch.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, status: { type: DataTypes.ENUM('DRAFT', 'GENERATED', 'PRINTED'), allowNull: false, defaultValue: 'DRAFT' }, requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' }, generatedAt: { type: DataTypes.DATE, allowNull: true, field: 'generated_at' } }, { sequelize, tableName: 'sis_id_card_print_batches', underscored: true, timestamps: true });

export class SisMedicalRecord extends Model {}
SisMedicalRecord.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, field: 'student_user_id' }, bloodGroup: { type: DataTypes.STRING(10), allowNull: true, field: 'blood_group' }, allergies: { type: DataTypes.TEXT, allowNull: true }, chronicConditions: { type: DataTypes.TEXT, allowNull: true, field: 'chronic_conditions' }, medications: { type: DataTypes.TEXT, allowNull: true }, accessibilityNeeds: { type: DataTypes.TEXT, allowNull: true, field: 'accessibility_needs' }, emergencyMedicalNotes: { type: DataTypes.TEXT, allowNull: true, field: 'emergency_medical_notes' }, insurance: { type: DataTypes.JSON, allowNull: true }, sharingConsent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'sharing_consent' }, createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' }, updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' } }, { sequelize, tableName: 'sis_medical_records', underscored: true, timestamps: true });

export class SisProgramTransferRequest extends Model { declare id: number; declare studentUserId: number; declare fromProgramId: number; declare toProgramId: number; declare fromCurriculumVersionId: number | null; declare toCurriculumVersionId: number | null; declare destinationCohortId: number | null; declare reason: string; declare mapping: unknown[]; declare numberPolicy: 'KEEP' | 'REGENERATE'; declare status: string; declare requestedBy: number; declare approvedBy: number | null; }
SisProgramTransferRequest.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, fromProgramId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'from_program_id' }, toProgramId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'to_program_id' }, fromCurriculumVersionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'from_curriculum_version_id' }, toCurriculumVersionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'to_curriculum_version_id' }, destinationCohortId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'destination_cohort_id' }, reason: { type: DataTypes.TEXT, allowNull: false }, mapping: { type: DataTypes.JSON, allowNull: false, defaultValue: [] }, numberPolicy: { type: DataTypes.ENUM('KEEP', 'REGENERATE'), allowNull: false, defaultValue: 'KEEP', field: 'number_policy' }, status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'APPLIED', 'CANCELLED'), allowNull: false, defaultValue: 'PENDING' }, requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' }, approvedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'approved_by' } }, { sequelize, tableName: 'sis_program_transfer_requests', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'status'] }] });
export class SisSectionTransferRequest extends Model { declare id: number; declare studentUserId: number; declare fromSectionId: number; declare toSectionId: number; declare reason: string; declare status: string; declare requestedBy: number; }
SisSectionTransferRequest.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, fromSectionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'from_section_id' }, toSectionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'to_section_id' }, reason: { type: DataTypes.TEXT, allowNull: false }, status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'APPLIED', 'CANCELLED'), allowNull: false, defaultValue: 'PENDING' }, requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' } }, { sequelize, tableName: 'sis_section_transfer_requests', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'status'] }] });
export class SisProgramTransferApproval extends Model {}
SisProgramTransferApproval.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, requestId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'request_id' }, departmentType: { type: DataTypes.ENUM('SOURCE', 'DESTINATION'), allowNull: false, field: 'department_type' }, approverUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'approver_user_id' }, decidedAt: { type: DataTypes.DATE, allowNull: false, field: 'decided_at' } }, { sequelize, tableName: 'sis_program_transfer_approvals', underscored: true, timestamps: false, indexes: [{ unique: true, fields: ['request_id', 'department_type'] }] });
export class SisProgramHistory extends Model {}
SisProgramHistory.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, fromProgramId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'from_program_id' }, toProgramId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'to_program_id' }, fromCohortId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'from_cohort_id' }, toCohortId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'to_cohort_id' }, requestId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'request_id' }, reason: { type: DataTypes.TEXT, allowNull: false }, changedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'changed_by' } }, { sequelize, tableName: 'sis_program_history', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'created_at'] }] });
export class SisStandingRuleVersion extends Model { declare id: number; declare versionNumber: number; declare bands: unknown[]; declare maxConsecutiveProbationTerms: number; declare probationMaxCredits: number | null; declare status: string; }
SisStandingRuleVersion.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, versionNumber: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'version_number' }, bands: { type: DataTypes.JSON, allowNull: false }, maxConsecutiveProbationTerms: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'max_consecutive_probation_terms' }, probationMaxCredits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'probation_max_credits' }, status: { type: DataTypes.ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' } }, { sequelize, tableName: 'sis_standing_rule_versions', underscored: true, timestamps: true, indexes: [{ unique: true, fields: ['version_number'] }, { fields: ['status'] }] });
export class SisStandingHistory extends Model { declare id: number; declare studentUserId: number; declare semesterId: number; declare ruleVersionId: number; declare standing: string; declare cgpa: number; declare earnedCredits: number; declare statusRequestId: number | null; }
SisStandingHistory.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, semesterId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'semester_id' }, ruleVersionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'rule_version_id' }, standing: { type: DataTypes.ENUM('GOOD', 'WARNING', 'PROBATION', 'SUSPENSION_REVIEW', 'DISMISSAL_REVIEW'), allowNull: false }, cgpa: { type: DataTypes.DECIMAL(5, 2), allowNull: false }, earnedCredits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'earned_credits' }, reason: { type: DataTypes.TEXT, allowNull: false }, statusRequestId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'status_request_id' } }, { sequelize, tableName: 'sis_standing_history', underscored: true, timestamps: true, indexes: [{ unique: true, fields: ['student_user_id', 'semester_id'] }, { fields: ['standing'] }] });
export class SisStandingOverride extends Model { declare id: number; declare studentUserId: number; declare semesterId: number; declare standing: string; declare reason: string; declare requestedBy: number; declare approvedBy: number | null; declare status: string; }
SisStandingOverride.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, semesterId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'semester_id' }, standing: { type: DataTypes.ENUM('GOOD', 'WARNING', 'PROBATION', 'SUSPENSION_REVIEW', 'DISMISSAL_REVIEW'), allowNull: false }, reason: { type: DataTypes.TEXT, allowNull: false }, requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' }, approvedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'approved_by' }, status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'APPLIED', 'REJECTED'), allowNull: false, defaultValue: 'PENDING' } }, { sequelize, tableName: 'sis_standing_overrides', underscored: true, timestamps: true });

export class SisClearanceTemplate extends Model { declare id: number; declare programId: number | null; declare purpose: 'GRADUATION' | 'WITHDRAWAL'; declare name: string; declare items: unknown[]; declare status: string; declare version: number; declare createdBy: number | null; }
SisClearanceTemplate.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, programId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'program_id' }, purpose: { type: DataTypes.ENUM('GRADUATION', 'WITHDRAWAL'), allowNull: false }, name: { type: DataTypes.STRING(160), allowNull: false }, items: { type: DataTypes.JSON, allowNull: false }, status: { type: DataTypes.ENUM('DRAFT', 'ACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 }, createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' } }, { sequelize, tableName: 'sis_clearance_templates', underscored: true, timestamps: true });
export class SisClearanceInstance extends Model { declare id: number; declare studentUserId: number; declare templateId: number; declare purpose: 'GRADUATION' | 'WITHDRAWAL'; declare status: string; declare createdBy: number | null; }
SisClearanceInstance.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'student_user_id' }, templateId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'template_id' }, purpose: { type: DataTypes.ENUM('GRADUATION', 'WITHDRAWAL'), allowNull: false }, status: { type: DataTypes.ENUM('PENDING', 'CLEARED', 'BLOCKED'), allowNull: false, defaultValue: 'PENDING' }, createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' } }, { sequelize, tableName: 'sis_clearance_instances', underscored: true, timestamps: true });
export class SisClearanceItem extends Model { declare id: number; declare instanceId: number; declare office: string; declare ownerRole: string; declare automatic: boolean; declare status: string; declare reason: string | null; declare amount: number | null; declare clearedBy: number | null; declare clearedAt: Date | null; }
SisClearanceItem.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, instanceId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'instance_id' }, office: { type: DataTypes.STRING(50), allowNull: false }, ownerRole: { type: DataTypes.STRING(80), allowNull: false, field: 'owner_role' }, automatic: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, status: { type: DataTypes.ENUM('PENDING', 'CLEARED', 'BLOCKED'), allowNull: false, defaultValue: 'PENDING' }, reason: { type: DataTypes.TEXT, allowNull: true }, amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true }, clearedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cleared_by' }, clearedAt: { type: DataTypes.DATE, allowNull: true, field: 'cleared_at' } }, { sequelize, tableName: 'sis_clearance_items', underscored: true, timestamps: true });
export class SisDegreeClassificationRule extends Model { declare id: number; declare minCgpa: number; declare maxCgpa: number | null; declare classification: string; declare status: string; declare version: number; declare createdBy: number | null; }
SisDegreeClassificationRule.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, minCgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: false, field: 'min_cgpa' }, maxCgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true, field: 'max_cgpa' }, classification: { type: DataTypes.STRING(80), allowNull: false }, status: { type: DataTypes.ENUM('DRAFT', 'ACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 }, createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' } }, { sequelize, tableName: 'sis_degree_classification_rules', underscored: true, timestamps: true });

export class SisDuplicateFlag extends Model {
  declare id: number;
  declare studentUserId: number;
  declare candidateStudentUserId: number;
  declare reason: string;
  declare status: 'BLOCKED' | 'MERGED' | 'RESOLVED';
  declare decidedBy: number | null;
}
SisDuplicateFlag.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  candidateStudentUserId: uint('candidate_student_user_id', false),
  reason: { type: DataTypes.STRING(255), allowNull: false },
  status: { type: DataTypes.ENUM('BLOCKED', 'MERGED', 'RESOLVED'), allowNull: false, defaultValue: 'BLOCKED' },
  decidedBy: uint('decided_by'),
}, { sequelize, tableName: 'sis_duplicate_flags', underscored: true, timestamps: true, indexes: [{ unique: true, fields: ['student_user_id', 'candidate_student_user_id'] }] });

export class SisGuardian extends Model {
  declare id: number;
  declare name: string;
  declare phone: string;
  declare email: string | null;
  declare nationalId: string | null;
  declare occupation: string | null;
  declare income: number | null;
  declare version: number;
}
SisGuardian.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  name: { type: DataTypes.STRING(150), allowNull: false },
  phone: { type: DataTypes.STRING(30), allowNull: false },
  email: { type: DataTypes.STRING(190), allowNull: true },
  nationalId: { type: DataTypes.STRING(30), allowNull: true, field: 'national_id' },
  occupation: { type: DataTypes.STRING(100), allowNull: true },
  income: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, { sequelize, tableName: 'sis_guardians', underscored: true, timestamps: true, indexes: [{ fields: ['national_id'] }, { fields: ['phone'] }] });

export class SisGuardianLink extends Model {
  declare id: number;
  declare guardianId: number;
  declare studentUserId: number;
  declare relationship: string;
  declare isPrimary: boolean;
  declare isEmergencyContact: boolean;
  declare isFeePayer: boolean;
  declare canCollect: boolean;
  declare version: number;
}
SisGuardianLink.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  guardianId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'guardian_id' },
  studentUserId: uint('student_user_id', false),
  relationship: { type: DataTypes.STRING(60), allowNull: false },
  isPrimary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_primary' },
  isEmergencyContact: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_emergency_contact' },
  isFeePayer: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_fee_payer' },
  canCollect: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'can_collect' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, { sequelize, tableName: 'sis_guardian_links', underscored: true, timestamps: true, indexes: [{ unique: true, fields: ['guardian_id', 'student_user_id'] }, { fields: ['student_user_id'] }] });

export class SisStudentEducationRecord extends Model {
  declare id: number;
  declare studentUserId: number;
  declare sourceApplicationId: number | null;
  declare sourceAcademicRecordId: number | null;
  declare level: string;
  declare institute: string;
  declare board: string | null;
  declare year: number | null;
  declare marksObtained: number | null;
  declare totalMarks: number | null;
  declare grade: string | null;
  declare subjects: unknown[] | null;
  declare verified: boolean;
  declare verifiedDocumentId: number | null;
  declare verifiedBy: number | null;
  declare version: number;
}
SisStudentEducationRecord.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  sourceApplicationId: uint('source_application_id'),
  sourceAcademicRecordId: uint('source_academic_record_id'),
  level: { type: DataTypes.STRING(40), allowNull: false },
  institute: { type: DataTypes.STRING(180), allowNull: false },
  board: { type: DataTypes.STRING(120), allowNull: true },
  year: { type: DataTypes.INTEGER, allowNull: true },
  marksObtained: { type: DataTypes.INTEGER, allowNull: true, field: 'marks_obtained' },
  totalMarks: { type: DataTypes.INTEGER, allowNull: true, field: 'total_marks' },
  grade: { type: DataTypes.STRING(30), allowNull: true },
  subjects: { type: DataTypes.JSON, allowNull: true },
  verified: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  verifiedDocumentId: uint('verified_document_id'),
  verifiedBy: uint('verified_by'),
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, { sequelize, tableName: 'sis_student_education_records', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id'] }, { unique: true, fields: ['source_application_id', 'source_academic_record_id'] }] });

export class SisDataCorrectionRequest extends Model {
  declare id: number; declare studentUserId: number; declare requesterType: 'STUDENT' | 'GUARDIAN' | 'STAFF'; declare requestedBy: number; declare tier: 1 | 2 | 3; declare fields: string[]; declare proposedValues: Record<string, unknown>; declare evidenceDocumentIds: number[]; declare reason: string; declare status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'APPLIED' | 'CANCELLED'; declare approvedBy: number | null; declare decisionReason: string | null; declare version: number;
}
SisDataCorrectionRequest.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: uint('student_user_id', false), requesterType: { type: DataTypes.ENUM('STUDENT', 'GUARDIAN', 'STAFF'), allowNull: false, field: 'requester_type' }, requestedBy: uint('requested_by', false), tier: { type: DataTypes.TINYINT.UNSIGNED, allowNull: false }, fields: { type: DataTypes.JSON, allowNull: false }, proposedValues: { type: DataTypes.JSON, allowNull: false, field: 'proposed_values' }, evidenceDocumentIds: { type: DataTypes.JSON, allowNull: false, defaultValue: [], field: 'evidence_document_ids' }, reason: { type: DataTypes.TEXT, allowNull: false }, status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'APPLIED', 'CANCELLED'), allowNull: false, defaultValue: 'PENDING' }, approvedBy: uint('approved_by'), decisionReason: { type: DataTypes.TEXT, allowNull: true, field: 'decision_reason' }, version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
}, { sequelize, tableName: 'sis_data_correction_requests', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'status'] }, { fields: ['status', 'tier'] }] });

export class SisReissueTask extends Model {
  declare id: number; declare studentUserId: number; declare documentType: 'ID_CARD' | 'TRANSCRIPT' | 'CERTIFICATE'; declare sourceCorrectionRequestId: number; declare status: 'OPEN' | 'COMPLETED' | 'CANCELLED'; declare reason: string;
}
SisReissueTask.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, studentUserId: uint('student_user_id', false), documentType: { type: DataTypes.ENUM('ID_CARD', 'TRANSCRIPT', 'CERTIFICATE'), allowNull: false, field: 'document_type' }, sourceCorrectionRequestId: uint('source_correction_request_id', false), status: { type: DataTypes.ENUM('OPEN', 'COMPLETED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' }, reason: { type: DataTypes.TEXT, allowNull: false },
}, { sequelize, tableName: 'sis_reissue_tasks', underscored: true, timestamps: true, indexes: [{ fields: ['student_user_id', 'status'] }] });
