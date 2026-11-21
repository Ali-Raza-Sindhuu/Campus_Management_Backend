import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../db/connection.js';

export type AdminWorkspaceKey = 'academic' | 'sis';

export class AdminModuleWorkspace extends Model {
  declare workspaceKey: AdminWorkspaceKey;
  declare data: Record<string, unknown>;
  declare revision: number;
  declare updatedBy: number | null;
}

AdminModuleWorkspace.init({
  workspaceKey: { type: DataTypes.STRING(30), primaryKey: true, field: 'workspace_key' },
  data: { type: DataTypes.JSON, allowNull: false },
  revision: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'admin_module_workspaces',
  underscored: true,
});
