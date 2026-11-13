import type { QueryInterface } from 'sequelize';
import { actor, bool, createTable, date, dropTables, enumOf, fk, idColumn, json, money, percent, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const COMPONENT_TYPES = ['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION'] as const;
  const CALC_TYPES = ['FIXED', 'PERCENT_OF_COMPONENT', 'FORMULA', 'HOURLY', 'PER_CREDIT_HOUR'] as const;
  const STATUTORY_TYPES = ['INCOME_TAX', 'SOCIAL_SECURITY', 'EOBI', 'PROVIDENT_FUND', 'GRATUITY', 'MINIMUM_WAGE'] as const;

  await createTable(
    queryInterface,
    'hr_salary_components',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(120, false),
      component_type: enumOf(COMPONENT_TYPES),
      calc_type: enumOf(CALC_TYPES, false, 'FIXED'),
      base_component_id: fk('hr_salary_components', true, 'SET NULL'),
      percent: percent(true),
      formula: text(true),
      is_taxable: bool(true),
      is_statutory: bool(false),
      display_order: uint(false, 1),
      status: enumOf(['ACTIVE', 'INACTIVE'], false, 'ACTIVE'),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_salary_structures',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(150, false),
      applies_to: json(),
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_salary_structure_items',
    {
      id: idColumn,
      structure_id: fk('hr_salary_structures', false, 'CASCADE'),
      component_id: fk('hr_salary_components', false, 'RESTRICT'),
      default_amount: money(true),
      default_percent: percent(true),
      ...timestamps,
    },
    [{ fields: ['structure_id', 'component_id'], name: 'uq_hr_struct_item', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_compensations',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      structure_id: fk('hr_salary_structures', true, 'SET NULL'),
      effective_from: date(false),
      effective_until: date(true),
      basic_amount: money(false),
      currency: str(3, false, 'PKR'),
      components: json(),
      status: enumOf(['DRAFT', 'APPROVED', 'SUPERSEDED'], false, 'APPROVED'),
      reason: text(true),
      created_by: actor(),
      approved_by: actor(),
      approved_at: date(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_hr_comp_emp_status' }]
  );

  await createTable(
    queryInterface,
    'hr_statutory_rule_sets',
    {
      id: idColumn,
      rule_type: enumOf(STATUTORY_TYPES),
      name: str(150, false),
      effective_from: date(false),
      effective_until: date(true),
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
      enforcement_mode: enumOf(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
      source_note: text(true),
      config: json(),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_loans',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      loan_type: enumOf(['LOAN', 'ADVANCE']),
      principal: money(false),
      installments: uint(false, 1),
      start_period: str(20, false),
      status: enumOf(['REQUESTED', 'APPROVED', 'ACTIVE', 'COMPLETED', 'CANCELLED'], false, 'ACTIVE'),
      balance: money(false),
      approved_by: actor(),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_hr_loan_emp_status' }]
  );

  await createTable(
    queryInterface,
    'hr_loan_installments',
    {
      id: idColumn,
      loan_id: fk('hr_loans', false, 'CASCADE'),
      due_period: str(20, false),
      amount: money(false),
      status: enumOf(['PENDING', 'RECOVERED', 'SKIPPED'], false, 'PENDING'),
      ...timestamps,
    },
    [{ fields: ['loan_id', 'due_period'], name: 'idx_hr_loan_inst_period' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_loan_installments',
    'hr_loans',
    'hr_statutory_rule_sets',
    'hr_compensations',
    'hr_salary_structure_items',
    'hr_salary_structures',
    'hr_salary_components',
  ]);
}
