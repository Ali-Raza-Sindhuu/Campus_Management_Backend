import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, uint } from '../migrationHelpers.js';

type IndexRow = { name: string; unique: boolean; fields: Array<{ attribute?: string; name?: string }> };

async function addIndexIfMissing(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as IndexRow[];
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  const duplicateNames = await sequelize.query<{ name: string; count: number }>(
    'SELECT name, COUNT(*) AS count FROM admission_sessions GROUP BY name HAVING COUNT(*) > 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (duplicateNames.length) {
    throw new Error(`Admission cycle names must be unique before migration; duplicate name: ${duplicateNames[0].name}`);
  }
  const duplicateIntakes = await sequelize.query<{ intakeSemesterId: number; count: number }>(
    'SELECT intake_semester_id AS intakeSemesterId, COUNT(*) AS count FROM admission_sessions WHERE intake_semester_id IS NOT NULL GROUP BY intake_semester_id HAVING COUNT(*) > 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (duplicateIntakes.length) {
    throw new Error(`Only one admission cycle may own an intake term; duplicate intake term id: ${duplicateIntakes[0].intakeSemesterId}`);
  }

  await addColumns(queryInterface, 'admission_sessions', {
    code: { type: DataTypes.STRING(40), allowNull: true },
    degree_level_id: fk('degree_levels', true, 'SET NULL'),
    application_open_at: { type: DataTypes.DATE, allowNull: true },
    application_close_at: { type: DataTypes.DATE, allowNull: true },
    late_close_at: { type: DataTypes.DATE, allowNull: true },
    test_start: { type: DataTypes.DATE, allowNull: true },
    test_end: { type: DataTypes.DATE, allowNull: true },
    merit_publish_date: { type: DataTypes.DATE, allowNull: true },
    enrollment_deadline: { type: DataTypes.DATE, allowNull: true },
  });
  await sequelize.query(
    "UPDATE admission_sessions SET code = CONCAT('LEGACY-', id) WHERE code IS NULL OR code = ''",
    { type: QueryTypes.UPDATE },
  );
  await sequelize.query(
    `UPDATE admission_sessions
     SET application_open_at = COALESCE(application_open_at, TIMESTAMP(application_start_date)),
         application_close_at = COALESCE(application_close_at, TIMESTAMP(application_end_date))
     WHERE application_open_at IS NULL OR application_close_at IS NULL`,
    { type: QueryTypes.UPDATE },
  );
  await queryInterface.changeColumn('admission_sessions', 'code', {
    type: DataTypes.STRING(40),
    allowNull: false,
  });
  await queryInterface.changeColumn('admission_sessions', 'status', {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'DRAFT',
  });
  await addIndexIfMissing(queryInterface, 'admission_sessions', ['code'], 'uq_admission_session_code', true);
  await addIndexIfMissing(queryInterface, 'admission_sessions', ['name'], 'uq_admission_session_name', true);
  await addIndexIfMissing(queryInterface, 'admission_sessions', ['intake_semester_id'], 'uq_admission_session_intake_term', true);
  await addIndexIfMissing(queryInterface, 'admission_sessions', ['intake_semester_id', 'status'], 'idx_admission_session_intake_status');

  await addColumns(queryInterface, 'program_admission_sessions', {
    specialization_id: fk('academic_specializations', true, 'RESTRICT'),
  });
  await queryInterface.changeColumn('program_admission_sessions', 'application_fee', {
    type: DataTypes.DECIMAL(12, 2),
    allowNull: true,
  });
  await addIndexIfMissing(
    queryInterface,
    'program_admission_sessions',
    ['program_id', 'admission_session_id'],
    'idx_program_session_fk_support',
  );
  const offeringIndexes = await queryInterface.showIndex('program_admission_sessions') as IndexRow[];
  for (const index of offeringIndexes) {
    const fields = index.fields.map((field) => field.attribute ?? field.name).filter(Boolean).sort();
    if (index.unique && fields.join(',') === ['admission_session_id', 'program_id'].sort().join(',')) {
      await queryInterface.removeIndex('program_admission_sessions', index.name);
    }
  }
  await addIndexIfMissing(
    queryInterface,
    'program_admission_sessions',
    ['program_id', 'admission_session_id', 'specialization_id'],
    'uq_program_session_specialization',
    true,
  );
  await addIndexIfMissing(queryInterface, 'program_admission_sessions', ['admission_session_id', 'program_id'], 'idx_admission_session_program_seats');

  await addColumns(queryInterface, 'academic_program_offerings', {
    admission_session_id: fk('admission_sessions', true, 'SET NULL'),
  });
  await addIndexIfMissing(queryInterface, 'academic_program_offerings', ['admission_session_id', 'program_id'], 'idx_academic_offering_admission_cycle');
  await sequelize.query(
    `UPDATE academic_program_offerings apo
     JOIN (
       SELECT intake_semester_id, MIN(id) AS admission_session_id
       FROM admission_sessions
       WHERE intake_semester_id IS NOT NULL
       GROUP BY intake_semester_id
       HAVING COUNT(*) = 1
     ) cycle ON cycle.intake_semester_id = apo.intake_semester_id
     JOIN program_admission_sessions pas
       ON pas.admission_session_id = cycle.admission_session_id
      AND pas.program_id = apo.program_id
     SET apo.admission_session_id = cycle.admission_session_id,
         apo.seats = (
           SELECT COALESCE(SUM(seat_row.available_seats), 0)
           FROM program_admission_sessions seat_row
           WHERE seat_row.admission_session_id = cycle.admission_session_id
             AND seat_row.program_id = apo.program_id
         )`,
    { type: QueryTypes.UPDATE },
  );

  if (!(await queryInterface.tableExists('admission_quota_types'))) {
    await queryInterface.createTable('admission_quota_types', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      code: { type: DataTypes.STRING(40), allowNull: false },
      name: { type: DataTypes.STRING(120), allowNull: false },
      priority: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 100 },
      description: { type: DataTypes.TEXT, allowNull: true },
      is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      created_by: fk('users', true, 'SET NULL'),
      updated_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_quota_types', ['code'], 'uq_admission_quota_type_code', true);
  await addIndexIfMissing(queryInterface, 'admission_quota_types', ['is_active', 'priority'], 'idx_admission_quota_type_lookup');

  await sequelize.query(
    `INSERT IGNORE INTO admission_quota_types (code, name, priority, description, is_active, created_at, updated_at)
     SELECT quota_code, MIN(name), 100, NULL, 1, NOW(), NOW()
     FROM program_seat_quotas
     GROUP BY quota_code`,
    { type: QueryTypes.INSERT },
  );
  await sequelize.query(
    `INSERT IGNORE INTO admission_quota_types (code, name, priority, description, is_active, created_at, updated_at)
     VALUES ('OPEN_MERIT', 'Open Merit', 0, 'Open merit seats for applicants not assigned to a reserved quota.', 1, NOW(), NOW())`,
    { type: QueryTypes.INSERT },
  );

  await addColumns(queryInterface, 'program_seat_quotas', {
    quota_type_id: fk('admission_quota_types', true, 'RESTRICT'),
    release_after_round: uint(true),
  });
  await sequelize.query(
    `UPDATE program_seat_quotas quota
     JOIN admission_quota_types quota_type ON quota_type.code = quota.quota_code
     SET quota.quota_type_id = quota_type.id
     WHERE quota.quota_type_id IS NULL`,
    { type: QueryTypes.UPDATE },
  );
  const nullQuotaTypes = await sequelize.query<{ count: number }>(
    'SELECT COUNT(*) AS count FROM program_seat_quotas WHERE quota_type_id IS NULL',
    { type: QueryTypes.SELECT },
  );
  if (Number(nullQuotaTypes[0]?.count ?? 0) > 0) {
    throw new Error('Some existing program seat quotas could not be linked to a quota type.');
  }
  await queryInterface.changeColumn('program_seat_quotas', 'quota_type_id', fk('admission_quota_types', false, 'RESTRICT'));
  await addIndexIfMissing(queryInterface, 'program_seat_quotas', ['quota_type_id'], 'idx_program_seat_quota_type');

  const overAllocated = await sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count
     FROM program_admission_sessions offering
     JOIN (
       SELECT program_admission_session_id, SUM(seats) AS quota_seats
       FROM program_seat_quotas
       GROUP BY program_admission_session_id
     ) quota ON quota.program_admission_session_id = offering.id
     WHERE quota.quota_seats > offering.available_seats`,
    { type: QueryTypes.SELECT },
  );
  if (Number(overAllocated[0]?.count ?? 0) > 0) {
    throw new Error('Some existing quota totals exceed their program seat totals; resolve these conflicts before migration.');
  }

  const openQuota = await sequelize.query<{ id: number }>(
    "SELECT id FROM admission_quota_types WHERE code = 'OPEN_MERIT' LIMIT 1",
    { type: QueryTypes.SELECT },
  );
  const openQuotaTypeId = openQuota[0]?.id;
  if (!openQuotaTypeId) throw new Error('The Open Merit reference quota type could not be created.');

  await sequelize.query(
    `UPDATE program_seat_quotas open_quota
     JOIN (
       SELECT offering.id AS program_admission_session_id,
              GREATEST(offering.available_seats - COALESCE(SUM(CASE WHEN quota.quota_code <> 'OPEN_MERIT' THEN quota.seats ELSE 0 END), 0), 0) AS open_seats
       FROM program_admission_sessions offering
       LEFT JOIN program_seat_quotas quota ON quota.program_admission_session_id = offering.id
       GROUP BY offering.id, offering.available_seats
     ) capacity ON capacity.program_admission_session_id = open_quota.program_admission_session_id
     SET open_quota.seats = capacity.open_seats,
         open_quota.quota_type_id = :quotaTypeId,
         open_quota.name = 'Open Merit'
     WHERE open_quota.quota_code = 'OPEN_MERIT'`,
    { replacements: { quotaTypeId: openQuotaTypeId }, type: QueryTypes.UPDATE },
  );
  await sequelize.query(
    `INSERT INTO program_seat_quotas
       (program_admission_session_id, quota_code, name, seats, applicant_types, minimum_percentage_override,
        requires_verification, unused_seats_policy, release_unused_from, quota_type_id, release_after_round, created_at, updated_at)
     SELECT offering.id, 'OPEN_MERIT', 'Open Merit',
            GREATEST(offering.available_seats - COALESCE(SUM(CASE WHEN quota.quota_code <> 'OPEN_MERIT' THEN quota.seats ELSE 0 END), 0), 0),
            NULL, NULL, 1, 'LAPSE', NULL, :quotaTypeId, NULL, NOW(), NOW()
     FROM program_admission_sessions offering
     LEFT JOIN program_seat_quotas quota ON quota.program_admission_session_id = offering.id
     GROUP BY offering.id, offering.available_seats
     HAVING GREATEST(offering.available_seats - COALESCE(SUM(CASE WHEN quota.quota_code <> 'OPEN_MERIT' THEN quota.seats ELSE 0 END), 0), 0) > 0
        AND SUM(CASE WHEN quota.quota_code = 'OPEN_MERIT' THEN 1 ELSE 0 END) = 0`,
    { replacements: { quotaTypeId: openQuotaTypeId }, type: QueryTypes.INSERT },
  );

  const permissions = [
    ...['view', 'create', 'update', 'delete', 'open', 'close', 'transition', 'clone'].map((action) => [`admission.cycle.${action}`, `Admission cycle ${action}`] as const),
    ...['view', 'create', 'update', 'delete'].map((action) => [`admission.program_seat.${action}`, `Admission program seat ${action}`] as const),
    ...['view', 'create', 'update', 'delete'].map((action) => [`admission.quota.${action}`, `Admission quota ${action}`] as const),
  ];
  for (const [code, name] of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
       FROM roles role
       JOIN system_permissions permission ON permission.code = :code
       WHERE role.name IN ('SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only: later admission records and seat allocations depend on these relationships.
}
