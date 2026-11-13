import type { QueryInterface } from 'sequelize';
import { bool, createTable, dropTables, enumOf, fk, idColumn, json, str, text, timestamps } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_notification_rules', {
    id: { ...idColumn },
    code: str(64, false),
    triggerType: enumOf(['DOCUMENT_EXPIRY', 'CONTRACT_EXPIRY', 'PROBATION_DEADLINE', 'RETIREMENT_APPROACHING', 'TENURE_REVIEW_DUE'], false),
    threshold: json(true),
    recipients: json(false),
    isActive: bool(true),
    ...timestamps,
  });

  await createTable(queryInterface, 'hr_notifications', {
    id: { ...idColumn },
    employeeId: fk('hr_employees', true),
    ruleId: fk('hr_notification_rules', true),
    message: text(false),
    severity: enumOf(['INFO', 'WARNING', 'CRITICAL'], false),
    readAt: { type: 'DATETIME', allowNull: true },
    createdAt: { type: 'DATETIME', allowNull: false },
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_notifications', 'hr_notification_rules']);
}
