import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('academic_units'))) {
    await queryInterface.createTable('academic_units', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(180), allowNull: false },
      unit_type: { type: DataTypes.ENUM('FACULTY', 'SCHOOL', 'INSTITUTE', 'COLLEGE', 'CENTER', 'OTHER'), allowNull: false },
      parent_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'academic_units', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      description: { type: DataTypes.TEXT, allowNull: true },
      head_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      contact_email: { type: DataTypes.STRING(190), allowNull: true },
      contact_phone: { type: DataTypes.STRING(30), allowNull: true },
      established_on: { type: DataTypes.DATEONLY, allowNull: true },
      is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await queryInterface.addIndex('academic_units', ['parent_id', 'is_active'], { name: 'idx_academic_units_parent_active' }).catch(() => undefined);
  await queryInterface.addIndex('academic_units', ['unit_type', 'is_active'], { name: 'idx_academic_units_type_active' }).catch(() => undefined);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('academic_units')) await queryInterface.dropTable('academic_units');
}
