import type { QueryInterface } from 'sequelize';
import { QueryTypes } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable('hr_onboarding_tasks');
  if (!columns.employee_id) return;
  if (!columns.employee_id.allowNull) {
    await queryInterface.sequelize.query(
      'ALTER TABLE hr_onboarding_tasks MODIFY COLUMN employee_id INT UNSIGNED NULL',
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const [candidateTask] = await queryInterface.sequelize.query<{ id: number }>(
    'SELECT id FROM hr_onboarding_tasks WHERE employee_id IS NULL LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (candidateTask) {
    throw new Error('Cannot require an employee for onboarding tasks while candidate onboarding tasks exist.');
  }
  const columns = await queryInterface.describeTable('hr_onboarding_tasks');
  if (columns.employee_id?.allowNull) {
    await queryInterface.sequelize.query(
      'ALTER TABLE hr_onboarding_tasks MODIFY COLUMN employee_id INT UNSIGNED NOT NULL',
    );
  }
}
