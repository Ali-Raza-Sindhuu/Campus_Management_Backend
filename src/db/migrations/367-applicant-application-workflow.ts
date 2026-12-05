import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('admission_application_draft_versions'))) {
    await queryInterface.createTable('admission_application_draft_versions', {
      application_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        primaryKey: true,
        references: { model: 'admission_applications', key: 'id' },
        onDelete: 'CASCADE',
      },
      version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  if (!(await queryInterface.tableExists('admission_application_correction_requests'))) {
    await queryInterface.createTable('admission_application_correction_requests', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      application_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'admission_applications', key: 'id' },
        onDelete: 'CASCADE',
      },
      requested_by: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: true,
        references: { model: 'users', key: 'id' },
        onDelete: 'SET NULL',
      },
      reason: { type: DataTypes.TEXT, allowNull: false },
      allowed_fields: { type: DataTypes.JSON, allowNull: false },
      checklist_item_ids: { type: DataTypes.JSON, allowNull: false },
      deadline_at: { type: DataTypes.DATE, allowNull: false },
      status: { type: DataTypes.ENUM('OPEN', 'RESUBMITTED', 'EXPIRED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' },
      created_at: { type: DataTypes.DATE, allowNull: false },
      resolved_at: { type: DataTypes.DATE, allowNull: true },
    });
    await queryInterface.addIndex('admission_application_correction_requests', ['application_id', 'status', 'deadline_at'], {
      name: 'idx_applicant_correction_active',
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('admission_application_correction_requests');
  await queryInterface.dropTable('admission_application_draft_versions');
}
