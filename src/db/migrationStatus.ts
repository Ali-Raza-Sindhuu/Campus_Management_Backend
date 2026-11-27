import { QueryTypes } from 'sequelize';
import { sequelize } from './connection.js';
import { connectDatabase, disconnectDatabase } from './connection.js';
import '../models/index.js';
import { logger } from '../lib/logger.js';

const migrationNames = [
  '001-phase2',
  '002-auth-sessions',
  '003-domain-account-foundation',
  '004-admission-schema',
  '005-document-reviewer',
  '006-admission-wizard-fields',
  '007-admission-requirements-and-payment-review',
  '008-manual-admissions',
  '009-manual-document-audit',
  '010-database-test-registry',
  '011-admission-accounts',
  '012-admission-application-ownership',
  '013-academic-units',
  '014-department-academic-unit',
  '015-degree-types',
  '016-degree-degree-type',
  '017-academic-years',
  '018-semesters',
  '019-academic-calendar-events',
  '020-course-catalogue',
  '021-course-catalogue-indexes',
  '022-curriculum-management',
  '023-grading-and-academic-policies',
  '024-programme-requirements',
  '025-program-admission-pathway',
  '026-admission-selection-and-enrollment',
  '027-direct-admission-only',
  '028-direct-admission-lifecycle',
  '029-admission-notifications',
  '030-enrollment-rejection',
  '031-academic-foundation-completion',
  '032-manual-applicant-activation',
  '033-academic-structure-foundation',
  '034-course-structure-and-terms',
  '035-offerings-cohorts-pathways',
  '036-hec-reference-data',
  '037-admission-applicant-intake',
  '038-admission-seats-waitlist',
  '039-admission-fees-core',
  '040-admission-scholarships',
  '041-admission-refunds-deferrals-transfers-letters',
  '042-student-id-and-admission-records',
  '043-admission-reference-data',
  '044-student-course-registration-and-progression',
  '045-admission-policy-alignment',
  '046-admission-fine-ledger',
  '047-admission-email-outbox',
  '048-student-university-email',
  '049-admission-academic-handover',
  '050-academic-structure-completion',
  '051-curriculum-course-management-completion',
  '052-student-academic-management',
  '053-student-academic-schedule',
  '100-hr-foundation',
  '101-hr-permissions-roles',
  '102-hr-employees-core',
  '103-hr-employee-details',
  '104-hr-qualifications-eligibility',
  '105-hr-appointments-contracts',
  '106-hr-roles-letters',
  '107-hr-recruitment',
  '108-hr-teaching-assignments',
  '109-hr-workload-supervision',
  '110-hr-leave',
  '111-hr-attendance',
  '112-hr-appraisal-tenure',
  '113-hr-payroll-config',
  '114-hr-payroll-runs',
  '115-hr-payroll-outputs',
  '116-hr-reports',
  '117-hr-notifications',
  '118-hr-performance-planning',
  '119-hr-contract-templates',
  '120-hr-requisition-workflow',
  '118-admission-scholarship-types',
  '119-access-control-api',
  '120-academic-scheduling',
  '121-access-control-groups',
  '122-access-group-name-unique',
  '123-admin-module-workspaces',
  '124-academic-org-display-fields',
  '125-programme-master-fields',
  '126-hr-qa-environment',
  '127-hr-approval-cycles',
  '128-hr-requisition-approval-permission',
  '129-hr-recruitment-lifecycle',
  '130-hr-recruitment-onboarding-template',
  '131-hr-recruitment-offer-separation',
  '132-hr-onboarding-completion-remarks',
  '133-hr-candidate-onboarding-employee-nullability',
  '134-hr-interview-score-unique-panelist',
  '135-hr-approval-inbox-notifications',
  '136-hr-vacancy-publishing',
  '137-concurrency-foundation',
  '138-content-posts',
  '139-academic-backbone-integrity',
  '140-profile-course-grading-contracts',
  '141-student-sis-relational-foundation',
  '142-student-id-roll-number-formats',
  '143-student-status-history-nullable-previous',
  '144-hr-integrity-constraints',
  '180-library',
  '181-library-unpaid-fine-threshold',
  '200-student-finance-core',
  '201-finance-roles-permissions',
  '220-course-registration-and-attendance',
];

try {
  await connectDatabase();
  const queryInterface = sequelize.getQueryInterface();
  if (!(await queryInterface.tableExists('schema_migrations'))) {
    for (const name of migrationNames) logger.info(`${name}: pending`);
  } else {
    const rows = await sequelize.query<{ name: string }>(
      'SELECT name FROM schema_migrations',
      { type: QueryTypes.SELECT },
    );
    const applied = new Set(rows.map((row) => row.name));
    for (const name of migrationNames) logger.info(`${name}: ${applied.has(name) ? 'applied' : 'pending'}`);
  }
} catch (error) {
  logger.error('Could not check migration status.', error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
