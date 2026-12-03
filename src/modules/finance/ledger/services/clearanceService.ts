import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { updateWithVersion, withTransaction } from '../../../../lib/concurrency.js';
import { FinanceSettings } from '../models/index.js';
import { getStudentBalance, loadFinanceSettings } from './ledgerService.js';

export interface FeeClearanceResult {
  cleared: boolean;
  dueAmount: number;
  overdueChallans: number;
  graceDaysApplied: number;
}

async function evaluateFeeClearance(
  studentUserId: number,
  semesterId?: number | null,
  transaction?: Transaction,
  graceDays = 0,
): Promise<FeeClearanceResult> {
  const dueAmount = Math.max(0, await getStudentBalance(studentUserId, semesterId, transaction));

  const [overdueRow] = await sequelize.query<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM fee_challans
     WHERE student_user_id = :studentUserId
       AND status IN ('UNPAID', 'PARTIAL', 'OVERDUE')
       AND DATE_ADD(due_date, INTERVAL :graceDays DAY) < CURDATE()
       ${semesterId != null ? 'AND semester_id = :semesterId' : ''}`,
    {
      replacements: {
        studentUserId,
        graceDays,
        ...(semesterId != null ? { semesterId } : {}),
      },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  const overdueChallans = Number(overdueRow?.cnt ?? 0);

  return {
    cleared: dueAmount <= 0 && overdueChallans === 0,
    dueAmount,
    overdueChallans,
    graceDaysApplied: graceDays,
  };
}

export async function getFeeClearance(
  studentUserId: number,
  semesterId?: number | null,
  transaction?: Transaction,
): Promise<FeeClearanceResult> {
  const settings = await loadFinanceSettings(transaction);
  return evaluateFeeClearance(studentUserId, semesterId, transaction, Number(settings.graceDays ?? 0));
}

export async function getFeeClearanceReadOnly(
  studentUserId: number,
  semesterId?: number | null,
  transaction?: Transaction,
): Promise<FeeClearanceResult> {
  const settings = await FinanceSettings.findOne({ order: [['id', 'ASC']], transaction });
  return evaluateFeeClearance(studentUserId, semesterId, transaction, Number(settings?.graceDays ?? 0));
}

export async function updateFinanceSettings(input: {
  version: number;
  graceDays?: number;
  minPaymentPercentForRegistration?: number;
  fineCapPerChallan?: number;
  dailyFineAmount?: number;
  challanPrefix?: string;
  challanValidityDays?: number;
  bankAccounts?: unknown;
  updatedBy: number | null;
}): Promise<FinanceSettings> {
  return withTransaction(async (tx) => {
    const settings = await loadFinanceSettings(tx);
    const { version, ...changes } = input;
    return updateWithVersion(settings, version, changes, tx);
  });
}

/* ------------------------------------------------------------------ Reports */

export async function getReceivablesReport(limit = 50, offset = 0) {
  return sequelize.query(
    `SELECT u.id AS studentUserId, u.name, u.email, su.student_number AS studentNumber,
            COALESCE(SUM(sle.amount), 0) AS balance
     FROM users u
     JOIN students_user su ON su.user_id = u.id
     LEFT JOIN student_ledger_entries sle ON sle.student_user_id = u.id
     GROUP BY u.id, u.name, u.email, su.student_number
     HAVING balance > 0
     ORDER BY balance DESC
     LIMIT :limit OFFSET :offset`,
    { replacements: { limit, offset }, type: QueryTypes.SELECT },
  );
}

export async function getDefaultersReport(limit = 50, offset = 0) {
  const settings = await loadFinanceSettings();
  return sequelize.query(
    `SELECT fc.id AS challanId, fc.challan_reference AS challanReference, fc.student_user_id AS studentUserId,
            u.name, su.student_number AS studentNumber, fc.amount_due AS amountDue, fc.amount_paid AS amountPaid,
            fc.late_fee_accrued AS lateFeeAccrued, fc.due_date AS dueDate, fc.status
     FROM fee_challans fc
     JOIN users u ON u.id = fc.student_user_id
     LEFT JOIN students_user su ON su.user_id = fc.student_user_id
     WHERE fc.student_user_id IS NOT NULL
       AND fc.status IN ('UNPAID', 'PARTIAL', 'OVERDUE')
       AND DATE_ADD(fc.due_date, INTERVAL :graceDays DAY) < CURDATE()
     ORDER BY fc.due_date ASC
     LIMIT :limit OFFSET :offset`,
    { replacements: { graceDays: settings.graceDays, limit, offset }, type: QueryTypes.SELECT },
  );
}

export async function getCollectionsReport(fromDate?: string, toDate?: string) {
  return sequelize.query(
    `SELECT DATE(COALESCE(fp.paid_at, fp.created_at)) AS paidDate,
            COALESCE(fp.payment_channel, fp.channel) AS channel,
            COUNT(*) AS paymentCount,
            COALESCE(SUM(fp.amount), 0) AS totalAmount
     FROM fee_payments fp
     WHERE fp.status = 'VERIFIED'
       ${fromDate ? 'AND DATE(COALESCE(fp.paid_at, fp.created_at)) >= :fromDate' : ''}
       ${toDate ? 'AND DATE(COALESCE(fp.paid_at, fp.created_at)) <= :toDate' : ''}
     GROUP BY paidDate, channel
     ORDER BY paidDate DESC, channel`,
    {
      replacements: { ...(fromDate ? { fromDate } : {}), ...(toDate ? { toDate } : {}) },
      type: QueryTypes.SELECT,
    },
  );
}

export async function getAgingReport() {
  return sequelize.query(
    `SELECT
       SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) <= 0 THEN (amount_due + late_fee_accrued - amount_paid) ELSE 0 END) AS currentDue,
       SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) BETWEEN 1 AND 30 THEN (amount_due + late_fee_accrued - amount_paid) ELSE 0 END) AS days1To30,
       SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) BETWEEN 31 AND 60 THEN (amount_due + late_fee_accrued - amount_paid) ELSE 0 END) AS days31To60,
       SUM(CASE WHEN DATEDIFF(CURDATE(), due_date) > 60 THEN (amount_due + late_fee_accrued - amount_paid) ELSE 0 END) AS over60Days
     FROM fee_challans
     WHERE student_user_id IS NOT NULL AND status IN ('UNPAID', 'PARTIAL', 'OVERDUE')`,
    { type: QueryTypes.SELECT },
  );
}
