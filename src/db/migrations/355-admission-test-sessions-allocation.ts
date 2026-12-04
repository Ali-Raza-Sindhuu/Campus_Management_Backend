import { DataTypes, type QueryInterface } from 'sequelize';

type IndexRow = { name: string };
async function idx(query: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const rows = await query.showIndex(table) as IndexRow[];
  if (!rows.some((row) => row.name === name)) await query.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  if (!(await queryInterface.tableExists('admission_entry_tests'))) {
    await queryInterface.createTable('admission_entry_tests', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      cycle_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      name: { type: DataTypes.STRING(180), allowNull: false },
      total_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: false },
      duration_minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      negative_marking: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
      allocation_order: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PROGRAM_NAME' },
      random_seed: { type: DataTypes.STRING(128), allowNull: true },
      roll_number_format: { type: DataTypes.STRING(100), allowNull: false, defaultValue: 'T{year}-{sequence}' },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'DRAFT' },
      instructions: DataTypes.TEXT,
      created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await idx(queryInterface, 'admission_entry_tests', ['cycle_id', 'status'], 'idx_admission_entry_test_cycle');

  if (!(await queryInterface.tableExists('admission_entry_test_program_scopes'))) {
    await queryInterface.createTable('admission_entry_test_program_scopes', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_entry_tests', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
      program_admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'program_admission_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    });
  }
  await idx(queryInterface, 'admission_entry_test_program_scopes', ['test_id', 'program_admission_session_id'], 'uq_admission_entry_test_scope', true);

  await queryInterface.createTable('admission_test_sessions', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_entry_tests', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    test_date: { type: DataTypes.DATEONLY, allowNull: false },
    start_time: { type: DataTypes.TIME, allowNull: false },
    end_time: { type: DataTypes.TIME, allowNull: false },
    shift: { type: DataTypes.STRING(40), allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'DRAFT' },
    published_slips: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    allocation_commit_token: { type: DataTypes.STRING(64), allowNull: true },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_sessions', ['test_id', 'test_date', 'shift'], 'idx_admission_test_session');

  await queryInterface.createTable('admission_test_venue_rooms', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    room_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'academic_rooms', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    test_capacity: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    gender_restriction: { type: DataTypes.STRING(10), allowNull: true },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_venue_rooms', ['session_id', 'room_id'], 'uq_admission_test_venue_room', true);

  await queryInterface.createTable('admission_test_candidates', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_entry_tests', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'admission_test_sessions', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    venue_room_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'admission_test_venue_rooms', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    roll_number: { type: DataTypes.STRING(40), allowNull: true },
    seat_number: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    attendance_status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'NOT_RECORDED' },
    special_needs: { type: DataTypes.JSON, allowNull: true },
    allocated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    allocated_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_candidates', ['test_id', 'application_id'], 'uq_admission_test_candidate', true);
  await idx(queryInterface, 'admission_test_candidates', ['test_id', 'roll_number'], 'uq_admission_test_roll_number', true);
  await idx(queryInterface, 'admission_test_candidates', ['session_id', 'venue_room_id'], 'idx_admission_test_candidate_room');

  await queryInterface.createTable('admission_test_roll_sequences', {
    test_id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, references: { model: 'admission_entry_tests', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    last_value: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);

  await queryInterface.createTable('admission_test_roll_slips', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    candidate_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_candidates', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
    slip_data: { type: DataTypes.JSON, allowNull: false },
    pdf_path: { type: DataTypes.STRING(500), allowNull: true },
    generated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    generated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_roll_slips', ['candidate_id', 'version'], 'uq_admission_test_roll_slip_version', true);

  await queryInterface.createTable('admission_test_allocation_events', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    candidate_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_candidates', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    event_type: { type: DataTypes.STRING(40), allowNull: false },
    previous_venue_room_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    new_venue_room_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    previous_seat_number: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    new_seat_number: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    actor_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    note: DataTypes.TEXT,
    occurred_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_allocation_events', ['session_id', 'candidate_id'], 'idx_admission_test_allocation_event');

  const permissions = [
    ...['view', 'create', 'update', 'delete'].map((action) => [`admission.test.${action}`, `Admission test ${action}`]),
    ...['view', 'preview', 'commit', 'move'].map((action) => [`admission.test_allocation.${action}`, `Admission test allocation ${action}`]),
    ...['view', 'generate', 'reissue', 'publish'].map((action) => [`admission.roll_slip.${action}`, `Admission roll slip ${action}`]),
  ];
  for (const [code, name] of permissions) {
    await sequelize.query('INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code,:name,NULL,NOW(),NOW())', { replacements: { code, name } });
    await sequelize.query(`INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r JOIN system_permissions p ON p.code=:code WHERE r.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`, { replacements: { code } });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  for (const table of ['admission_test_allocation_events', 'admission_test_roll_slips', 'admission_test_roll_sequences', 'admission_test_candidates', 'admission_test_venue_rooms', 'admission_test_sessions', 'admission_entry_test_program_scopes', 'admission_entry_tests']) {
    if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
  }
}
