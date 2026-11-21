import { DataTypes, type QueryInterface } from 'sequelize';
import { createTable, dropTables, fk, idColumn, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'institution_profiles', {
    id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true },
    name: str(180, false),
    short_name: str(50),
    code: { ...str(40, false), unique: true },
    institution_type: { type: DataTypes.ENUM('UNIVERSITY', 'COLLEGE', 'INSTITUTE'), allowNull: false },
    email: str(190, false),
    phone: str(40),
    website: str(255),
    address: text(),
    city: str(100),
    country: str(100),
    status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), allowNull: false, defaultValue: 'ACTIVE' },
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  });
  await createTable(queryInterface, 'academic_rooms', {
    id: { ...idColumn },
    code: { ...str(40, false), unique: true },
    name: str(120),
    block: str(120, false),
    floor: str(30),
    type: str(80, false),
    capacity: { ...uint(false) },
    equipment: text(),
    area: { type: DataTypes.DECIMAL(8, 2), allowNull: true },
    description: text(),
    status: { type: DataTypes.ENUM('AVAILABLE', 'UNDER_MAINTENANCE', 'INACTIVE'), allowNull: false, defaultValue: 'AVAILABLE' },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['status', 'block'], name: 'idx_academic_rooms_status_block' }]);
  await createTable(queryInterface, 'academic_timetable_slots', {
    id: { ...idColumn },
    semester_id: fk('semesters'),
    section_instructor_id: fk('section_instructors'),
    cohort_section_id: fk('programme_cohort_sections', true, 'SET NULL'),
    room_id: fk('academic_rooms'),
    day_of_week: { type: DataTypes.ENUM('MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'), allowNull: false },
    start_time: { type: DataTypes.TIME, allowNull: false },
    end_time: { type: DataTypes.TIME, allowNull: false },
    class_type: { type: DataTypes.ENUM('LECTURE', 'LAB', 'TUTORIAL'), allowNull: false },
    status: { type: DataTypes.ENUM('PLANNED', 'PUBLISHED', 'CANCELLED'), allowNull: false, defaultValue: 'PLANNED' },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [
    { fields: ['semester_id', 'day_of_week', 'status'], name: 'idx_timetable_semester_day_status' },
    { fields: ['room_id', 'semester_id', 'day_of_week'], name: 'idx_timetable_room_day' },
    { fields: ['section_instructor_id', 'semester_id', 'day_of_week'], name: 'idx_timetable_instructor_day' },
    { fields: ['cohort_section_id', 'semester_id', 'day_of_week'], name: 'idx_timetable_cohort_section_day' },
  ]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['academic_timetable_slots', 'academic_rooms', 'institution_profiles']);
}
