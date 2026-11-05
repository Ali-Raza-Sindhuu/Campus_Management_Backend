import { sequelize } from './connection.js';
import '../models/index.js';
import { DataTypes, QueryTypes } from 'sequelize';
import { up } from './migrations/001-phase2.js';
import { up as createAuthSessions } from './migrations/002-auth-sessions.js';
import { up as createDomainAccountFoundation } from './migrations/003-domain-account-foundation.js';
import { up as createAdmissionSchema } from './migrations/004-admission-schema.js';
import { up as addDocumentReviewer } from './migrations/005-document-reviewer.js';
import { up as addAdmissionWizardFields } from './migrations/006-admission-wizard-fields.js';
import { up as addAdmissionRequirementsAndPaymentReview } from './migrations/007-admission-requirements-and-payment-review.js';
import { up as addManualAdmissions } from './migrations/008-manual-admissions.js';
import { up as addManualDocumentAudit } from './migrations/009-manual-document-audit.js';
import { up as addDatabaseTestRegistry } from './migrations/010-database-test-registry.js';
import { up as addAdmissionAccounts } from './migrations/011-admission-accounts.js';

const migrations = [
  { name: '001-phase2', run: up },
  { name: '002-auth-sessions', run: createAuthSessions },
  { name: '003-domain-account-foundation', run: createDomainAccountFoundation },
  { name: '004-admission-schema', run: createAdmissionSchema },
  { name: '005-document-reviewer', run: addDocumentReviewer },
  { name: '006-admission-wizard-fields', run: addAdmissionWizardFields },
  { name: '007-admission-requirements-and-payment-review', run: addAdmissionRequirementsAndPaymentReview },
  { name: '008-manual-admissions', run: addManualAdmissions },
  { name: '009-manual-document-audit', run: addManualDocumentAudit },
  { name: '010-database-test-registry', run: addDatabaseTestRegistry },
  { name: '011-admission-accounts', run: addAdmissionAccounts },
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
}
