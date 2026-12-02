import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, dropColumns, dropTables, fk, text, uint } from '../migrationHelpers.js';

const referenceLevels = [
  { code: 'CERT', name: 'Certificate', rank: 1 },
  { code: 'DIP', name: 'Diploma', rank: 2 },
  { code: 'ADP', name: 'Associate Degree', rank: 3 },
  { code: 'BS', name: 'Bachelor', rank: 4 },
  { code: 'MS', name: 'Master', rank: 5 },
  { code: 'MPHIL', name: 'MPhil', rank: 6 },
  { code: 'PHD', name: 'PhD', rank: 7 },
] as const;

const levelCodeForDegreeType = (code: string, awardLevel: string | null): string | null => {
  const byAwardLevel: Record<string, string> = {
    CERTIFICATE: 'CERT',
    SHORT_COURSE: 'CERT',
    DIPLOMA: 'DIP',
    POST_GRADUATE_DIPLOMA: 'DIP',
    ASSOCIATE_DEGREE: 'ADP',
    BACHELOR: 'BS',
    MASTER: 'MS',
    MPHIL: 'MPHIL',
    DOCTORATE: 'PHD',
  };
  const upperCode = code.toUpperCase();
  const byCode: Record<string, string> = {
    CERTIFICATE: 'CERT',
    SHORT_COURSE: 'CERT',
    DIPLOMA: 'DIP',
    PGD: 'DIP',
    ADP: 'ADP',
    BS: 'BS',
    BS4: 'BS',
    BS5: 'BS',
    MS: 'MS',
    MPHIL: 'MPHIL',
    PHD: 'PHD',
  };
  return byCode[upperCode] ?? (awardLevel ? byAwardLevel[awardLevel] ?? null : null);
};

interface StructureRuleValues {
  minimum_regular_semesters: number | string | null;
  maximum_completion_semesters: number | string | null;
  minimum_credit_hours: number | string | null;
  maximum_credit_hours: number | string | null;
  minimum_graduation_cgpa: number | string | null;
}

