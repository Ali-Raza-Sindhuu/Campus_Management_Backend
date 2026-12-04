import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';

export class AdmissionDocumentType extends Model {
  declare id: number;
  declare code: string;
  declare name: string;
  declare allowedMimeTypes: string[];
  declare maximumSizeBytes: number;
  declare isActive: boolean;
}

AdmissionDocumentType.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  code: { type: DataTypes.STRING(80), allowNull: false, unique: true },
  name: { type: DataTypes.STRING(150), allowNull: false },
  allowedMimeTypes: { type: DataTypes.JSON, allowNull: false, field: 'allowed_mime_types', get() { return parseJsonAttribute(this.getDataValue('allowedMimeTypes')) as string[]; } },
  maximumSizeBytes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'maximum_size_bytes' },
  isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_active' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_document_types' });

export class AdmissionDocumentChecklistItem extends Model {
  declare id: number;
  declare cycleId: number;
  declare programAdmissionSessionId: number | null;
  declare documentTypeId: number;
  declare isRequired: boolean;
  declare allowedMimeTypes: string[] | null;
  declare maximumSizeBytes: number | null;
  declare condition: Record<string, unknown> | null;
  declare instructions: string | null;
  declare displayOrder: number;
}

AdmissionDocumentChecklistItem.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'cycle_id' },
  programAdmissionSessionId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'program_admission_session_id' },
  documentTypeId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'document_type_id' },
  isRequired: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true, field: 'is_required' },
  allowedMimeTypes: { type: DataTypes.JSON, allowNull: true, field: 'allowed_mime_types', get() { return parseJsonAttribute(this.getDataValue('allowedMimeTypes')) as string[] | null; } },
  maximumSizeBytes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'maximum_size_bytes' },
  condition: { type: DataTypes.JSON, allowNull: true, get() { return parseJsonAttribute(this.getDataValue('condition')); } },
  instructions: DataTypes.TEXT,
  displayOrder: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'display_order' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, { sequelize, tableName: 'admission_document_checklist_items' });

export class AdmissionApplicationDocumentVersion extends Model {
  declare id: number;
  declare documentId: number;
  declare applicationId: number;
  declare checklistItemId: number | null;
  declare version: number;
  declare filePath: string;
  declare originalFilename: string;
  declare mimeType: string;
  declare fileSize: number;
  declare uploadedBy: number | null;
  declare uploadedAt: Date;
  declare status: string;
  declare reasonCode: string | null;
  declare scanStatus: string;
  declare reviewedBy: number | null;
  declare reviewedAt: Date | null;
}

AdmissionApplicationDocumentVersion.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  documentId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'document_id' },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  checklistItemId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'checklist_item_id' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  filePath: { type: DataTypes.STRING(500), allowNull: false, field: 'file_path' },
  originalFilename: { type: DataTypes.STRING(255), allowNull: false, field: 'original_filename' },
  mimeType: { type: DataTypes.STRING(100), allowNull: false, field: 'mime_type' },
  fileSize: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'file_size' },
  uploadedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'uploaded_by' },
  uploadedAt: { type: DataTypes.DATE, allowNull: false, field: 'uploaded_at' },
  status: { type: DataTypes.STRING(40), allowNull: false },
  reasonCode: { type: DataTypes.STRING(80), allowNull: true, field: 'reason_code' },
  scanStatus: { type: DataTypes.STRING(20), allowNull: false, field: 'scan_status' },
  reviewedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'reviewed_by' },
  reviewedAt: { type: DataTypes.DATE, allowNull: true, field: 'reviewed_at' },
}, { sequelize, tableName: 'admission_application_document_versions', timestamps: false });

AdmissionDocumentChecklistItem.belongsTo(AdmissionDocumentType, { foreignKey: 'documentTypeId', as: 'documentType' });
AdmissionDocumentType.hasMany(AdmissionDocumentChecklistItem, { foreignKey: 'documentTypeId', as: 'checklistItems' });
