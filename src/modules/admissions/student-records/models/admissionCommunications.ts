import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export class AdmissionCommunicationTemplate extends Model {
  declare id: number;
  declare code: string;
  declare channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  declare language: string;
  declare version: number;
  declare subject: string | null;
  declare body: string;
  declare isActive: boolean;
  declare createdBy: number | null;
  declare createdAt: Date;
}

AdmissionCommunicationTemplate.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  code: { type: DataTypes.STRING(80), allowNull: false },
  channel: { type: DataTypes.ENUM('EMAIL', 'SMS', 'WHATSAPP'), allowNull: false },
  language: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'en' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  subject: { type: DataTypes.STRING(180), allowNull: true },
  body: { type: DataTypes.TEXT, allowNull: false },
  isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'admission_communication_templates',
  underscored: true,
  indexes: [{ unique: true, fields: ['code', 'channel', 'language', 'version'] }],
});

export class AdmissionCommunicationRule extends Model {
  declare id: number;
  declare cycleId: number | null;
  declare eventType: string;
  declare channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  declare templateId: number;
  declare delayMinutes: number;
  declare essential: boolean;
  declare quietHoursStart: string | null;
  declare quietHoursEnd: string | null;
  declare timeZone: string;
  declare isActive: boolean;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AdmissionCommunicationRule.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cycle_id' },
  eventType: { type: DataTypes.STRING(80), allowNull: false, field: 'event_type' },
  channel: { type: DataTypes.ENUM('EMAIL', 'SMS', 'WHATSAPP'), allowNull: false },
  templateId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'template_id' },
  delayMinutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'delay_minutes' },
  essential: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  quietHoursStart: { type: DataTypes.STRING(5), allowNull: true, field: 'quiet_hours_start' },
  quietHoursEnd: { type: DataTypes.STRING(5), allowNull: true, field: 'quiet_hours_end' },
  timeZone: { type: DataTypes.STRING(80), allowNull: false, defaultValue: 'UTC', field: 'time_zone' },
  isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_communication_rules', underscored: true });

export class AdmissionCommunicationDelivery extends Model {
  declare id: number;
  declare eventKey: string;
  declare ruleId: number | null;
  declare cycleId: number | null;
  declare applicationId: number | null;
  declare channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  declare recipient: string;
  declare subject: string | null;
  declare body: string;
  declare status: 'SCHEDULED' | 'QUEUED' | 'SENT' | 'FAILED' | 'SKIPPED';
  declare providerReference: string | null;
  declare failureReason: string | null;
  declare attempts: number;
  declare nextAttemptAt: Date;
  declare sentAt: Date | null;
  declare createdAt: Date;
}

AdmissionCommunicationDelivery.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  eventKey: { type: DataTypes.STRING(190), allowNull: false, unique: true, field: 'event_key' },
  ruleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'rule_id' },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cycle_id' },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'application_id' },
  channel: { type: DataTypes.ENUM('EMAIL', 'SMS', 'WHATSAPP'), allowNull: false },
  recipient: { type: DataTypes.STRING(190), allowNull: false },
  subject: { type: DataTypes.STRING(180), allowNull: true },
  body: { type: DataTypes.TEXT, allowNull: false },
  status: { type: DataTypes.ENUM('SCHEDULED', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED'), allowNull: false, defaultValue: 'SCHEDULED' },
  providerReference: { type: DataTypes.STRING(190), allowNull: true, field: 'provider_reference' },
  failureReason: { type: DataTypes.STRING(1000), allowNull: true, field: 'failure_reason' },
  attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  nextAttemptAt: { type: DataTypes.DATE, allowNull: false, field: 'next_attempt_at' },
  sentAt: { type: DataTypes.DATE, allowNull: true, field: 'sent_at' },
}, {
  sequelize,
  tableName: 'admission_communication_deliveries',
  underscored: true,
  indexes: [{ fields: ['status', 'next_attempt_at'] }, { fields: ['cycle_id', 'created_at'] }],
});

export class AdmissionBulkMessage extends Model {
  declare id: number;
  declare cycleId: number | null;
  declare templateId: number;
  declare segment: Record<string, unknown>;
  declare recipientApplicationIds: number[];
  declare previewCount: number;
  declare status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'QUEUED';
  declare requestedBy: number;
  declare approvedBy: number | null;
  declare decisionNote: string | null;
  declare approvedAt: Date | null;
}

AdmissionBulkMessage.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cycle_id' },
  templateId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'template_id' },
  segment: { type: DataTypes.JSON, allowNull: false },
  recipientApplicationIds: { type: DataTypes.JSON, allowNull: false, field: 'recipient_application_ids' },
  previewCount: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'preview_count' },
  status: { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'QUEUED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' },
  requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'requested_by' },
  approvedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'approved_by' },
  decisionNote: { type: DataTypes.TEXT, allowNull: true, field: 'decision_note' },
  approvedAt: { type: DataTypes.DATE, allowNull: true, field: 'approved_at' },
}, { sequelize, tableName: 'admission_bulk_messages', underscored: true });

export class AdmissionReferralPartner extends Model {
  declare id: number;
  declare code: string;
  declare name: string;
  declare type: 'SCHOOL' | 'AGENT' | 'CAMPAIGN' | 'ALUMNI' | 'OTHER';
  declare contactEmail: string | null;
  declare isActive: boolean;
  declare createdBy: number | null;
}

