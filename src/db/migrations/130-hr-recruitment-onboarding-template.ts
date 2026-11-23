import type { QueryInterface } from 'sequelize';
import { addColumns, bool, dropColumns, fk } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_onboarding_tasks', {
    is_required: bool(true),
  });
  await addColumns(queryInterface, 'hr_offers', {
    onboarding_template_id: fk('hr_onboarding_templates', true, 'SET NULL'),
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumns(queryInterface, 'hr_offers', ['onboarding_template_id']);
  await dropColumns(queryInterface, 'hr_onboarding_tasks', ['is_required']);
}
