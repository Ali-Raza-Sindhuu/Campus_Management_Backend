import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db/connection.js';

const uint = (field: string, allowNull = true) => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, field });
const statusValues = ['ACTIVE', 'FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED'] as const;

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
}
StudentStatusHistory.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  previousStatus: { type: DataTypes.ENUM(...statusValues), allowNull: true, field: 'previous_status' },
  newStatus: { type: DataTypes.ENUM(...statusValues), allowNull: false, field: 'new_status' },
  reason: { type: DataTypes.TEXT, allowNull: false },
  changedBy: uint('changed_by'),
  changedAt: { type: DataTypes.DATE, allowNull: false, field: 'changed_at' },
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
}, { sequelize, tableName: 'student_documents', underscored: true, timestamps: true });

export class StudentDisciplineCase extends Model {
  declare id: number;
  declare studentUserId: number;
  declare incidentDate: string;
  declare category: string;
  declare description: string;
  declare actionTaken: string | null;
  declare status: 'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'CLOSED';
  declare decidedBy: number | null;
  declare version: number;
}
StudentDisciplineCase.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  studentUserId: uint('student_user_id', false),
  incidentDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'incident_date' },
  category: { type: DataTypes.STRING(100), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: false },
  actionTaken: { type: DataTypes.TEXT, allowNull: true, field: 'action_taken' },
  status: { type: DataTypes.ENUM('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED'), allowNull: false, defaultValue: 'OPEN' },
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
