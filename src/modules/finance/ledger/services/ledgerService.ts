import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  FinanceSettings,
  StudentFinanceAccount,
  StudentLedgerEntry,
  type LedgerEntryType,
} from '../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';

export interface PostLedgerInput {
  studentUserId: number;
  semesterId?: number | null;
  feeHeadId?: number | null;
  challanId?: number | null;
  entryType?: LedgerEntryType;
  amount: number;
  currency?: string;
  referenceType: string;
  referenceId: string | number;
  description: string;
  idempotencyKey: string;
  postedBy?: number | null;
  transaction?: Transaction;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export async function loadFinanceSettings(transaction?: Transaction): Promise<FinanceSettings> {
  let row = await FinanceSettings.findOne({ order: [['id', 'ASC']], transaction });
  if (!row) {
    try {
      row = await FinanceSettings.create(
        {
          graceDays: 0,
          minPaymentPercentForRegistration: 50,
          fineCapPerChallan: 5000,
          dailyFineAmount: 100,
          challanPrefix: 'CH',
          challanValidityDays: 15,
          bankAccounts: [],
          version: 0,
        },
        { transaction },
      );
    } catch {
      row = await FinanceSettings.findOne({ order: [['id', 'ASC']], transaction });
    }
  }
  if (!row) throw new Error('Unable to initialize finance_settings');
  return row;
}

export async function ensureAndLockFinanceAccount(
  studentUserId: number,
  transaction: Transaction,
  currency = 'PKR',
): Promise<StudentFinanceAccount> {
  await sequelize.query(
    'INSERT IGNORE INTO student_finance_accounts (student_user_id, currency, version, created_at, updated_at) VALUES (:studentUserId, :currency, 0, NOW(), NOW())',
    { replacements: { studentUserId, currency }, type: QueryTypes.INSERT, transaction },
  );
  const account = await StudentFinanceAccount.findOne({
    where: { studentUserId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!account) throw new NotFoundError(`Finance account not found for student ${studentUserId}`);
  return account;
}

async function postEntryInternal(
  input: PostLedgerInput,
  signedAmount: number,
  entryType: LedgerEntryType,
  reversedEntryId: number | null,
  transaction: Transaction,
): Promise<StudentLedgerEntry> {
  await ensureAndLockFinanceAccount(input.studentUserId, transaction, input.currency ?? 'PKR');

  const existing = await StudentLedgerEntry.findOne({
    where: { idempotencyKey: input.idempotencyKey },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (existing) return existing;

  try {
    return await StudentLedgerEntry.create(
      {
        studentUserId: input.studentUserId,
        semesterId: input.semesterId ?? null,
        entryType,
        amount: round2(signedAmount),
        currency: input.currency ?? 'PKR',
        feeHeadId: input.feeHeadId ?? null,
        challanId: input.challanId ?? null,
        referenceType: input.referenceType,
        referenceId: String(input.referenceId),
        description: input.description,
        idempotencyKey: input.idempotencyKey,
        reversedEntryId,
        postedBy: input.postedBy ?? null,
        postedAt: new Date(),
      },
      { transaction },
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'SequelizeUniqueConstraintError') {
      const winner = await StudentLedgerEntry.findOne({
        where: { idempotencyKey: input.idempotencyKey },
        transaction,
      });
      if (winner) return winner;
    }
    throw err;
  }
}

export async function postCharge(input: PostLedgerInput): Promise<StudentLedgerEntry> {
  if (!(input.amount > 0)) throw new ConflictError('Charge amount must be greater than zero');
  const type: LedgerEntryType = input.entryType === 'FINE' || input.entryType === 'REFUND' ? input.entryType : 'CHARGE';
  const run = (tx: Transaction) => postEntryInternal(input, Math.abs(input.amount), type, null, tx);
  return input.transaction ? run(input.transaction) : withTransaction(run);
}

export async function postCredit(input: PostLedgerInput): Promise<StudentLedgerEntry> {
  if (!(input.amount > 0)) throw new ConflictError('Credit amount must be greater than zero');
  const type: LedgerEntryType =
    input.entryType && ['PAYMENT', 'WAIVER', 'SCHOLARSHIP', 'ADJUSTMENT'].includes(input.entryType)
      ? input.entryType
      : 'ADJUSTMENT';
  const run = (tx: Transaction) => postEntryInternal(input, -Math.abs(input.amount), type, null, tx);
  return input.transaction ? run(input.transaction) : withTransaction(run);
}

export async function postModuleCharge(input: PostLedgerInput): Promise<StudentLedgerEntry> {
  return postCharge(input);
}

export async function reverseEntry(
  entryId: number,
  reason: string,
  actorId: number | null = null,
  transaction?: Transaction,
): Promise<StudentLedgerEntry> {
  if (!reason.trim()) throw new ConflictError('A reversal reason is required');
  const run = async (tx: Transaction): Promise<StudentLedgerEntry> => {
    const target = await StudentLedgerEntry.findByPk(entryId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!target) throw new NotFoundError('Ledger entry not found');
    await ensureAndLockFinanceAccount(target.studentUserId, tx, target.currency);

    const alreadyReversed = await StudentLedgerEntry.findOne({
      where: { reversedEntryId: target.id },
      transaction: tx,
    });
    if (alreadyReversed) return alreadyReversed;

    const reversal = await postEntryInternal(
      {
        studentUserId: target.studentUserId,
        semesterId: target.semesterId,
        feeHeadId: target.feeHeadId,
        challanId: target.challanId,
        amount: Math.abs(Number(target.amount)),
        currency: target.currency,
        referenceType: 'LEDGER_REVERSAL',
        referenceId: String(target.id),
        description: `Reversal of entry #${target.id}: ${reason}`,
        idempotencyKey: `reversal:${target.id}`,
        postedBy: actorId,
      },
      -Number(target.amount),
      'REVERSAL',
      target.id,
      tx,
    );

    await audit(actorId, 'FINANCE_LEDGER_REVERSED', 'StudentLedgerEntry', target.id, { reversalId: reversal.id, reason }, tx);
    return reversal;
  };

  return transaction ? run(transaction) : withTransaction(run);
}

export async function getStudentBalance(
  studentUserId: number,
  semesterId?: number | null,
  transaction?: Transaction,
): Promise<number> {
  const [row] = await sequelize.query<{ balance: string | number }>(
    `SELECT COALESCE(SUM(amount), 0) AS balance
     FROM student_ledger_entries
     WHERE student_user_id = :studentUserId
       ${semesterId != null ? 'AND semester_id = :semesterId' : ''}`,
    {
      replacements: { studentUserId, ...(semesterId != null ? { semesterId } : {}) },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  return round2(Number(row?.balance ?? 0));
}
