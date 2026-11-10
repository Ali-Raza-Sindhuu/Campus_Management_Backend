import { QueryTypes } from 'sequelize';
import { sequelize } from './connection.js';
import { connectDatabase, disconnectDatabase } from './connection.js';
import '../models/index.js';

const migrationNames = ['001-phase2', '002-auth-sessions', '003-domain-account-foundation', '004-admission-schema', '005-document-reviewer', '006-admission-wizard-fields', '007-admission-requirements-and-payment-review', '008-manual-admissions', '009-manual-document-audit', '010-database-test-registry', '011-admission-accounts', '012-admission-application-ownership', '013-academic-units', '014-department-academic-unit', '015-degree-types', '016-degree-degree-type', '017-academic-years', '018-semesters', '019-academic-calendar-events', '020-course-catalogue', '021-course-catalogue-indexes', '022-curriculum-management', '023-grading-and-academic-policies', '024-programme-requirements', '025-program-admission-pathway', '026-admission-selection-and-enrollment', '027-direct-admission-only', '028-direct-admission-lifecycle', '029-admission-notifications', '030-enrollment-rejection', '031-academic-foundation-completion', '032-manual-applicant-activation'];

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
