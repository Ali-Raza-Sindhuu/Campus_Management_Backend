import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export class AdmissionLeadActivity extends Model {
  declare id: number;
  declare leadId: number;
  declare activityType: 'CALL' | 'MESSAGE' | 'NOTE' | 'STATUS_CHANGE';
  declare note: string | null;
  declare previousStatus: string | null;
  declare newStatus: string | null;
  declare actorId: number | null;
  declare occurredAt: Date;
}

AdmissionLeadActivity.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  leadId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'lead_id' },
  activityType: { type: DataTypes.ENUM('CALL', 'MESSAGE', 'NOTE', 'STATUS_CHANGE'), allowNull: false, field: 'activity_type' },
  note: DataTypes.TEXT,
  previousStatus: { type: DataTypes.STRING(40), allowNull: true, field: 'previous_status' },
  newStatus: { type: DataTypes.STRING(40), allowNull: true, field: 'new_status' },
  actorId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'actor_id' },
  occurredAt: { type: DataTypes.DATE, allowNull: false, field: 'occurred_at' },
}, { sequelize, tableName: 'admission_lead_activities', timestamps: false });
