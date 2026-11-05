import { QueryTypes } from 'sequelize';
import { sequelize } from './connection.js';
import { connectDatabase, disconnectDatabase } from './connection.js';
import '../models/index.js';

const migrationNames = ['001-phase2', '002-auth-sessions', '003-domain-account-foundation', '004-admission-schema', '005-document-reviewer', '006-admission-wizard-fields', '007-admission-requirements-and-payment-review', '008-manual-admissions', '009-manual-document-audit', '010-database-test-registry'];

try {
  await connectDatabase();
  const queryInterface = sequelize.getQueryInterface();
  if (!(await queryInterface.tableExists('schema_migrations'))) {
    for (const name of migrationNames) console.log(`${name}: pending`);
  } else {
    const rows = await sequelize.query<{ name: string }>(
      'SELECT name FROM schema_migrations',
      { type: QueryTypes.SELECT },
    );
    const applied = new Set(rows.map((row) => row.name));
    for (const name of migrationNames) console.log(`${name}: ${applied.has(name) ? 'applied' : 'pending'}`);
  }
} catch (error) {
  console.error('Could not check migration status.', error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
