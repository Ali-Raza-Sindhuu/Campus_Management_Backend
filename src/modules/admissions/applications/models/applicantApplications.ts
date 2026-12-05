import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { parseJsonAttribute } from '../../../../db/jsonAttribute.js';

export class AdmissionApplicationDraftVersion extends Model {
  declare applicationId: number;
  declare version: number;
  declare updatedAt: Date;
}

AdmissionApplicationDraftVersion.init({
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, field: 'application_id' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
  updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
}, { sequelize, tableName: 'admission_application_draft_versions', timestamps: false });

export class AdmissionApplicationCorrectionRequest extends Model {
  declare id: number;
  declare applicationId: number;
  declare requestedBy: number | null;
  declare reason: string;
  declare allowedFields: string[];
  declare checklistItemIds: number[];
  declare deadlineAt: Date;
  declare status: 'OPEN' | 'RESUBMITTED' | 'EXPIRED' | 'CANCELLED';
  declare createdAt: Date;
  declare resolvedAt: Date | null;
}

AdmissionApplicationCorrectionRequest.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  requestedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'requested_by' },
  reason: { type: DataTypes.TEXT, allowNull: false },
  allowedFields: { type: DataTypes.JSON, allowNull: false, field: 'allowed_fields', get() { return parseJsonAttribute<string[]>(this.getDataValue('allowedFields')) ?? []; } },
  checklistItemIds: { type: DataTypes.JSON, allowNull: false, field: 'checklist_item_ids', get() { return parseJsonAttribute<number[]>(this.getDataValue('checklistItemIds')) ?? []; } },
  deadlineAt: { type: DataTypes.DATE, allowNull: false, field: 'deadline_at' },
  status: { type: DataTypes.ENUM('OPEN', 'RESUBMITTED', 'EXPIRED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' },
  createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
  resolvedAt: { type: DataTypes.DATE, allowNull: true, field: 'resolved_at' },
}, { sequelize, tableName: 'admission_application_correction_requests', timestamps: false });
