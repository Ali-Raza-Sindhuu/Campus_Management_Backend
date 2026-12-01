import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

async function addColumnIfMissing(queryInterface: QueryInterface, table: string, column: string, definition: object): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (!columns[column]) await queryInterface.addColumn(table, column, definition as never);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumnIfMissing(queryInterface, 'academic_years', 'is_current', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  await addColumnIfMissing(queryInterface, 'semesters', 'is_current', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  await queryInterface.addIndex('academic_years', ['is_current', 'status'], { name: 'idx_academic_year_current' }).catch(() => undefined);
  await queryInterface.addIndex('semesters', ['is_current', 'status'], { name: 'idx_semester_current' }).catch(() => undefined);
  if (!(await queryInterface.tableExists('academic_buildings'))) {
    await queryInterface.createTable('academic_buildings', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, code: { type: DataTypes.STRING(40), allowNull: false, unique: true }, name: { type: DataTypes.STRING(120), allowNull: false }, status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'ACTIVE' }, created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addColumnIfMissing(queryInterface, 'academic_rooms', 'building_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'academic_buildings', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  await addColumnIfMissing(queryInterface, 'section_instructors', 'is_primary', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  await queryInterface.sequelize.query("UPDATE section_instructors SET is_primary = 1 WHERE role = 'LEAD' AND status IN ('PLANNED','CONFIRMED')", { type: QueryTypes.BULKUPDATE });
  await queryInterface.addIndex('academic_rooms', ['building_id', 'code'], { name: 'uq_academic_room_building_code', unique: true }).catch(() => undefined);
  await queryInterface.addIndex('section_instructors', ['section_id', 'is_primary', 'status'], { name: 'idx_section_instructor_primary' }).catch(() => undefined);
}

export async function down(): Promise<void> { /* Forward-only deployment migration. */ }
