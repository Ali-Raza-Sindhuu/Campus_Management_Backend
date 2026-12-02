import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;

  await addColumns(queryInterface, 'courses', {
    grading_type: { type: DataTypes.ENUM('graded', 'pass_fail'), allowNull: false, defaultValue: 'graded' },
  });
  await sequelize.query(
    "UPDATE courses SET grading_type = CASE WHEN grading_mode = 'PASS_FAIL' THEN 'pass_fail' ELSE 'graded' END",
    { type: QueryTypes.UPDATE },
  );

  const [courseWithoutDepartment] = await sequelize.query<{ id: number }>(
    'SELECT id FROM courses WHERE department_id IS NULL LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (courseWithoutDepartment) {
    throw new Error(`Course ${courseWithoutDepartment.id} has no department; assign a department before rerunning migration 332.`);
  }

  await queryInterface.changeColumn('courses', 'department_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false,
    references: { model: 'departments', key: 'id' },
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
  });

  await queryInterface.changeColumn('courses', 'status', {
    type: DataTypes.ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED'),
    allowNull: false,
    defaultValue: 'ACTIVE',
  });
  await sequelize.query(
    "UPDATE courses SET status = 'ARCHIVED', is_active = 0 WHERE is_active = 0",
    { type: QueryTypes.UPDATE },
  );

  await sequelize.query('UPDATE courses SET code = TRIM(code), name = TRIM(name)');

  if (await queryInterface.tableExists('course_learning_outcomes')) {
    const outcomes = await queryInterface.describeTable('course_learning_outcomes');
    await addColumns(queryInterface, 'course_learning_outcomes', {
      code: { type: DataTypes.STRING(30), allowNull: true },
    });
    await sequelize.query(`
      UPDATE course_learning_outcomes o
      JOIN (
        SELECT id,
               CONCAT('CLO-', ROW_NUMBER() OVER (PARTITION BY course_id ORDER BY COALESCE(display_order, 1), id)) AS generated_code
        FROM course_learning_outcomes
      ) generated ON generated.id = o.id
      SET o.code = generated.generated_code
      WHERE o.code IS NULL OR TRIM(o.code) = ''
    `, { type: QueryTypes.UPDATE });
    await queryInterface.changeColumn('course_learning_outcomes', 'code', {
      type: DataTypes.STRING(30),
      allowNull: false,
    });
    if (!outcomes.position) {
      await queryInterface.addColumn('course_learning_outcomes', 'position', {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        defaultValue: 1,
      });
      await sequelize.query(
        'UPDATE course_learning_outcomes SET position = display_order',
        { type: QueryTypes.UPDATE },
      );
    }
  }

  const indexes = await queryInterface.showIndex('courses');
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'uq_courses_code_ci')) {
    await queryInterface.addIndex('courses', ['code'], {
      name: 'uq_courses_code_ci',
      unique: true,
    });
  }

  if (await queryInterface.tableExists('course_learning_outcomes')) {
    const outcomeIndexes = await queryInterface.showIndex('course_learning_outcomes');
    if (!Array.isArray(outcomeIndexes) || !outcomeIndexes.some((index: { name?: string }) => index.name === 'uq_course_outcome_code')) {
      await queryInterface.addIndex('course_learning_outcomes', ['course_id', 'code'], {
        name: 'uq_course_outcome_code',
        unique: true,
      });
    }
  }

  for (const [code, name] of [
    ['academic.course.view', 'View academic courses'],
    ['academic.course.create', 'Create academic courses'],
    ['academic.course.update', 'Update academic courses'],
    ['academic.course.delete', 'Delete academic courses'],
  ] as const) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN','ADMIN','ACADEMIC_MANAGER','ACADEMIC_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only deployment migration.
}
