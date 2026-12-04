import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';

export class AdmissionApplicant extends Model {
  declare id: number;
  declare admissionAccountId: number | null;
  declare name: string;
  declare email: string;
  declare phone: string | null;
  declare nationalIdNumber: string;
  declare dateOfBirth: string | null;
  declare gender: string | null;
  declare nationality: string | null;
  declare address: string | null;
  declare guardianName: string | null;
  declare guardianPhone: string | null;
  declare guardianDetails: Record<string, unknown> | null;
  declare isMerged: boolean;
  declare mergedIntoApplicantId: number | null;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AdmissionApplicant.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  admissionAccountId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'admission_account_id' },
  name: { type: DataTypes.STRING(150), allowNull: false },
  email: { type: DataTypes.STRING(190), allowNull: false, unique: true },
  phone: { type: DataTypes.STRING(30), allowNull: true },
  nationalIdNumber: { type: DataTypes.STRING(30), allowNull: false, unique: true, field: 'national_id_number' },
  dateOfBirth: { type: DataTypes.DATEONLY, allowNull: true, field: 'date_of_birth' },
  gender: { type: DataTypes.STRING(30), allowNull: true },
  nationality: { type: DataTypes.STRING(80), allowNull: true },
  address: DataTypes.TEXT,
  guardianName: { type: DataTypes.STRING(150), allowNull: true, field: 'guardian_name' },
  guardianPhone: { type: DataTypes.STRING(30), allowNull: true, field: 'guardian_phone' },
  guardianDetails: { type: DataTypes.JSON, allowNull: true, field: 'guardian_details', get() { return parseJsonAttribute(this.getDataValue('guardianDetails')); } },
  isMerged: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false, field: 'is_merged' },
  mergedIntoApplicantId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'merged_into_applicant_id' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_applicants' });

export class AdmissionApplicationPreference extends Model {
  declare id: number;
  declare applicationId: number;
  declare programAdmissionSessionId: number;
  declare preferenceRank: number;
  declare eligibilitySnapshot: Record<string, unknown> | null;
}

AdmissionApplicationPreference.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  programAdmissionSessionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'program_admission_session_id' },
  preferenceRank: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'preference_rank' },
  eligibilitySnapshot: { type: DataTypes.JSON, allowNull: true, field: 'eligibility_snapshot', get() { return parseJsonAttribute(this.getDataValue('eligibilitySnapshot')); } },
}, { sequelize, tableName: 'admission_application_preferences', timestamps: true });

export class AdmissionApplicationEvent extends Model {
  declare id: number;
  declare applicationId: number;
  declare eventType: string;
  declare actorId: number | null;
  declare note: string | null;
  declare reasonCode: string | null;
  declare metadata: Record<string, unknown> | null;
  declare occurredAt: Date;
}

AdmissionApplicationEvent.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  eventType: { type: DataTypes.STRING(80), allowNull: false, field: 'event_type' },
  actorId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'actor_id' },
  note: { type: DataTypes.TEXT, allowNull: true },
  reasonCode: { type: DataTypes.STRING(80), allowNull: true, field: 'reason_code' },
  metadata: { type: DataTypes.JSON, allowNull: true, get() { return parseJsonAttribute(this.getDataValue('metadata')); } },
  occurredAt: { type: DataTypes.DATE, allowNull: false, field: 'occurred_at' },
}, { sequelize, tableName: 'admission_application_events', timestamps: false });

export class AdmissionApplicationSequence extends Model {
  declare cycleId: number;
  declare lastValue: number;
  declare updatedAt: Date;
}

AdmissionApplicationSequence.init({
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, field: 'cycle_id' },
  lastValue: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'last_value' },
  updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
}, { sequelize, tableName: 'admission_application_sequences', timestamps: false });

export class AdmissionApplicantMerge extends Model {
  declare id: number;
  declare keptApplicantId: number;
  declare mergedApplicantId: number;
  declare applicationCountMoved: number;
  declare mergedBy: number | null;
  declare mergedAt: Date;
  declare note: string | null;
}

AdmissionApplicantMerge.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  keptApplicantId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'kept_applicant_id' },
  mergedApplicantId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'merged_applicant_id' },
  applicationCountMoved: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_count_moved' },
  mergedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'merged_by' },
  mergedAt: { type: DataTypes.DATE, allowNull: false, field: 'merged_at' },
  note: DataTypes.TEXT,
}, { sequelize, tableName: 'admission_applicant_merges', timestamps: false });
