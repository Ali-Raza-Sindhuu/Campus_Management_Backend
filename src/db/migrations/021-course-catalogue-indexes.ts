import { type QueryInterface } from 'sequelize';

type IndexInfo = { name: string; unique?: boolean; fields: Array<{ attribute: string }> };

async function addIndexIfMissing(queryInterface: QueryInterface, tableName: string, fields: string[], name: string, unique = false): Promise<void> {
  const indexes = await queryInterface.showIndex(tableName) as unknown as IndexInfo[];
  if (indexes.some((index) => index.name === name || (unique && index.unique && index.fields.map((field) => field.attribute).join(',') === fields.join(',')))) return;
  await queryInterface.addIndex(tableName, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addIndexIfMissing(queryInterface, 'courses', ['category_id', 'is_active'], 'idx_courses_category_active');
  await addIndexIfMissing(queryInterface, 'courses', ['department_id', 'is_active'], 'idx_courses_department_active');
  await addIndexIfMissing(queryInterface, 'courses', ['status', 'is_active'], 'idx_courses_status_active');
  await addIndexIfMissing(queryInterface, 'course_prerequisites', ['course_id', 'prerequisite_course_id'], 'uq_course_prerequisite', true);
  await addIndexIfMissing(queryInterface, 'course_prerequisites', ['prerequisite_course_id'], 'idx_course_prerequisite_target');
  await addIndexIfMissing(queryInterface, 'course_equivalencies', ['course_id', 'equivalent_course_id'], 'uq_course_equivalency', true);
  await addIndexIfMissing(queryInterface, 'course_equivalencies', ['equivalent_course_id'], 'idx_course_equivalency_target');
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  for (const [tableName, indexName] of [['courses', 'idx_courses_category_active'], ['courses', 'idx_courses_department_active'], ['courses', 'idx_courses_status_active'], ['course_prerequisites', 'uq_course_prerequisite'], ['course_prerequisites', 'idx_course_prerequisite_target'], ['course_equivalencies', 'uq_course_equivalency'], ['course_equivalencies', 'idx_course_equivalency_target']] as const) {
    const indexes = await queryInterface.showIndex(tableName) as unknown as IndexInfo[];
    if (indexes.some((index) => index.name === indexName)) await queryInterface.removeIndex(tableName, indexName);
  }
}
