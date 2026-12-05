import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication } from '../../../../models/index.js';

export class DirectAdmissionDecision extends Model { declare id: number; declare applicationId: number; declare decision: string; declare remarks: string | null; declare decidedBy: number | null; declare decidedAt: Date; }
DirectAdmissionDecision.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' }, decision: { type: DataTypes.ENUM('APPROVED', 'REJECTED'), allowNull: false }, remarks: { type: DataTypes.TEXT, allowNull: true }, decidedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'decided_by' }, decidedAt: { type: DataTypes.DATE, allowNull: false, field: 'decided_at' } }, { sequelize, tableName: 'direct_admission_decisions', underscored: true, timestamps: false });

export class AdmissionOffer extends Model {
  declare id: number;
  declare applicationId: number;
  declare offerNumber: string | null;
  declare decisionSource: string;
  declare status: string;
  declare expiresAt: Date;
  declare validUntil: Date | null;
  declare programAdmissionSessionId: number | null;
  declare meritListEntryId: number | null;
  declare quotaCode: string | null;
  declare conditionStatus: 'NONE' | 'CONDITIONAL' | 'CONFIRMED' | 'REVOKED';
  declare seatConfirmationFeeChallanId: number | null;
  declare acceptedAt: Date | null;
  declare declinedReason: string | null;
  declare issuedBy: number | null;
  declare issuedAt: Date;
  declare respondedAt: Date | null;
}
AdmissionOffer.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  offerNumber: { type: DataTypes.STRING(60), allowNull: true, field: 'offer_number' },
  decisionSource: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'DIRECT_DECISION', field: 'decision_source' },
  status: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'ISSUED' },
  expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
  validUntil: { type: DataTypes.DATE, allowNull: true, field: 'valid_until' },
  programAdmissionSessionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'program_admission_session_id' },
  meritListEntryId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'merit_list_entry_id' },
  quotaCode: { type: DataTypes.STRING(40), allowNull: true, field: 'quota_code' },
  conditionStatus: { type: DataTypes.ENUM('NONE', 'CONDITIONAL', 'CONFIRMED', 'REVOKED'), allowNull: false, defaultValue: 'NONE', field: 'condition_status' },
  seatConfirmationFeeChallanId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'seat_confirmation_fee_challan_id' },
  acceptedAt: { type: DataTypes.DATE, allowNull: true, field: 'accepted_at' },
  declinedReason: { type: DataTypes.TEXT, allowNull: true, field: 'declined_reason' },
  issuedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'issued_by' },
  issuedAt: { type: DataTypes.DATE, allowNull: false, field: 'issued_at' },
  respondedAt: { type: DataTypes.DATE, allowNull: true, field: 'responded_at' },
}, { sequelize, tableName: 'admission_offers', underscored: true });

export class AdmissionOfferLetterVersion extends Model {
  declare id: number;
  declare offerId: number;
  declare version: number;
  declare letterNumber: string;
  declare templateVersion: string;
  declare letterData: Record<string, unknown>;
  declare bodyHtml: string;
  declare createdBy: number | null;
  declare createdAt: Date;
}
AdmissionOfferLetterVersion.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  offerId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'offer_id' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  letterNumber: { type: DataTypes.STRING(80), allowNull: false, field: 'letter_number' },
  templateVersion: { type: DataTypes.STRING(40), allowNull: false, field: 'template_version' },
  letterData: { type: DataTypes.JSON, allowNull: false, field: 'letter_data' },
  bodyHtml: { type: DataTypes.TEXT('long'), allowNull: false, field: 'body_html' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
}, { sequelize, tableName: 'admission_offer_letter_versions', underscored: true, updatedAt: false });

export class AdmissionOfferHistory extends Model {}
AdmissionOfferHistory.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, offerId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'offer_id' }, previousStatus: { type: DataTypes.STRING(30), allowNull: true, field: 'previous_status' }, newStatus: { type: DataTypes.STRING(30), allowNull: false, field: 'new_status' }, changedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'changed_by' }, changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' }, remarks: { type: DataTypes.TEXT, allowNull: true } }, { sequelize, tableName: 'admission_offer_history', underscored: true, timestamps: false });

