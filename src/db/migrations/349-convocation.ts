import { DataTypes, type QueryInterface } from 'sequelize';
import { createTable, fk, idColumn, timestamps, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(
    queryInterface,
    'convocation_events',
    {
      id: idColumn,
      title: { type: DataTypes.STRING(180), allowNull: false },
      academic_year_id: fk('academic_years'),
      date: { type: DataTypes.DATEONLY, allowNull: false },
      venue: { type: DataTypes.STRING(255), allowNull: false },
      registration_deadline: { type: DataTypes.DATEONLY, allowNull: true },
      status: {
        type: DataTypes.ENUM('DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED'),
        allowNull: false,
        defaultValue: 'DRAFT',
      },
      version: uint(false, 0),
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      ...timestamps,
    },
    [
      { fields: ['academic_year_id', 'date'], name: 'idx_convocation_year_date' },
      { fields: ['status', 'date'], name: 'idx_convocation_status_date' },
    ]
  );
  await createTable(
    queryInterface,
    'convocation_registrations',
    {
      id: idColumn,
      event_id: fk('convocation_events', false, 'CASCADE'),
      student_id: fk('users'),
      graduation_application_id: fk('graduation_applications'),
      status: {
        type: DataTypes.ENUM('INVITED', 'CONFIRMED', 'DECLINED', 'ATTENDED', 'ABSENT'),
        allowNull: false,
        defaultValue: 'INVITED',
      },
      guest_count: uint(false, 0),
      attendance_marked_at: { type: DataTypes.DATE, allowNull: true },
      attendance_marked_by: fk('users', true, 'SET NULL'),
      award: { type: DataTypes.STRING(255), allowNull: true },
      ...timestamps,
    },
    [
      { fields: ['event_id', 'student_id'], name: 'uq_convocation_event_student', unique: true },
      { fields: ['event_id', 'status'], name: 'idx_convocation_registration_status' },
    ]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  for (const table of ['convocation_registrations', 'convocation_events']) {
    if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
  }
}
