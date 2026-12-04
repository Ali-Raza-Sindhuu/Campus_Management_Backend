import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, dropColumns, dropTables, fk, json, str, timestamps, uint } from '../migrationHelpers.js';

type IndexRow = { name: string };

async function addIndexIfMissing(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as IndexRow[];
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await addColumns(queryInterface, 'academic_records', {
    cgpa: { type: DataTypes.DECIMAL(4, 2), allowNull: true },
    subjects: json(true),
  });

  if (!(await queryInterface.tableExists('admission_eligibility_rule_sets'))) {
    await queryInterface.createTable('admission_eligibility_rule_sets', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      cycle_id: fk('admission_sessions', false, 'CASCADE'),
      program_id: fk('programs'),
      version: uint(false),
      name: str(120, false),
      description: DataTypes.TEXT,
      locked_at: { type: DataTypes.DATE, allowNull: true },
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      ...timestamps,
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_eligibility_rule_sets', ['cycle_id', 'program_id', 'version'], 'uq_admission_eligibility_rule_set_version', true);
  await addIndexIfMissing(queryInterface, 'admission_eligibility_rule_sets', ['cycle_id', 'program_id'], 'idx_admission_eligibility_scope');

  if (!(await queryInterface.tableExists('admission_eligibility_rules'))) {
    await queryInterface.createTable('admission_eligibility_rules', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      rule_set_id: fk('admission_eligibility_rule_sets', false, 'CASCADE'),
      type: str(40, false),
      parameters: json(false),
      any_of_group: str(40),
      sequence: uint(false),
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      ...timestamps,
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_eligibility_rules', ['rule_set_id', 'sequence'], 'uq_admission_eligibility_rule_order', true);
  await addIndexIfMissing(queryInterface, 'admission_eligibility_rules', ['rule_set_id', 'any_of_group'], 'idx_admission_eligibility_rule_group');

  if (!(await queryInterface.tableExists('admission_eligibility_evaluations'))) {
    await queryInterface.createTable('admission_eligibility_evaluations', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      application_id: fk('admission_applications'),
      rule_set_id: fk('admission_eligibility_rule_sets'),
      rule_set_version: uint(false),
      outcome: { type: DataTypes.ENUM('PASS', 'FAIL'), allowNull: false },
      snapshot: json(false),
      evaluated_at: { type: DataTypes.DATE, allowNull: false },
      evaluated_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_eligibility_evaluations', ['application_id', 'evaluated_at'], 'idx_admission_eligibility_evaluation_application');
  await addIndexIfMissing(queryInterface, 'admission_eligibility_evaluations', ['rule_set_id', 'evaluated_at'], 'idx_admission_eligibility_evaluation_rule_set');

  if (!(await queryInterface.tableExists('admission_merit_formulas'))) {
    await queryInterface.createTable('admission_merit_formulas', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      cycle_id: fk('admission_sessions', false, 'CASCADE'),
      program_id: fk('programs'),
      quota_type_id: fk('admission_quota_types', true, 'RESTRICT'),
      scope_key: str(48, false),
      components: json(false),
      tie_break_order: json(false),
      random_seed: str(128, false),
      locked_at: { type: DataTypes.DATE, allowNull: true },
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      ...timestamps,
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_merit_formulas', ['cycle_id', 'program_id', 'scope_key'], 'uq_admission_merit_formula_scope', true);
  await addIndexIfMissing(queryInterface, 'admission_merit_formulas', ['cycle_id', 'program_id'], 'idx_admission_merit_formula_scope');

  const permissions = [
    ...['view', 'create', 'update', 'delete', 'evaluate', 'version'].map((action) => [`admission.eligibility.${action}`, `Admission eligibility ${action}`] as const),
    ...['view', 'create', 'update', 'delete', 'validate', 'preview'].map((action) => [`admission.merit_formula.${action}`, `Admission merit formula ${action}`] as const),
  ];
  for (const [code, name] of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
       FROM roles role
       JOIN system_permissions permission ON permission.code = :code
       WHERE role.name IN ('SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }

  const legacyOfferings = await sequelize.query<{
    admissionSessionId: number;
    programId: number;
    minimumPercentage: string | null;
    requiredQualifications: string | null;
  }>(
    `SELECT admission_session_id AS admissionSessionId,
            program_id AS programId,
            minimum_percentage AS minimumPercentage,
            required_qualifications AS requiredQualifications
       FROM program_admission_sessions
      WHERE minimum_percentage IS NOT NULL
         OR required_qualifications IS NOT NULL
      ORDER BY admission_session_id, program_id, id`,
    { type: QueryTypes.SELECT },
  );

  for (const offering of legacyOfferings) {
    let qualifications: string[] = [];
    if (offering.requiredQualifications) {
      try {
        const parsed = JSON.parse(offering.requiredQualifications);
        if (Array.isArray(parsed)) qualifications = parsed.filter((value): value is string => typeof value === 'string');
      } catch {
        qualifications = [];
      }
    }

    await sequelize.query(
      `INSERT INTO admission_eligibility_rule_sets
       (cycle_id, program_id, version, name, description, locked_at, created_by, updated_by, created_at, updated_at)
       SELECT :cycleId, :programId, 1, :name, 'Preserved from the legacy program admission offering.', NULL, NULL, NULL, NOW(), NOW()
       FROM DUAL
       WHERE NOT EXISTS (
         SELECT 1 FROM admission_eligibility_rule_sets
         WHERE cycle_id = :cycleId AND program_id = :programId
       )`,
      { replacements: { cycleId: offering.admissionSessionId, programId: offering.programId, name: 'Legacy eligibility' } },
    );
    const ruleSetRows = await sequelize.query<{ id: number }>(
      `SELECT id FROM admission_eligibility_rule_sets
       WHERE cycle_id = :cycleId AND program_id = :programId AND version = 1
       LIMIT 1`,
      { replacements: { cycleId: offering.admissionSessionId, programId: offering.programId }, type: QueryTypes.SELECT },
    );
    const ruleSetId = ruleSetRows[0]?.id;
    if (!ruleSetId) continue;

    let sequence = 0;
    if (offering.minimumPercentage != null) {
      await sequelize.query(
        `INSERT INTO admission_eligibility_rules
         (rule_set_id, type, parameters, any_of_group, sequence, created_by, updated_by, created_at, updated_at)
         VALUES (:ruleSetId, 'MIN_PERCENTAGE', :parameters, NULL, :sequence, NULL, NULL, NOW(), NOW())`,
        { replacements: { ruleSetId, parameters: JSON.stringify({ minimum: Number(offering.minimumPercentage) }), sequence } },
      );
      sequence += 1;
    }

    const normalized = qualifications.map((value) => value.trim().toUpperCase());
    const highestLevel = normalized.includes('HSSC') || normalized.includes('INTERMEDIATE')
      ? 'INTERMEDIATE'
      : normalized.includes('DIPLOMA')
        ? 'DIPLOMA'
        : normalized.includes('BACHELOR')
          ? 'BACHELOR'
          : normalized.includes('MASTER')
            ? 'MASTER'
            : normalized.includes('PREVIOUS')
              ? 'BACHELOR'
              : normalized.includes('MATRIC')
                ? 'MATRIC'
                : null;
    if (highestLevel) {
      await sequelize.query(
        `INSERT INTO admission_eligibility_rules
         (rule_set_id, type, parameters, any_of_group, sequence, created_by, updated_by, created_at, updated_at)
         VALUES (:ruleSetId, 'MIN_EDUCATION_LEVEL', :parameters, NULL, :sequence, NULL, NULL, NOW(), NOW())`,
        { replacements: { ruleSetId, parameters: JSON.stringify({ minimumLevel: highestLevel }), sequence } },
      );
    }
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'admission_merit_formulas',
    'admission_eligibility_evaluations',
    'admission_eligibility_rules',
    'admission_eligibility_rule_sets',
  ]);
  await dropColumns(queryInterface, 'academic_records', ['cgpa', 'subjects']);
}
