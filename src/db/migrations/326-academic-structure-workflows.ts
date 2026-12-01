import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const prerequisites = await queryInterface.describeTable('course_prerequisites');
  if (!prerequisites.relation_type) {
    await queryInterface.addColumn('course_prerequisites', 'relation_type', { type: DataTypes.ENUM('PREREQUISITE', 'COREQUISITE', 'ANTIREQUISITE'), allowNull: false, defaultValue: 'PREREQUISITE' });
    await queryInterface.addIndex('course_prerequisites', ['course_id', 'relation_type'], { name: 'idx_course_relation_type' }).catch(() => undefined);
  }
  if (!(await queryInterface.tableExists('course_learning_outcomes'))) {
    await queryInterface.createTable('course_learning_outcomes', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, outcome: { type: DataTypes.TEXT, allowNull: false }, display_order: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 }, created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('course_learning_outcomes', ['course_id', 'display_order'], { name: 'idx_course_learning_outcomes_order' });
  }
  const versions = await queryInterface.describeTable('curriculum_versions');
  if (!versions.total_credit_hours) await queryInterface.addColumn('curriculum_versions', 'total_credit_hours', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  await queryInterface.sequelize.query("UPDATE course_prerequisites SET relation_type = 'PREREQUISITE' WHERE relation_type IS NULL", { type: QueryTypes.BULKUPDATE });
}

export async function down(): Promise<void> { /* Forward-only deployment migration. */ }
