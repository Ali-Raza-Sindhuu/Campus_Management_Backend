import { type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.addConstraint('programme_cohort_sections', { fields: ['program_restriction_id'], type: 'foreign key', name: 'fk_sis_section_program_restriction', references: { table: 'programs', field: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  await queryInterface.addConstraint('sis_import_jobs', { fields: ['created_by'], type: 'foreign key', name: 'fk_sis_import_job_creator', references: { table: 'users', field: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  await queryInterface.addConstraint('sis_import_row_results', { fields: ['student_user_id'], type: 'foreign key', name: 'fk_sis_import_row_student', references: { table: 'users', field: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
}
export async function down(): Promise<void> { /* forward-only */ }
