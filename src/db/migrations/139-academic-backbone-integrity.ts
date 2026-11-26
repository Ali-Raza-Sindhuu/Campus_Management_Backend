import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, idColumn, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('academic_calendar_events')) {
    await addColumns(queryInterface, 'academic_calendar_events', {
      window_type: { type: DataTypes.STRING(40), allowNull: true },
    });
    await queryInterface.addIndex('academic_calendar_events', ['semester_id', 'window_type', 'starts_at'], { name: 'idx_calendar_semester_window_start' }).catch(() => undefined);
  }
  if (await queryInterface.tableExists('academic_timetable_slots')) {
    await addColumns(queryInterface, 'academic_timetable_slots', { version: uint(false, 0) });
  }
  if (await queryInterface.tableExists('curriculum_versions')) {
    await addColumns(queryInterface, 'curriculum_versions', { version: uint(false, 0) });
  }
  if (await queryInterface.tableExists('course_offering_sections')) {
    await addColumns(queryInterface, 'course_offering_sections', {
      enrolled_count: uint(false, 0),
      waitlist_capacity: uint(false, 0),
    });
  }
  await createTable(queryInterface, 'academic_active_semester_guard', {
    id: idColumn,
    semester_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'semesters', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
  });
  const rows = await queryInterface.sequelize.query('SELECT id FROM academic_active_semester_guard WHERE id = 1');
  if (!rows[0].length) await queryInterface.bulkInsert('academic_active_semester_guard', [{ id: 1, semester_id: null }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['academic_active_semester_guard']);
  if (await queryInterface.tableExists('course_offering_sections')) await dropColumns(queryInterface, 'course_offering_sections', ['enrolled_count', 'waitlist_capacity']);
  if (await queryInterface.tableExists('curriculum_versions')) await dropColumns(queryInterface, 'curriculum_versions', ['version']);
  if (await queryInterface.tableExists('academic_timetable_slots')) await dropColumns(queryInterface, 'academic_timetable_slots', ['version']);
  if (await queryInterface.tableExists('academic_calendar_events')) await dropColumns(queryInterface, 'academic_calendar_events', ['window_type']);
}
