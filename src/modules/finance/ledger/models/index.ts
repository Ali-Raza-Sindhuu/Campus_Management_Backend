import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

const uint = (field: string, allowNull = true) => ({
  type: DataTypes.INTEGER.UNSIGNED,
  allowNull,
  field,
});

const money = (field: string, allowNull = false, defaultValue?: number) => ({
  type: DataTypes.DECIMAL(14, 2),
  allowNull,
  field,
  ...(defaultValue !== undefined ? { defaultValue } : {}),
  get(this: Model) {
    const v = this.getDataValue(field) as unknown;
    return v == null ? null : Number(v);
  },
});

export class StudentFinanceAccount extends Model {
  declare id: number;
  declare studentUserId: number;
  declare currency: string;
  declare version: number;
}
StudentFinanceAccount.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    studentUserId: { ...uint('student_user_id', false), unique: true },
    currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
  },
  { sequelize, tableName: 'student_finance_accounts', underscored: true, timestamps: true },
);

export type LedgerEntryType =
  | 'CHARGE'
  | 'PAYMENT'
  | 'WAIVER'
  | 'SCHOLARSHIP'
  | 'FINE'
  | 'REFUND'
  | 'ADJUSTMENT'
  | 'REVERSAL';

export class StudentLedgerEntry extends Model {
  declare id: number;
  declare studentUserId: number;
  declare semesterId: number | null;
  declare entryType: LedgerEntryType;
  declare amount: number;
  declare currency: string;
  declare feeHeadId: number | null;
  declare challanId: number | null;
  declare referenceType: string;
  declare referenceId: string;
  declare description: string;
  declare idempotencyKey: string;
  declare reversedEntryId: number | null;
  declare postedBy: number | null;
  declare postedAt: Date;
}
StudentLedgerEntry.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    studentUserId: uint('student_user_id', false),
    semesterId: uint('semester_id', true),
    entryType: {
      type: DataTypes.ENUM('CHARGE', 'PAYMENT', 'WAIVER', 'SCHOLARSHIP', 'FINE', 'REFUND', 'ADJUSTMENT', 'REVERSAL'),
      allowNull: false,
      field: 'entry_type',
    },
    amount: money('amount', false),
    currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
    feeHeadId: uint('fee_head_id', true),
    challanId: uint('challan_id', true),
    referenceType: { type: DataTypes.STRING(60), allowNull: false, field: 'reference_type' },
    referenceId: { type: DataTypes.STRING(100), allowNull: false, field: 'reference_id' },
    description: { type: DataTypes.STRING(500), allowNull: false },
    idempotencyKey: { type: DataTypes.STRING(150), allowNull: false, unique: true, field: 'idempotency_key' },
    reversedEntryId: { ...uint('reversed_entry_id', true), unique: true },
    postedBy: uint('posted_by', true),
    postedAt: { type: DataTypes.DATE, allowNull: false, field: 'posted_at' },
  },
  { sequelize, tableName: 'student_ledger_entries', underscored: true, timestamps: false },
);

export class FinanceSettings extends Model {
  declare id: number;
  declare graceDays: number;
  declare minPaymentPercentForRegistration: number;
  declare fineCapPerChallan: number;
  declare dailyFineAmount: number;
  declare challanPrefix: string;
  declare challanValidityDays: number;
  declare bankAccounts: unknown;
  declare version: number;
  declare updatedBy: number | null;
}
FinanceSettings.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    graceDays: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'grace_days' },
    minPaymentPercentForRegistration: {
      type: DataTypes.DECIMAL(5, 2),
      allowNull: false,
      defaultValue: 50,
      field: 'min_payment_percent_for_registration',
    },
    fineCapPerChallan: money('fine_cap_per_challan', false, 5000),
    dailyFineAmount: money('daily_fine_amount', false, 100),
    challanPrefix: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'CH', field: 'challan_prefix' },
    challanValidityDays: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 15, field: 'challan_validity_days' },
    bankAccounts: { type: DataTypes.JSON, allowNull: true, field: 'bank_accounts' },
    version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    updatedBy: uint('updated_by', true),
  },
  { sequelize, tableName: 'finance_settings', underscored: true, timestamps: true },
);

