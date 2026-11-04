import { sequelize } from './connection.js';
import '../models/index.js';
import { DataTypes, QueryTypes } from 'sequelize';
import { up } from './migrations/001-phase2.js';
import { up as createAuthSessions } from './migrations/002-auth-sessions.js';

const migrations = [
  { name: '001-phase2', run: up },
  { name: '002-auth-sessions', run: createAuthSessions },
];

export async function runMigrations(): Promise<void> {
  const queryInterface = sequelize.getQueryInterface();
  if (!(await queryInterface.tableExists('schema_migrations'))) {
    await queryInterface.createTable('schema_migrations', {
      name: { type: DataTypes.STRING(120), primaryKey: true },
      applied_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  const appliedRows = await sequelize.query<{ name: string }>(
    'SELECT name FROM schema_migrations',
    { type: QueryTypes.SELECT },
  );
  const applied = new Set(appliedRows.map((row) => row.name));
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    await migration.run(queryInterface);
    await queryInterface.bulkInsert('schema_migrations', [{ name: migration.name, applied_at: new Date() }]);
  }
  await sequelize.sync();
}
