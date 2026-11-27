import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, dropColumns, str } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'student_id_formats', {
    identifier_type: { type: DataTypes.ENUM('STUDENT_ID', 'ROLL_NUMBER'), allowNull: false, defaultValue: 'STUDENT_ID' },
  });
  await addColumns(queryInterface, 'student_id_registry', {
    identifier_type: { type: DataTypes.ENUM('STUDENT_ID', 'ROLL_NUMBER'), allowNull: false, defaultValue: 'STUDENT_ID' },
  });
  await addColumns(queryInterface, 'students_user', { roll_number: { ...str(60), unique: true } });
  await addColumns(queryInterface, 'student_admission_records', { roll_number: str(60) });
  await queryInterface.addIndex('student_id_registry', ['application_id', 'identifier_type'], {
    name: 'uq_student_id_registry_application_type',
    unique: true,
  });
  await queryInterface.removeIndex('student_id_registry', 'application_id');
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.addIndex('student_id_registry', ['application_id'], { name: 'application_id', unique: true });
  await queryInterface.removeIndex('student_id_registry', 'uq_student_id_registry_application_type');
  await dropColumns(queryInterface, 'student_admission_records', ['roll_number']);
  await dropColumns(queryInterface, 'students_user', ['roll_number']);
  await dropColumns(queryInterface, 'student_id_registry', ['identifier_type']);
  await dropColumns(queryInterface, 'student_id_formats', ['identifier_type']);
}
