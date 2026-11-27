import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, enumOf, fk, idColumn, str, timestamps, uint } from '../migrationHelpers.js';

const money = (allowNull = false, defaultValue?: number) => ({
  type: DataTypes.DECIMAL(14, 2),
  allowNull,
  ...(defaultValue !== undefined ? { defaultValue } : {}),
});

async function addIndexIfMissing(
  queryInterface: QueryInterface,
  table: string,
  fields: string[],
  options: { name: string; unique?: boolean },
): Promise<void> {
  const indexes = (await queryInterface.showIndex(table)) as Array<{ name?: string }>;
  if (!indexes.some((idx) => idx.name === options.name)) {
    await queryInterface.addIndex(table, fields, options);
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  // 1. Per-student lock row for ledger/challan/payment serialization
  await createTable(queryInterface, 'student_finance_accounts', {
    id: idColumn,
    student_user_id: { ...fk('users'), unique: true },
    currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
    version: uint(false, 0),
    ...timestamps,
  });

  // 2. Append-only student ledger (single source of truth)
  await createTable(
    queryInterface,
    'student_ledger_entries',
    {
      id: idColumn,
      student_user_id: fk('users'),
      semester_id: fk('semesters', true, 'SET NULL'),
      entry_type: enumOf(
        ['CHARGE', 'PAYMENT', 'WAIVER', 'SCHOLARSHIP', 'FINE', 'REFUND', 'ADJUSTMENT', 'REVERSAL'],
        false,
      ),
      amount: money(false),
      currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
      fee_head_id: fk('fee_heads', true, 'SET NULL'),
      challan_id: fk('fee_challans', true, 'SET NULL'),
      reference_type: str(60, false),
      reference_id: str(100, false),
      description: str(500, false),
      idempotency_key: { ...str(150, false), unique: true },
      reversed_entry_id: { ...fk('student_ledger_entries', true, 'RESTRICT'), unique: true },
      posted_by: fk('users', true, 'SET NULL'),
      posted_at: { type: DataTypes.DATE, allowNull: false },
    },
    [
      { fields: ['student_user_id', 'posted_at'], name: 'idx_sle_student_posted' },
      { fields: ['student_user_id', 'semester_id'], name: 'idx_sle_student_semester' },
      { fields: ['challan_id'], name: 'idx_sle_challan' },
    ],
  );

  // 3. Finance settings
  await createTable(queryInterface, 'finance_settings', {
    id: idColumn,
    grace_days: uint(false, 0),
    min_payment_percent_for_registration: { type: DataTypes.DECIMAL(5, 2), allowNull: false, defaultValue: 50 },
    fine_cap_per_challan: money(false, 5000),
    daily_fine_amount: money(false, 100),
    challan_prefix: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'CH' },
    challan_validity_days: uint(false, 15),
    bank_accounts: { type: DataTypes.JSON, allowNull: true },
    version: uint(false, 0),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  });

  // 4. Extend existing admission fee tables for student-semester finance
  await addColumns(queryInterface, 'fee_heads', {
    version: uint(false, 0),
  });

  await addColumns(queryInterface, 'fee_structures', {
    semester_number: uint(true),
    version: uint(false, 0),
  });

  await queryInterface.changeColumn('fee_structure_items', 'basis', {
    type: DataTypes.ENUM('FIXED', 'PER_CREDIT_HOUR', 'PER_COURSE', 'PERCENT_OF_TUITION'),
    allowNull: false,
    defaultValue: 'FIXED',
  });
  await addColumns(queryInterface, 'fee_structure_items', {
    semester_number: uint(true),
    international_amount: money(true),
    version: uint(false, 0),
  });

  await queryInterface.changeColumn('admission_fee_assessments', 'application_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addColumns(queryInterface, 'admission_fee_assessments', {
    student_user_id: fk('users', true, 'CASCADE'),
    semester_id: fk('semesters', true, 'SET NULL'),
    sponsor_share_total: money(false, 0),
    scholarship_total: money(false, 0),
  });
  await addIndexIfMissing(queryInterface, 'admission_fee_assessments', ['student_user_id', 'semester_id'], {
    name: 'uq_assessment_student_semester',
    unique: true,
  });

  await queryInterface.changeColumn('fee_challans', 'application_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await queryInterface.changeColumn('fee_challans', 'status', {
    type: DataTypes.ENUM(
      'UNPAID',
      'PARTIAL',
      'PARTIALLY_PAID',
      'PAID',
      'CANCELLED',
      'EXPIRED',
      'PENDING_VERIFICATION',
      'OVERDUE',
      'WAIVED',
      'REFUNDED',
    ),
    allowNull: false,
    defaultValue: 'UNPAID',
  });
  await addColumns(queryInterface, 'fee_challans', {
    student_user_id: fk('users', true, 'CASCADE'),
    semester_id: fk('semesters', true, 'SET NULL'),
    challan_reference: str(60, true),
    open_period_key: str(120, true),
    valid_until: { type: DataTypes.DATEONLY, allowNull: true },
  });
  await addIndexIfMissing(queryInterface, 'fee_challans', ['challan_reference'], {
    name: 'uq_fee_challans_reference',
    unique: true,
  });
  await addIndexIfMissing(queryInterface, 'fee_challans', ['open_period_key'], {
    name: 'uq_fee_challans_open_period',
    unique: true,
  });
  await addIndexIfMissing(queryInterface, 'fee_challans', ['student_user_id', 'semester_id'], {
    name: 'idx_fee_challans_student_semester',
  });

  await queryInterface.changeColumn('fee_payments', 'application_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addColumns(queryInterface, 'fee_payments', {
    student_user_id: fk('users', true, 'CASCADE'),
    payment_channel: str(30, true),
    bank_reference: str(120, true),
    paid_at: { type: DataTypes.DATE, allowNull: true },
    idempotency_key: str(150, true),
    ledger_entry_id: fk('student_ledger_entries', true, 'SET NULL'),
  });
  await addIndexIfMissing(queryInterface, 'fee_payments', ['idempotency_key'], {
    name: 'uq_fee_payments_idempotency',
    unique: true,
  });
  await addIndexIfMissing(queryInterface, 'fee_payments', ['payment_channel', 'bank_reference'], {
    name: 'uq_fee_payments_channel_bank_ref',
    unique: true,
  });

  await queryInterface.changeColumn('fee_adjustments', 'application_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addColumns(queryInterface, 'fee_adjustments', {
    student_user_id: fk('users', true, 'CASCADE'),
    semester_id: fk('semesters', true, 'SET NULL'),
    scheme_id: fk('scholarship_schemes', true, 'SET NULL'),
    idempotency_key: str(150, true),
    ledger_entry_id: fk('student_ledger_entries', true, 'SET NULL'),
  });
  await addIndexIfMissing(queryInterface, 'fee_adjustments', ['idempotency_key'], {
    name: 'uq_fee_adjustments_idempotency',
    unique: true,
  });
  await addIndexIfMissing(queryInterface, 'fee_adjustments', ['student_user_id', 'semester_id', 'scheme_id'], {
    name: 'uq_fee_adj_student_sem_scheme',
    unique: true,
  });

  await queryInterface.changeColumn('fee_fine_ledger', 'application_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addColumns(queryInterface, 'fee_fine_ledger', {
    student_user_id: fk('users', true, 'CASCADE'),
    accrual_date: { type: DataTypes.DATEONLY, allowNull: true },
    ledger_entry_id: fk('student_ledger_entries', true, 'SET NULL'),
  });
  await addIndexIfMissing(queryInterface, 'fee_fine_ledger', ['challan_id', 'accrual_date'], {
    name: 'uq_fee_fine_challan_day',
    unique: true,
  });

  await queryInterface.changeColumn('refund_requests', 'application_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addColumns(queryInterface, 'refund_requests', {
    student_user_id: fk('users', true, 'CASCADE'),
    semester_id: fk('semesters', true, 'SET NULL'),
    reason: { type: DataTypes.TEXT, allowNull: true },
    ledger_entry_id: fk('student_ledger_entries', true, 'SET NULL'),
    applied_at: { type: DataTypes.DATE, allowNull: true },
    applied_by: fk('users', true, 'SET NULL'),
  });

  // 5. Payment intents (Sandbox gateway)
  await createTable(
    queryInterface,
    'payment_intents',
    {
      id: idColumn,
      challan_id: fk('fee_challans'),
      student_user_id: fk('users', true, 'CASCADE'),
      amount: money(false),
      currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
      provider: enumOf(['SANDBOX'], false, 'SANDBOX'),
      status: enumOf(['CREATED', 'SUCCEEDED', 'FAILED', 'EXPIRED'], false, 'CREATED'),
      idempotency_key: { ...str(150, false), unique: true },
      gateway_reference: str(120, true),
      expires_at: { type: DataTypes.DATE, allowNull: false },
      completed_at: { type: DataTypes.DATE, allowNull: true },
      ...timestamps,
    },
    [{ fields: ['challan_id', 'status'], name: 'idx_payment_intents_challan' }],
  );

  // 6. Bank file imports & rows
  await createTable(queryInterface, 'bank_file_imports', {
    id: idColumn,
    file_hash: { ...str(64, false), unique: true },
    file_name: str(255, false),
    total_rows: uint(false, 0),
    posted_rows: uint(false, 0),
    duplicate_rows: uint(false, 0),
    error_rows: uint(false, 0),
    uploaded_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  });

  await createTable(
    queryInterface,
    'bank_file_rows',
    {
      id: idColumn,
      import_id: fk('bank_file_imports'),
      row_number: uint(false),
      challan_reference: str(60, false),
      amount: money(false),
      paid_date: { type: DataTypes.DATEONLY, allowNull: false },
      bank_reference: str(120, false),
      status: enumOf(['POSTED', 'DUPLICATE', 'UNKNOWN_REFERENCE', 'AMOUNT_MISMATCH', 'ERROR'], false),
      message: str(500, true),
      fee_payment_id: fk('fee_payments', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['import_id', 'row_number'], name: 'idx_bank_file_rows_import' }],
  );

  // 7. Reversal requests (maker-checker)
  await createTable(
    queryInterface,
    'ledger_reversal_requests',
    {
      id: idColumn,
      target_entry_id: fk('student_ledger_entries'),
      reason: { type: DataTypes.TEXT, allowNull: false },
      status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED', 'APPLIED'], false, 'REQUESTED'),
      requested_by: fk('users'),
      approved_by: fk('users', true, 'SET NULL'),
      approved_at: { type: DataTypes.DATE, allowNull: true },
      decision_notes: { type: DataTypes.TEXT, allowNull: true },
      reversal_entry_id: fk('student_ledger_entries', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['target_entry_id'], name: 'idx_lrr_target' }],
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'ledger_reversal_requests',
    'bank_file_rows',
    'bank_file_imports',
    'payment_intents',
    'finance_settings',
    'student_ledger_entries',
    'student_finance_accounts',
  ]);
  await dropColumns(queryInterface, 'refund_requests', ['student_user_id', 'semester_id', 'reason', 'ledger_entry_id', 'applied_at', 'applied_by']);
  await dropColumns(queryInterface, 'fee_fine_ledger', ['student_user_id', 'accrual_date', 'ledger_entry_id']);
  await dropColumns(queryInterface, 'fee_adjustments', ['student_user_id', 'semester_id', 'scheme_id', 'idempotency_key', 'ledger_entry_id']);
  await dropColumns(queryInterface, 'fee_payments', ['student_user_id', 'payment_channel', 'bank_reference', 'paid_at', 'idempotency_key', 'ledger_entry_id']);
  await dropColumns(queryInterface, 'fee_challans', ['student_user_id', 'semester_id', 'challan_reference', 'open_period_key', 'valid_until']);
  await dropColumns(queryInterface, 'admission_fee_assessments', ['student_user_id', 'semester_id', 'sponsor_share_total', 'scholarship_total']);
  await dropColumns(queryInterface, 'fee_structure_items', ['semester_number', 'international_amount', 'version']);
  await dropColumns(queryInterface, 'fee_structures', ['semester_number', 'version']);
  await dropColumns(queryInterface, 'fee_heads', ['version']);
}