function commonRuleValue(rules: StructureRuleValues[], field: keyof StructureRuleValues): number | null {
  if (!rules.length) return null;
  const values = rules.map((rule) => rule[field]);
  if (values.some((value) => value === null || value === undefined)) return null;
  const numbers = values.map(Number);
  return numbers.every((value) => value === numbers[0]) ? numbers[0] : null;
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  const now = new Date();
  const degreeLevelColumns = await queryInterface.describeTable('degree_levels');
  await addColumns(queryInterface, 'degree_levels', {
    rank: uint(true),
    default_duration_semesters: uint(true),
    max_duration_semesters: uint(true),
    min_credit_hours: uint(true),
    max_credit_hours: uint(true),
    min_graduation_cgpa: { type: DataTypes.DECIMAL(3, 2), allowNull: true },
    description: text(),
    status: { type: DataTypes.ENUM('active', 'inactive', 'archived'), allowNull: false, defaultValue: 'active' },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
  });

  if (degreeLevelColumns.is_active) {
    await sequelize.query(
      "UPDATE degree_levels SET status = CASE WHEN is_active = 1 THEN 'active' ELSE 'inactive' END",
      { type: QueryTypes.UPDATE },
    );
    await dropColumns(queryInterface, 'degree_levels', ['is_active']);
  }
  await queryInterface.changeColumn('degree_levels', 'code', {
    type: DataTypes.STRING(30),
    allowNull: false,
  });
  await queryInterface.changeColumn('degree_levels', 'name', {
    type: DataTypes.STRING(120),
    allowNull: false,
  });

  const existing = await sequelize.query<{ id: number; code: string }>(
    'SELECT id, code FROM degree_levels',
    { type: QueryTypes.SELECT },
  );
  for (const row of existing) {
    const canonicalCode = row.code.toUpperCase();
    if (canonicalCode !== row.code) {
      await sequelize.query(
        'UPDATE degree_levels SET code = :code WHERE id = :id',
        { replacements: { code: canonicalCode, id: row.id }, type: QueryTypes.UPDATE },
      );
    }
  }

  const levelCount = await queryInterface.sequelize.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM degree_levels',
    { type: QueryTypes.SELECT },
  );
  if (Number(levelCount[0]?.total ?? 0) === 0) {
    await queryInterface.bulkInsert('degree_levels', referenceLevels.map((level) => ({
      ...level,
      status: 'active',
      created_by: null,
      updated_by: null,
      created_at: now,
      updated_at: now,
    })));
  } else {
    for (const level of referenceLevels) {
      const [row] = await sequelize.query<{ id: number }>(
        'SELECT id FROM degree_levels WHERE code = :code',
        { replacements: { code: level.code }, type: QueryTypes.SELECT },
      );
      if (row) {
        await sequelize.query(
          'UPDATE degree_levels SET name = :name, rank = COALESCE(rank, :rank), updated_at = :now WHERE id = :id',
          { replacements: { name: level.name, rank: level.rank, now, id: row.id }, type: QueryTypes.UPDATE },
        );
      }
    }
  }

  await addColumns(queryInterface, 'programs', {
    degree_level_id: fk('degree_levels', true, 'SET NULL'),
  });
  await addColumns(queryInterface, 'programme_structure_rules', {
    degree_level_id: fk('degree_levels', true, 'SET NULL'),
  });

  await sequelize.query(`
    UPDATE programs p
    LEFT JOIN degrees d ON d.id = p.degree_id
    LEFT JOIN degree_types t ON t.id = d.degree_type_id
    LEFT JOIN degree_levels l ON l.code = CASE
      WHEN UPPER(t.code) IN ('BS', 'BS4', 'BS5') OR t.award_level = 'BACHELOR' THEN 'BS'
      WHEN UPPER(t.code) = 'ADP' OR t.award_level = 'ASSOCIATE_DEGREE' THEN 'ADP'
      WHEN UPPER(t.code) = 'MS' OR t.award_level = 'MASTER' THEN 'MS'
      WHEN UPPER(t.code) = 'MPHIL' OR t.award_level = 'MPHIL' THEN 'MPHIL'
      WHEN UPPER(t.code) = 'PHD' OR t.award_level = 'DOCTORATE' THEN 'PHD'
      WHEN UPPER(t.code) IN ('CERTIFICATE', 'SHORT_COURSE') OR t.award_level IN ('CERTIFICATE', 'SHORT_COURSE') THEN 'CERT'
      WHEN UPPER(t.code) IN ('DIPLOMA', 'PGD') OR t.award_level IN ('DIPLOMA', 'POST_GRADUATE_DIPLOMA') THEN 'DIP'
      WHEN UPPER(d.abbreviation) IN ('BS', 'BS4', 'BS5', 'BBA', 'BA', 'BSC') THEN 'BS'
      WHEN UPPER(d.abbreviation) = 'ADP' THEN 'ADP'
      WHEN UPPER(d.abbreviation) IN ('MS', 'MSC', 'MA', 'MBA') THEN 'MS'
      WHEN UPPER(d.abbreviation) = 'MPHIL' THEN 'MPHIL'
      WHEN UPPER(d.abbreviation) = 'PHD' THEN 'PHD'
      WHEN UPPER(d.abbreviation) IN ('CERT', 'CERTIFICATE') THEN 'CERT'
      WHEN UPPER(d.abbreviation) IN ('DIP', 'DIPLOMA', 'PGD') THEN 'DIP'
      ELSE NULL
    END
    SET p.degree_level_id = COALESCE(p.degree_level_id, l.id)
    WHERE p.degree_level_id IS NULL
  `);

  await sequelize.query(`
    UPDATE programme_structure_rules r
    JOIN degree_types t ON t.id = r.degree_type_id
    JOIN degree_levels l ON l.code = CASE
      WHEN UPPER(t.code) IN ('BS', 'BS4', 'BS5') OR t.award_level = 'BACHELOR' THEN 'BS'
      WHEN UPPER(t.code) = 'ADP' OR t.award_level = 'ASSOCIATE_DEGREE' THEN 'ADP'
      WHEN UPPER(t.code) = 'MS' OR t.award_level = 'MASTER' THEN 'MS'
      WHEN UPPER(t.code) = 'MPHIL' OR t.award_level = 'MPHIL' THEN 'MPHIL'
      WHEN UPPER(t.code) = 'PHD' OR t.award_level = 'DOCTORATE' THEN 'PHD'
      WHEN UPPER(t.code) IN ('CERTIFICATE', 'SHORT_COURSE') OR t.award_level IN ('CERTIFICATE', 'SHORT_COURSE') THEN 'CERT'
      WHEN UPPER(t.code) IN ('DIPLOMA', 'PGD') OR t.award_level IN ('DIPLOMA', 'POST_GRADUATE_DIPLOMA') THEN 'DIP'
      ELSE NULL
    END
    SET r.degree_level_id = l.id
    WHERE r.degree_level_id IS NULL
  `);

  const degreeTypes = await sequelize.query<{ id: number; code: string; award_level: string | null }>(
    'SELECT id, code, award_level FROM degree_types',
    { type: QueryTypes.SELECT },
  );
  const valuesByLevel = new Map<string, StructureRuleValues[]>();
  for (const degreeType of degreeTypes) {
    const levelCode = levelCodeForDegreeType(degreeType.code, degreeType.award_level);
    if (!levelCode) continue;
    const rules = await sequelize.query<StructureRuleValues>(
      `SELECT minimum_regular_semesters, maximum_completion_semesters, minimum_credit_hours, maximum_credit_hours, minimum_graduation_cgpa
       FROM programme_structure_rules
       WHERE degree_type_id = :degreeTypeId AND status = 'PUBLISHED'
         AND effective_from <= CURRENT_DATE()
         AND (effective_until IS NULL OR effective_until >= CURRENT_DATE())
       ORDER BY effective_from DESC LIMIT 1`,
      { replacements: { degreeTypeId: degreeType.id }, type: QueryTypes.SELECT },
    );
    if (rules[0]) valuesByLevel.set(levelCode, [...(valuesByLevel.get(levelCode) ?? []), rules[0]]);
  }

  for (const level of referenceLevels) {
    const ruleValues = valuesByLevel.get(level.code) ?? [];
    if (!ruleValues.length) continue;
    await sequelize.query(
      `UPDATE degree_levels SET
        default_duration_semesters = COALESCE(default_duration_semesters, :defaultDuration),
        max_duration_semesters = COALESCE(max_duration_semesters, :maxDuration),
        min_credit_hours = COALESCE(min_credit_hours, :minCreditHours),
        max_credit_hours = COALESCE(max_credit_hours, :maxCreditHours),
        min_graduation_cgpa = COALESCE(min_graduation_cgpa, :minCgpa)
       WHERE code = :code`,
      {
        replacements: {
          code: level.code,
          defaultDuration: commonRuleValue(ruleValues, 'minimum_regular_semesters'),
          maxDuration: commonRuleValue(ruleValues, 'maximum_completion_semesters'),
          minCreditHours: commonRuleValue(ruleValues, 'minimum_credit_hours'),
          maxCreditHours: commonRuleValue(ruleValues, 'maximum_credit_hours'),
          minCgpa: commonRuleValue(ruleValues, 'minimum_graduation_cgpa'),
        },
        type: QueryTypes.UPDATE,
      },
    );
  }

  await sequelize.query('UPDATE programme_structure_rules SET minimum_graduation_cgpa = NULL', {
    type: QueryTypes.UPDATE,
  });

  for (const [table, indexName, fields, unique] of [
    ['degree_levels', 'uq_degree_level_rank', ['rank'], true],
    ['degree_levels', 'uq_degree_level_name', ['name'], true],
    ['programme_structure_rules', 'idx_structure_rule_degree_level', ['degree_level_id', 'status'], false],
  ] as const) {
    const indexes = await queryInterface.showIndex(table);
    const hasIndex = Array.isArray(indexes) && indexes.some((index: { name?: string }) => index.name === indexName);
    if (!hasIndex) await queryInterface.addIndex(table, [...fields], { name: indexName, unique });
  }

  await dropTables(queryInterface, ['degree_level_rules']);

  const permissions = ['view', 'create', 'update', 'delete'].map((action) => ({
    code: `academic.degree_level.${action}`,
    name: `Academic degree level ${action}`,
  }));
  for (const permission of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: permission, type: QueryTypes.INSERT },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW()
       FROM roles r JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER')`,
      { replacements: { code: permission.code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only migration: degree-level values and links are now authoritative.
}