AdmissionReferralPartner.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(180), allowNull: false },
  type: { type: DataTypes.ENUM('SCHOOL', 'AGENT', 'CAMPAIGN', 'ALUMNI', 'OTHER'), allowNull: false },
  contactEmail: { type: DataTypes.STRING(190), allowNull: true, field: 'contact_email' },
  isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_referral_partners', underscored: true });

export class AdmissionAppointmentSlot extends Model {
  declare id: number;
  declare cycleId: number | null;
  declare counselorEmployeeId: number;
  declare appointmentType: 'COUNSELING' | 'CAMPUS_VISIT';
  declare startsAt: Date;
  declare endsAt: Date;
  declare capacity: number;
  declare location: string | null;
  declare status: 'OPEN' | 'CLOSED';
  declare createdBy: number | null;
}

AdmissionAppointmentSlot.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'cycle_id' },
  counselorEmployeeId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'counselor_employee_id' },
  appointmentType: { type: DataTypes.ENUM('COUNSELING', 'CAMPUS_VISIT'), allowNull: false, field: 'appointment_type' },
  startsAt: { type: DataTypes.DATE, allowNull: false, field: 'starts_at' },
  endsAt: { type: DataTypes.DATE, allowNull: false, field: 'ends_at' },
  capacity: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  location: { type: DataTypes.STRING(180), allowNull: true },
  status: { type: DataTypes.ENUM('OPEN', 'CLOSED'), allowNull: false, defaultValue: 'OPEN' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'admission_appointment_slots',
  underscored: true,
  indexes: [{ fields: ['status', 'starts_at'] }, { fields: ['counselor_employee_id', 'starts_at', 'ends_at'] }],
});

export class AdmissionAppointmentBooking extends Model {
  declare id: number;
  declare slotId: number;
  declare admissionAccountId: number | null;
  declare leadId: number | null;
  declare applicationId: number | null;
  declare contactName: string;
  declare contactEmail: string;
  declare contactPhone: string | null;
  declare status: 'BOOKED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  declare outcome: string | null;
  declare notes: string | null;
  declare createdAt: Date;
}

AdmissionAppointmentBooking.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  slotId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'slot_id' },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'admission_account_id' },
  leadId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'lead_id' },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'application_id' },
  contactName: { type: DataTypes.STRING(180), allowNull: false, field: 'contact_name' },
  contactEmail: { type: DataTypes.STRING(190), allowNull: false, field: 'contact_email' },
  contactPhone: { type: DataTypes.STRING(40), allowNull: true, field: 'contact_phone' },
  status: { type: DataTypes.ENUM('BOOKED', 'CANCELLED', 'ATTENDED', 'NO_SHOW'), allowNull: false, defaultValue: 'BOOKED' },
  outcome: { type: DataTypes.STRING(120), allowNull: true },
  notes: { type: DataTypes.TEXT, allowNull: true },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_appointment_bookings', underscored: true });

export class AdmissionConsentRecord extends Model {
  declare id: number;
  declare admissionAccountId: number | null;
  declare applicationId: number | null;
  declare leadId: number | null;
  declare purpose: string;
  declare textVersion: string;
  declare consented: boolean;
  declare channel: string;
  declare capturedAt: Date;
}

AdmissionConsentRecord.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'admission_account_id' },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'application_id' },
  leadId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'lead_id' },
  purpose: { type: DataTypes.STRING(80), allowNull: false },
  textVersion: { type: DataTypes.STRING(40), allowNull: false, field: 'text_version' },
  consented: { type: DataTypes.BOOLEAN, allowNull: false },
  channel: { type: DataTypes.STRING(40), allowNull: false },
  capturedAt: { type: DataTypes.DATE, allowNull: false, field: 'captured_at' },
  metadata: { type: DataTypes.JSON, allowNull: true },
}, { sequelize, tableName: 'admission_consent_records', underscored: true });

export class AdmissionRetentionRule extends Model {
  declare id: number;
  declare applicantStatus: 'REJECTED' | 'WITHDRAWN';
  declare retentionDays: number;
  declare isActive: boolean;
  declare updatedBy: number | null;
}

AdmissionRetentionRule.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicantStatus: { type: DataTypes.ENUM('REJECTED', 'WITHDRAWN'), allowNull: false, field: 'applicant_status' },
  retentionDays: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'retention_days' },
  isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_retention_rules', underscored: true, indexes: [{ unique: true, fields: ['applicant_status'] }] });

export class AdmissionPrivacyRequest extends Model {
  declare id: number;
  declare admissionAccountId: number;
  declare requestType: 'EXPORT' | 'DELETE';
  declare status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMPLETED';
  declare requestedAt: Date;
  declare decidedBy: number | null;
  declare decidedAt: Date | null;
  declare decisionNote: string | null;
  declare completedAt: Date | null;
}

AdmissionPrivacyRequest.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'admission_account_id' },
  requestType: { type: DataTypes.ENUM('EXPORT', 'DELETE'), allowNull: false, field: 'request_type' },
  status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'), allowNull: false, defaultValue: 'PENDING' },
  requestedAt: { type: DataTypes.DATE, allowNull: false, field: 'requested_at' },
  decidedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'decided_by' },
  decidedAt: { type: DataTypes.DATE, allowNull: true, field: 'decided_at' },
  decisionNote: { type: DataTypes.TEXT, allowNull: true, field: 'decision_note' },
  completedAt: { type: DataTypes.DATE, allowNull: true, field: 'completed_at' },
}, { sequelize, tableName: 'admission_privacy_requests', underscored: true, indexes: [{ fields: ['status', 'requested_at'] }] });
