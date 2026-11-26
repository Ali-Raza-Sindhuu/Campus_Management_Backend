import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

async function hasColumn(queryInterface: QueryInterface, table: string, column: string): Promise<boolean> {
  const rows = await queryInterface.sequelize.query<{ count: number }>(
    `SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = :table AND column_name = :column`,
    { replacements: { table, column }, type: QueryTypes.SELECT },
  );
  return Number(rows[0]?.count ?? 0) > 0;
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('sequences', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    name: { type: DataTypes.STRING(80), allowNull: false },
    scope: { type: DataTypes.STRING(120), allowNull: false, defaultValue: 'GLOBAL' },
    current_value: { type: DataTypes.BIGINT.UNSIGNED, allowNull: false, defaultValue: 0 },
    updated_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  });
  await queryInterface.addIndex('sequences', ['name', 'scope'], { unique: true, name: 'uq_sequences_name_scope' });
  await queryInterface.createTable('idempotency_keys', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    key: { type: DataTypes.STRING(190), allowNull: false, unique: true },
    user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    route: { type: DataTypes.STRING(255), allowNull: false },
    request_hash: { type: DataTypes.STRING(64), allowNull: false },
    response_status: { type: DataTypes.INTEGER, allowNull: true },
    response_body: { type: DataTypes.JSON, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    expires_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('idempotency_keys', ['expires_at'], { name: 'idx_idempotency_expires' });
  await queryInterface.createTable('job_runs', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    job_name: { type: DataTypes.STRING(120), allowNull: false },
    period_key: { type: DataTypes.STRING(120), allowNull: false },
    status: { type: DataTypes.ENUM('RUNNING', 'SUCCEEDED', 'FAILED'), allowNull: false, defaultValue: 'RUNNING' },
    started_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    finished_at: { type: DataTypes.DATE, allowNull: true },
  });
  await queryInterface.addIndex('job_runs', ['job_name', 'period_key'], { unique: true, name: 'uq_job_runs_name_period' });
  if (!(await hasColumn(queryInterface, 'teachers_user', 'employee_id'))) {
    await queryInterface.addColumn('teachers_user', 'employee_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
    await queryInterface.addIndex('teachers_user', ['employee_id'], { unique: true, name: 'uq_teachers_user_employee' });
    await queryInterface.addConstraint('teachers_user', { fields: ['employee_id'], type: 'foreign key', name: 'fk_teachers_user_employee', references: { table: 'hr_employees', field: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
  }
  await queryInterface.sequelize.query(`INSERT IGNORE INTO roles (name) VALUES ('TEACHER')`);
}

export async function down(_queryInterface: QueryInterface): Promise<void> {
  // Applied migrations are intentionally not rolled back by the application.
}