export class AdmissionEnrollment extends Model { declare id: number; declare applicationId: number; declare offerId: number; declare status: string; declare studentUserId: number | null; declare enrollmentNumber: string | null; declare provisioningError: string | null; declare provisionedAt: Date | null; declare approvedBy: number | null; declare approvedAt: Date | null; declare rejectionReason: string | null; declare rejectedBy: number | null; declare rejectedAt: Date | null; declare cohortId: number | null; declare sectionId: number | null; declare studentNumber: string | null; declare undoWindowExpiresAt: Date | null; }
AdmissionEnrollment.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, field: 'application_id' }, offerId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, field: 'offer_id' }, status: { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PROVISIONING_FAILED', 'PENDING_ACTIVATION', 'PROVISIONED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' }, studentUserId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, unique: true, field: 'student_user_id' }, enrollmentNumber: { type: DataTypes.STRING(50), allowNull: true, unique: true, field: 'enrollment_number' }, provisioningError: { type: DataTypes.STRING(500), allowNull: true, field: 'provisioning_error' }, rejectionReason: { type: DataTypes.STRING(1000), allowNull: true, field: 'rejection_reason' }, rejectedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'rejected_by' }, rejectedAt: { type: DataTypes.DATE, allowNull: true, field: 'rejected_at' }, provisionedAt: { type: DataTypes.DATE, allowNull: true, field: 'provisioned_at' }, approvedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'approved_by' }, approvedAt: { type: DataTypes.DATE, allowNull: true, field: 'approved_at' }, cohortId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cohort_id' }, sectionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'section_id' }, studentNumber: { type: DataTypes.STRING(60), allowNull: true, field: 'student_number' }, undoWindowExpiresAt: { type: DataTypes.DATE, allowNull: true, field: 'undo_window_expires_at' } }, { sequelize, tableName: 'admission_enrollments', underscored: true });

export class AdmissionDocumentReviewHistory extends Model {}
AdmissionDocumentReviewHistory.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, documentId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'document_id' }, previousStatus: { type: DataTypes.STRING(40), allowNull: true, field: 'previous_status' }, newStatus: { type: DataTypes.STRING(40), allowNull: false, field: 'new_status' }, remarks: { type: DataTypes.TEXT, allowNull: true }, changedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'changed_by' }, changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' } }, { sequelize, tableName: 'admission_document_review_history', underscored: true, timestamps: false });

export class AdmissionPaymentVerificationHistory extends Model {}
AdmissionPaymentVerificationHistory.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, paymentId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'payment_id' }, previousStatus: { type: DataTypes.STRING(40), allowNull: true, field: 'previous_status' }, newStatus: { type: DataTypes.STRING(40), allowNull: false, field: 'new_status' }, remarks: { type: DataTypes.TEXT, allowNull: true }, changedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'changed_by' }, changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' } }, { sequelize, tableName: 'admission_payment_verification_history', underscored: true, timestamps: false });

export class StudentAccountProvisioningHistory extends Model {}
StudentAccountProvisioningHistory.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, enrollmentId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'enrollment_id' }, event: { type: DataTypes.STRING(40), allowNull: false }, details: { type: DataTypes.TEXT, allowNull: true }, changedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'changed_by' }, changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' } }, { sequelize, tableName: 'student_account_provisioning_history', underscored: true, timestamps: false });

