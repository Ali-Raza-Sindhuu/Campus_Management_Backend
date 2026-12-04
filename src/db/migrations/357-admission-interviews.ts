import { DataTypes, type QueryInterface } from 'sequelize';

type IndexRow = { name: string };
async function idx(query: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const rows = await query.showIndex(table) as IndexRow[];
  if (!rows.some((row) => row.name === name)) await query.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await queryInterface.createTable('admission_interview_shortlist_rules', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    cycle_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    program_admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'program_admission_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    minimum_test_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    top_n: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'admission_entry_tests', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_interview_shortlist_rules', ['cycle_id', 'program_admission_session_id'], 'uq_admission_interview_shortlist_rule', true);

  await queryInterface.createTable('admission_interview_shortlists', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    rule_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_interview_shortlist_rules', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    rank_position: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    test_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'COMMITTED' },
    committed_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    committed_at: { type: DataTypes.DATE, allowNull: true },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_interview_shortlists', ['rule_id', 'application_id'], 'uq_admission_interview_shortlist', true);

  await queryInterface.createTable('admission_interview_rounds', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    cycle_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    program_admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'program_admission_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    name: { type: DataTypes.STRING(180), allowNull: false },
    room_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'academic_rooms', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    online_link: { type: DataTypes.STRING(1000), allowNull: true },
    interview_date: { type: DataTypes.DATEONLY, allowNull: false },
    slot_length_minutes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    breaks: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    chair_employee_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'hr_employees', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    criteria: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'DRAFT' },
    drop_high_low: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    locked_at: { type: DataTypes.DATE, allowNull: true },
    created_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    updated_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_interview_rounds', ['cycle_id', 'program_admission_session_id', 'interview_date'], 'idx_admission_interview_round');

  await queryInterface.createTable('admission_interview_panelists', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    round_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_interview_rounds', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    employee_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'hr_employees', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_interview_panelists', ['round_id', 'employee_id'], 'uq_admission_interview_panelist', true);

  await queryInterface.createTable('admission_interview_slots', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    round_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_interview_rounds', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    start_at: { type: DataTypes.DATE, allowNull: false },
    end_at: { type: DataTypes.DATE, allowNull: false },
    room_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'academic_rooms', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    online_link: { type: DataTypes.STRING(1000), allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'SCHEDULED' },
    cancellation_reason: DataTypes.TEXT,
    cancelled_at: { type: DataTypes.DATE, allowNull: true },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_interview_slots', ['round_id', 'application_id'], 'uq_admission_interview_slot_application', true);
  await idx(queryInterface, 'admission_interview_slots', ['room_id', 'start_at', 'end_at'], 'idx_admission_interview_slot_room');

  await queryInterface.createTable('admission_interview_scores', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    slot_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_interview_slots', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    panelist_employee_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'hr_employees', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    criteria_scores: { type: DataTypes.JSON, allowNull: false },
    total_score: { type: DataTypes.DECIMAL(7, 2), allowNull: false },
    recommendation: { type: DataTypes.STRING(20), allowNull: false },
    remarks: DataTypes.TEXT,
    submitted_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_interview_scores', ['slot_id', 'panelist_employee_id'], 'uq_admission_interview_score_panelist', true);

  await queryInterface.createTable('admission_interview_amendments', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    round_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_interview_rounds', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    slot_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_interview_slots', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    old_values: { type: DataTypes.JSON, allowNull: false },
    new_values: { type: DataTypes.JSON, allowNull: false },
    reason: { type: DataTypes.TEXT, allowNull: false },
    requested_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    approved_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDING' },
  }).catch(() => undefined);

  const permissions = [
    ...['view', 'create', 'update', 'delete', 'score', 'lock'].map((action) => [`admission.interview.${action}`, `Admission interview ${action}`]),
  ];
  for (const [code, name] of permissions) {
    await sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:name,NULL,NOW(),NOW())', { replacements: { code, name } });
    await sequelize.query(`INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r JOIN system_permissions p ON p.code=:code WHERE r.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`, { replacements: { code } });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  for (const table of ['admission_interview_amendments', 'admission_interview_scores', 'admission_interview_slots', 'admission_interview_panelists', 'admission_interview_rounds', 'admission_interview_shortlists', 'admission_interview_shortlist_rules']) {
    if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
  }
}