export class PaymentIntent extends Model {
  declare id: number;
  declare challanId: number;
  declare studentUserId: number | null;
  declare amount: number;
  declare currency: string;
  declare provider: 'SANDBOX';
  declare status: 'CREATED' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
  declare idempotencyKey: string;
  declare gatewayReference: string | null;
  declare expiresAt: Date;
  declare completedAt: Date | null;
}
PaymentIntent.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    challanId: uint('challan_id', false),
    studentUserId: uint('student_user_id', true),
    amount: money('amount', false),
    currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
    provider: { type: DataTypes.ENUM('SANDBOX'), allowNull: false, defaultValue: 'SANDBOX' },
    status: { type: DataTypes.ENUM('CREATED', 'SUCCEEDED', 'FAILED', 'EXPIRED'), allowNull: false, defaultValue: 'CREATED' },
    idempotencyKey: { type: DataTypes.STRING(150), allowNull: false, unique: true, field: 'idempotency_key' },
    gatewayReference: { type: DataTypes.STRING(120), allowNull: true, field: 'gateway_reference' },
    expiresAt: { type: DataTypes.DATE, allowNull: false, field: 'expires_at' },
    completedAt: { type: DataTypes.DATE, allowNull: true, field: 'completed_at' },
  },
  { sequelize, tableName: 'payment_intents', underscored: true, timestamps: true },
);

export class BankFileImport extends Model {
  declare id: number;
  declare fileHash: string;
  declare fileName: string;
  declare totalRows: number;
  declare postedRows: number;
  declare duplicateRows: number;
  declare errorRows: number;
  declare uploadedBy: number | null;
}
BankFileImport.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    fileHash: { type: DataTypes.STRING(64), allowNull: false, unique: true, field: 'file_hash' },
    fileName: { type: DataTypes.STRING(255), allowNull: false, field: 'file_name' },
    totalRows: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'total_rows' },
    postedRows: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'posted_rows' },
    duplicateRows: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'duplicate_rows' },
    errorRows: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0, field: 'error_rows' },
    uploadedBy: uint('uploaded_by', true),
  },
  { sequelize, tableName: 'bank_file_imports', underscored: true, timestamps: true },
);

export class BankFileRow extends Model {
  declare id: number;
  declare importId: number;
  declare rowNumber: number;
  declare challanReference: string;
  declare amount: number;
  declare paidDate: string;
  declare bankReference: string;
  declare status: 'POSTED' | 'DUPLICATE' | 'UNKNOWN_REFERENCE' | 'AMOUNT_MISMATCH' | 'ERROR';
  declare message: string | null;
  declare feePaymentId: number | null;
}
BankFileRow.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    importId: uint('import_id', false),
    rowNumber: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'row_number' },
    challanReference: { type: DataTypes.STRING(60), allowNull: false, field: 'challan_reference' },
    amount: money('amount', false),
    paidDate: { type: DataTypes.DATEONLY, allowNull: false, field: 'paid_date' },
    bankReference: { type: DataTypes.STRING(120), allowNull: false, field: 'bank_reference' },
    status: {
      type: DataTypes.ENUM('POSTED', 'DUPLICATE', 'UNKNOWN_REFERENCE', 'AMOUNT_MISMATCH', 'ERROR'),
      allowNull: false,
    },
    message: { type: DataTypes.STRING(500), allowNull: true },
    feePaymentId: uint('fee_payment_id', true),
  },
  { sequelize, tableName: 'bank_file_rows', underscored: true, timestamps: true },
);

export class LedgerReversalRequest extends Model {
  declare id: number;
  declare targetEntryId: number;
  declare reason: string;
  declare status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'APPLIED';
  declare requestedBy: number;
  declare approvedBy: number | null;
  declare approvedAt: Date | null;
  declare decisionNotes: string | null;
  declare reversalEntryId: number | null;
}
LedgerReversalRequest.init(
  {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    targetEntryId: uint('target_entry_id', false),
    reason: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.ENUM('REQUESTED', 'APPROVED', 'REJECTED', 'APPLIED'), allowNull: false, defaultValue: 'REQUESTED' },
    requestedBy: uint('requested_by', false),
    approvedBy: uint('approved_by', true),
    approvedAt: { type: DataTypes.DATE, allowNull: true, field: 'approved_at' },
    decisionNotes: { type: DataTypes.TEXT, allowNull: true, field: 'decision_notes' },
    reversalEntryId: uint('reversal_entry_id', true),
  },
  { sequelize, tableName: 'ledger_reversal_requests', underscored: true, timestamps: true },
);
