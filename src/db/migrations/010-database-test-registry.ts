import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('db_test_runs'))) await queryInterface.createTable('db_test_runs', {
    id: { type: DataTypes.STRING(36), primaryKey: true },
    label: { type: DataTypes.STRING(150), allowNull: false },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
  if (!(await queryInterface.tableExists('db_test_records'))) await queryInterface.createTable('db_test_records', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    run_id: { type: DataTypes.STRING(36), allowNull: false, references: { model: 'db_test_runs', key: 'id' }, onDelete: 'CASCADE' },
    table_name: { type: DataTypes.STRING(120), allowNull: false },
    primary_key: { type: DataTypes.STRING(120), allowNull: false },
    primary_value: { type: DataTypes.STRING(190), allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });
}
