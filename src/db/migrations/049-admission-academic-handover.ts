import type { QueryInterface } from 'sequelize';
import { DataTypes, QueryTypes } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('programme_cohort_sections'))) {
    await queryInterface.createTable('programme_cohort_sections', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      cohort_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'programme_cohorts', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      section_code: { type: DataTypes.STRING(20), allowNull: false }, capacity: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      status: { type: DataTypes.ENUM('OPEN', 'CLOSED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' },
      created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('programme_cohort_sections', ['cohort_id', 'section_code'], { unique: true, name: 'uq_programme_cohort_section_code' });
  }
  const table = await queryInterface.describeTable('student_admission_records');
  if (!table.section_id) await queryInterface.addColumn('student_admission_records', 'section_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'programme_cohort_sections', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  const enrollment = await queryInterface.describeTable('admission_enrollments');
  if (!enrollment.section_id) await queryInterface.addColumn('admission_enrollments', 'section_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'programme_cohort_sections', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  await queryInterface.addIndex('student_admission_records', ['cohort_id', 'section_id', 'status'], { name: 'idx_admission_record_grouping' }).catch(() => undefined);
  for (const role of ['ADMISSION_MANAGER', 'ADMISSION_OFFICER', 'CASHIER', 'FINANCE_MANAGER', 'ACADEMIC_MANAGER', 'FACULTY_DEAN', 'DEPARTMENT_HEAD', 'ACADEMIC_OFFICER']) {
    await queryInterface.sequelize.query('INSERT IGNORE INTO roles (name, created_at, updated_at) VALUES (:name, NOW(), NOW())', { replacements: { name: role }, type: QueryTypes.INSERT });
  }
}