export class AdmissionBankSettings extends Model {}
AdmissionBankSettings.init({ id: { type: DataTypes.TINYINT.UNSIGNED, primaryKey: true }, bankName: { type: DataTypes.STRING(150), allowNull: false, field: 'bank_name' }, accountTitle: { type: DataTypes.STRING(180), allowNull: false, field: 'account_title' }, accountNumber: { type: DataTypes.STRING(80), allowNull: false, field: 'account_number' }, iban: { type: DataTypes.STRING(50), allowNull: true }, instructions: { type: DataTypes.TEXT, allowNull: false }, updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' } }, { sequelize, tableName: 'admission_bank_settings', underscored: true });

export class AdmissionActivationToken extends Model {
  declare id: number;
  declare applicationId: number;
  declare admissionAccountId: number;
  declare tokenHash: string;
  declare expiresAt: Date;
  declare usedAt: Date | null;
  declare createdBy: number | null;
}
AdmissionActivationToken.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'admission_account_id' },
  tokenHash: { type: DataTypes.STRING(64), allowNull: false, unique: true, field: 'token_hash' },
  expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
  usedAt: { type: DataTypes.DATE, allowNull: true, field: 'used_at' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
}, { sequelize, tableName: 'admission_activation_tokens', underscored: true });

export class Notification extends Model { declare id: number; declare userId: number; declare eventKey: string; declare eventType: string; declare title: string; declare message: string; declare readAt: Date | null; }
Notification.init({ id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, userId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'user_id' }, eventKey: { type: DataTypes.STRING(160), allowNull: false, unique: true, field: 'event_key' }, eventType: { type: DataTypes.STRING(60), allowNull: false, field: 'event_type' }, title: { type: DataTypes.STRING(180), allowNull: false }, message: { type: DataTypes.TEXT, allowNull: false }, readAt: { type: DataTypes.DATE, allowNull: true, field: 'read_at' } }, { sequelize, tableName: 'notifications', underscored: true });

export class AdmissionEmailOutbox extends Model {
  declare id: number; declare eventKey: string; declare recipient: string; declare subject: string; declare body: string;
  declare status: string; declare attempts: number; declare lastError: string | null; declare nextAttemptAt: Date; declare sentAt: Date | null;
}
AdmissionEmailOutbox.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  eventKey: { type: DataTypes.STRING(160), allowNull: false, unique: true, field: 'event_key' },
  recipient: { type: DataTypes.STRING(190), allowNull: false },
  subject: { type: DataTypes.STRING(255), allowNull: false },
  body: { type: DataTypes.TEXT, allowNull: false },
  status: { type: DataTypes.ENUM('PENDING', 'SENT', 'FAILED'), allowNull: false, defaultValue: 'PENDING' },
  attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  lastError: { type: DataTypes.STRING(1000), allowNull: true, field: 'last_error' },
  nextAttemptAt: { type: DataTypes.DATE, allowNull: false, field: 'next_attempt_at' },
  sentAt: { type: DataTypes.DATE, allowNull: true, field: 'sent_at' },
}, { sequelize, tableName: 'admission_email_outbox', underscored: true });

AdmissionApplication.hasMany(DirectAdmissionDecision, { foreignKey: 'applicationId', as: 'directAdmissionDecisions' });
DirectAdmissionDecision.belongsTo(AdmissionApplication, { foreignKey: 'applicationId', as: 'application' });
AdmissionApplication.hasMany(AdmissionOffer, { foreignKey: 'applicationId', as: 'offers' });
AdmissionOffer.belongsTo(AdmissionApplication, { foreignKey: 'applicationId', as: 'application' });
AdmissionOffer.hasMany(AdmissionOfferLetterVersion, { foreignKey: 'offerId', as: 'letterVersions' });
AdmissionOfferLetterVersion.belongsTo(AdmissionOffer, { foreignKey: 'offerId', as: 'offer' });
AdmissionOffer.hasMany(AdmissionOfferHistory, { foreignKey: 'offerId', as: 'history' });
AdmissionOfferHistory.belongsTo(AdmissionOffer, { foreignKey: 'offerId', as: 'offer' });
AdmissionApplication.hasOne(AdmissionEnrollment, { foreignKey: 'applicationId', as: 'enrollment' });
AdmissionEnrollment.belongsTo(AdmissionApplication, { foreignKey: 'applicationId', as: 'application' });
AdmissionOffer.hasOne(AdmissionEnrollment, { foreignKey: 'offerId', as: 'enrollment' });
AdmissionEnrollment.hasMany(StudentAccountProvisioningHistory, { foreignKey: 'enrollmentId', as: 'provisioningHistory' });
