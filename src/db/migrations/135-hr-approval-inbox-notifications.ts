import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, dropColumns, optionalFk, json, str, text } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_requisitions', {
    current_approver_user_id: await optionalFk(queryInterface, 'users', true, 'SET NULL'),
    approval_block_reason: text(true),
  });
  await addColumns(queryInterface, 'hr_notifications', {
    user_id: await optionalFk(queryInterface, 'users', true, 'SET NULL'),
    title: str(180, true),
    notification_type: str(60, false, 'GENERAL'),
    entity_type: str(60, true),
    entity_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    link: str(500, true),
    metadata: json(true),
  });
  const notificationIndexes = await queryInterface.showIndex('hr_notifications') as Array<{ name: string }>;
  if (!notificationIndexes.some((index) => index.name === 'idx_hr_notification_user_read')) {
    await queryInterface.addIndex('hr_notifications', ['user_id', 'readAt'], { name: 'idx_hr_notification_user_read' });
  }
  const requisitionIndexes = await queryInterface.showIndex('hr_requisitions') as Array<{ name: string }>;
  if (!requisitionIndexes.some((index) => index.name === 'idx_hr_requisition_current_approver')) {
    await queryInterface.addIndex('hr_requisitions', ['current_approver_user_id', 'status'], { name: 'idx_hr_requisition_current_approver' });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const notificationIndexes = await queryInterface.showIndex('hr_notifications') as Array<{ name: string }>;
  if (notificationIndexes.some((index) => index.name === 'idx_hr_notification_user_read')) {
    await queryInterface.removeIndex('hr_notifications', 'idx_hr_notification_user_read');
  }
  const requisitionIndexes = await queryInterface.showIndex('hr_requisitions') as Array<{ name: string }>;
  if (requisitionIndexes.some((index) => index.name === 'idx_hr_requisition_current_approver')) {
    await queryInterface.removeIndex('hr_requisitions', 'idx_hr_requisition_current_approver');
  }
  await dropColumns(queryInterface, 'hr_notifications', ['user_id', 'title', 'notification_type', 'entity_type', 'entity_id', 'link', 'metadata']);
  await dropColumns(queryInterface, 'hr_requisitions', ['current_approver_user_id', 'approval_block_reason']);
}
