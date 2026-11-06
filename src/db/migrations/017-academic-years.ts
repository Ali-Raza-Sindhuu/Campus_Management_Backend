import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('academic_years'))) {
    await queryInterface.createTable('academic_years', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, code: { type: DataTypes.STRING(30), allowNull: false, unique: true }, name: { type: DataTypes.STRING(120), allowNull: false }, start_date: { type: DataTypes.DATEONLY, allowNull: false }, end_date: { type: DataTypes.DATEONLY, allowNull: false }, status: { type: DataTypes.ENUM('DRAFT', 'UPCOMING', 'ACTIVE', 'COMPLETED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, description: { type: DataTypes.TEXT, allowNull: true }, created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
}
export async function down(queryInterface: QueryInterface): Promise<void> { if (await queryInterface.tableExists('academic_years')) await queryInterface.dropTable('academic_years'); }
