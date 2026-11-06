import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('course_categories'))) {
    await queryInterface.createTable('course_categories', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, code: { type: DataTypes.STRING(40), allowNull: false, unique: true }, name: { type: DataTypes.STRING(120), allowNull: false }, description: { type: DataTypes.TEXT, allowNull: true }, is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  if (!(await queryInterface.tableExists('courses'))) {
    await queryInterface.createTable('courses', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, category_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'course_categories', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, department_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'departments', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, code: { type: DataTypes.STRING(40), allowNull: false, unique: true }, name: { type: DataTypes.STRING(180), allowNull: false }, description: { type: DataTypes.TEXT, allowNull: true }, credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, level: { type: DataTypes.STRING(40), allowNull: true }, status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), allowNull: false, defaultValue: 'ACTIVE' }, is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('courses', ['category_id', 'is_active'], { name: 'idx_courses_category_active' });
    await queryInterface.addIndex('courses', ['department_id', 'is_active'], { name: 'idx_courses_department_active' });
    await queryInterface.addIndex('courses', ['status', 'is_active'], { name: 'idx_courses_status_active' });
  }
  if (!(await queryInterface.tableExists('course_prerequisites'))) {
    await queryInterface.createTable('course_prerequisites', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, prerequisite_course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, minimum_grade: { type: DataTypes.STRING(20), allowNull: true }, is_mandatory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('course_prerequisites', ['course_id', 'prerequisite_course_id'], { name: 'uq_course_prerequisite', unique: true });
    await queryInterface.addIndex('course_prerequisites', ['prerequisite_course_id'], { name: 'idx_course_prerequisite_target' });
  }
  if (!(await queryInterface.tableExists('course_equivalencies'))) {
    await queryInterface.createTable('course_equivalencies', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, equivalent_course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, equivalency_type: { type: DataTypes.ENUM('EXACT', 'REPLACEMENT'), allowNull: false, defaultValue: 'EXACT' }, description: { type: DataTypes.TEXT, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('course_equivalencies', ['course_id', 'equivalent_course_id'], { name: 'uq_course_equivalency', unique: true });
    await queryInterface.addIndex('course_equivalencies', ['equivalent_course_id'], { name: 'idx_course_equivalency_target' });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('course_equivalencies')) await queryInterface.dropTable('course_equivalencies');
  if (await queryInterface.tableExists('course_prerequisites')) await queryInterface.dropTable('course_prerequisites');
  if (await queryInterface.tableExists('courses')) await queryInterface.dropTable('courses');
  if (await queryInterface.tableExists('course_categories')) await queryInterface.dropTable('course_categories');
}
