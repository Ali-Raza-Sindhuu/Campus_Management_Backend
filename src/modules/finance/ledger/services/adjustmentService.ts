import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { claimJob, withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../../lib/errors.js';
import {
  FeeAdjustment,
  FeeChallan,
  FeeFineLedger,
  FeeFinePolicy,
  RefundPolicy,
  RefundRequest,
  type Row,
} from '../../../admissions/index.js';
import { LedgerReversalRequest } from '../models/index.js';
import { StudentStatusHistory } from '../../../../models/studentSIS.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { ensureAndLockFinanceAccount, loadFinanceSettings, postCharge, postCredit, reverseEntry } from './ledgerService.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/* ------------------------------------------------------------------ Daily Late Fines */

export async function runDailyChallanLateFines(periodKey?: string): Promise<{ claimed: boolean; fined: number; totalAmount: number }> {
  const [dayRow] = await sequelize.query<{ day: string }>('SELECT CURDATE() AS day', { type: QueryTypes.SELECT });
  const day = dayRow?.day ?? new Date().toISOString().slice(0, 10);
  const claimed = await claimJob('finance-daily-late-fines', periodKey ?? day);
  if (!claimed) return { claimed: false, fined: 0, totalAmount: 0 };

  const settings = await loadFinanceSettings();
  const policy = await FeeFinePolicy.findOne({ where: { isActive: true }, order: [['id', 'ASC']] });
  const graceDays = Number(policy?.graceDays ?? settings.graceDays ?? 0);
  const fineCap = Number(policy?.maximumFine ?? settings.fineCapPerChallan ?? 5000);
  const dailyRate = Number(policy?.rate ?? settings.dailyFineAmount ?? 100);
  const policyId = policy ? Number(policy.id) : null;

  if (dailyRate <= 0 || !policyId) {
    return { claimed: true, fined: 0, totalAmount: 0 };
  }

  const overdueChallans = await FeeChallan.findAll({
    where: {
      studentUserId: { [Op.ne]: null },
      status: { [Op.in]: ['UNPAID', 'PARTIAL', 'OVERDUE'] },
    },
  });

  let fined = 0;
  let totalAmount = 0;

  for (const ch of overdueChallans) {
    const dueMs = new Date(String(ch.dueDate)).getTime();
    const graceEnd = dueMs + graceDays * 86400000;
    if (new Date(day).getTime() <= graceEnd) continue;

    await withTransaction(async (tx) => {
      const challan = await FeeChallan.findByPk(ch.id, { transaction: tx, lock: tx.LOCK.UPDATE });
      if (!challan || !challan.studentUserId) return;
      if (!['UNPAID', 'PARTIAL', 'OVERDUE'].includes(String(challan.status))) return;
      await ensureAndLockFinanceAccount(Number(challan.studentUserId), tx, String(challan.currency));

      const already = await FeeFineLedger.findOne({
        where: { challanId: challan.id, accrualDate: day },
        transaction: tx,
      });
      if (already) return;

      const currentFine = Number(challan.lateFeeAccrued ?? 0);
      const room = round2(Math.max(0, fineCap - currentFine));
      const fineAmt = round2(Math.min(dailyRate, room));
      if (fineAmt <= 0) return;

      const ledgerEntry = await postCharge({
        studentUserId: Number(challan.studentUserId),
        semesterId: challan.semesterId ? Number(challan.semesterId) : null,
        challanId: challan.id,
        entryType: 'FINE',
        amount: fineAmt,
        currency: String(challan.currency),
        referenceType: 'CHALLAN_LATE_FINE',
        referenceId: `${challan.id}:${day}`,
        description: `Daily late fine on challan ${challan.challanReference ?? challan.challanNumber} (${day})`,
        idempotencyKey: `challan-fine:${challan.id}:${day}`,
        transaction: tx,
      });

      await FeeFineLedger.create(
        {
          challanId: challan.id,
          applicationId: challan.applicationId ?? null,
          studentUserId: challan.studentUserId,
          policyId,
          periodStart: day,
          periodEnd: day,
          accrualDate: day,
          overdueUnits: 1,
          baseAmount: Number(challan.amountDue),
          rate: dailyRate,
          fineAmount: fineAmt,
          source: 'SCHEDULED',
          ledgerEntryId: ledgerEntry.id,
        },
        { transaction: tx },
      );

      await challan.update({ lateFeeAccrued: round2(currentFine + fineAmt) }, { transaction: tx });
      fined += 1;
      totalAmount = round2(totalAmount + fineAmt);
    });
  }

  return { claimed: true, fined, totalAmount };
}

/* ------------------------------------------------------------------ Waivers (Maker-Checker) */

export async function requestWaiver(input: {
  studentUserId: number;
  semesterId?: number | null;
  feeHeadId?: number | null;
  amount: number;
  reason: string;
  requestedBy: number;
}): Promise<Row> {
  if (!(input.amount > 0)) throw new ConflictError('Waiver amount must be positive');
  return withTransaction(async (tx) => {
    const row = await FeeAdjustment.create(
      {
        applicationId: null,
        studentUserId: input.studentUserId,
        semesterId: input.semesterId ?? null,
        feeHeadId: input.feeHeadId ?? null,
        adjustmentType: 'WAIVER',
        calc: 'FIXED',
        value: round2(input.amount),
        computedAmount: round2(input.amount),
        reason: input.reason,
        status: 'REQUESTED',
        requestedBy: input.requestedBy,
      },
      { transaction: tx },
    );
    await audit(input.requestedBy, 'FINANCE_WAIVER_REQUESTED', 'FeeAdjustment', row.id, { studentUserId: input.studentUserId, amount: input.amount }, tx);
    return row;
  });
}

export async function decideAndApplyWaiver(input: {
  waiverId: number;
  decision: 'APPROVE' | 'REJECT';
  approverId: number;
  notes?: string | null;
}): Promise<Row> {
  return withTransaction(async (tx) => {
    const row = await FeeAdjustment.findByPk(input.waiverId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!row) throw new NotFoundError('Waiver request not found');
    if (Number(row.requestedBy) === input.approverId) {
      throw new ForbiddenError('Maker-checker violation: requester cannot approve or reject their own waiver');
    }
    if (row.status === 'APPLIED' && input.decision === 'APPROVE') {
      return row;
    }
    if (row.status !== 'REQUESTED') {
      throw new ConflictError(`Waiver is already in status ${row.status}`);
    }

    if (input.decision === 'REJECT') {
      await row.update(
        { status: 'REJECTED', approvedBy: input.approverId, approvedAt: new Date(), decisionNotes: input.notes ?? null },
        { transaction: tx },
      );
      await audit(input.approverId, 'FINANCE_WAIVER_REJECTED', 'FeeAdjustment', row.id, { notes: input.notes }, tx);
      return row;
    }

    if (!row.studentUserId) throw new ConflictError('Student user ID is required to apply waiver');
    const amount = Number(row.computedAmount ?? row.value);
    const entry = await postCredit({
      studentUserId: Number(row.studentUserId),
      semesterId: row.semesterId ? Number(row.semesterId) : null,
      feeHeadId: row.feeHeadId ? Number(row.feeHeadId) : null,
      entryType: 'WAIVER',
      amount,
      referenceType: 'FEE_WAIVER',
      referenceId: row.id,
      description: `Approved waiver #${row.id}: ${row.reason}`,
      idempotencyKey: `waiver-apply:${row.id}`,
      postedBy: input.approverId,
      transaction: tx,
    });

    await row.update(
      {
        status: 'APPLIED',
        approvedBy: input.approverId,
        approvedAt: new Date(),
        appliedAt: new Date(),
        decisionNotes: input.notes ?? null,
        ledgerEntryId: entry.id,
      },
      { transaction: tx },
    );
    await audit(input.approverId, 'FINANCE_WAIVER_APPLIED', 'FeeAdjustment', row.id, { ledgerEntryId: entry.id, amount }, tx);
    return row;
  });
}

/* ------------------------------------------------------------------ Refunds (Maker-Checker + SIS status) */

export async function requestRefund(input: {
  studentUserId: number;
  semesterId?: number | null;
  policyId?: number | null;
  grossPaid: number;
  refundableAmount: number;
  payoutMethod: 'BANK_TRANSFER' | 'CHEQUE' | 'CASH' | 'CREDIT_TO_DEFERRAL';
  payoutAccountTitle?: string | null;
  payoutAccountNumber?: string | null;
  reason: string;
  requestedBy: number;
}): Promise<Row> {
  if (!(input.refundableAmount > 0)) throw new ConflictError('Refundable amount must be positive');
  return withTransaction(async (tx) => {
    let policyId = input.policyId ?? null;
    if (!policyId) {
      const pol = await RefundPolicy.findOne({ where: { status: 'PUBLISHED' }, order: [['id', 'ASC']], transaction: tx });
      if (!pol) throw new ConflictError('No published refund policy configured');
      policyId = pol.id;
    }

    const withdrawalHistory = await StudentStatusHistory.findOne({
      where: { studentUserId: input.studentUserId, newStatus: 'WITHDRAWN' },
      order: [['changedAt', 'DESC']],
      transaction: tx,
    });

    const refundNumber = `REF-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const row = await RefundRequest.create(
      {
        refundNumber,
        applicationId: null,
        studentUserId: input.studentUserId,
        semesterId: input.semesterId ?? null,
        policyId,
        currency: 'PKR',
        grossPaid: round2(input.grossPaid),
        refundableAmount: round2(input.refundableAmount),
        retainedAmount: round2(Math.max(0, input.grossPaid - input.refundableAmount)),
        status: 'PENDING_APPROVAL',
        payoutMethod: input.payoutMethod,
        payoutAccountTitle: input.payoutAccountTitle ?? null,
        payoutAccountNumber: input.payoutAccountNumber ?? null,
        reason: input.reason,
        calculation: { withdrawnAt: withdrawalHistory?.changedAt ?? null },
        requestedBy: input.requestedBy,
      },
      { transaction: tx },
    );
    await audit(input.requestedBy, 'FINANCE_REFUND_REQUESTED', 'RefundRequest', row.id, { studentUserId: input.studentUserId, refundableAmount: input.refundableAmount }, tx);
    return row;
  });
}

export async function decideAndApplyRefund(input: {
  refundId: number;
  decision: 'APPROVE' | 'REJECT';
  approverId: number;
  payoutReference?: string | null;
  rejectionReason?: string | null;
}): Promise<Row> {
  return withTransaction(async (tx) => {
    const row = await RefundRequest.findByPk(input.refundId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!row) throw new NotFoundError('Refund request not found');
    if (Number(row.requestedBy) === input.approverId) {
      throw new ForbiddenError('Maker-checker violation: requester cannot approve or reject their own refund');
    }
    if (row.status === 'PAID' && input.decision === 'APPROVE') return row;
    if (row.status !== 'PENDING_APPROVAL') throw new ConflictError(`Refund is already in status ${row.status}`);

    if (input.decision === 'REJECT') {
      await row.update(
        { status: 'REJECTED', approvedBy: input.approverId, approvedAt: new Date(), rejectionReason: input.rejectionReason ?? null },
        { transaction: tx },
      );
      await audit(input.approverId, 'FINANCE_REFUND_REJECTED', 'RefundRequest', row.id, { reason: input.rejectionReason }, tx);
      return row;
    }

    if (!row.studentUserId) throw new ConflictError('Student user ID is required to apply refund');
    const amount = Number(row.refundableAmount);
    const entry = await postCharge({
      studentUserId: Number(row.studentUserId),
      semesterId: row.semesterId ? Number(row.semesterId) : null,
      entryType: 'REFUND',
      amount,
      currency: String(row.currency),
      referenceType: 'REFUND_PAYOUT',
      referenceId: row.id,
      description: `Refund payout #${row.refundNumber}`,
      idempotencyKey: `refund-apply:${row.id}`,
      postedBy: input.approverId,
      transaction: tx,
    });

    await row.update(
      {
        status: 'PAID',
        approvedBy: input.approverId,
        approvedAt: new Date(),
        paidBy: input.approverId,
        paidAt: new Date(),
        appliedBy: input.approverId,
        appliedAt: new Date(),
        payoutReference: input.payoutReference ?? null,
        ledgerEntryId: entry.id,
      },
      { transaction: tx },
    );
    await audit(input.approverId, 'FINANCE_REFUND_APPLIED', 'RefundRequest', row.id, { ledgerEntryId: entry.id, amount }, tx);
    return row;
  });
}

/* ------------------------------------------------------------------ Reversals (Maker-Checker) */

export async function requestReversal(input: {
  targetEntryId: number;
  reason: string;
  requestedBy: number;
}): Promise<LedgerReversalRequest> {
  if (!input.reason.trim()) throw new ConflictError('A reversal reason is required');
  return LedgerReversalRequest.create({
    targetEntryId: input.targetEntryId,
    reason: input.reason,
    status: 'REQUESTED',
    requestedBy: input.requestedBy,
  });
}

export async function decideAndApplyReversal(input: {
  reversalRequestId: number;
  decision: 'APPROVE' | 'REJECT';
  approverId: number;
  notes?: string | null;
}): Promise<LedgerReversalRequest> {
  return withTransaction(async (tx) => {
    const req = await LedgerReversalRequest.findByPk(input.reversalRequestId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!req) throw new NotFoundError('Reversal request not found');
    if (req.requestedBy === input.approverId) {
      throw new ForbiddenError('Maker-checker violation: requester cannot approve or reject their own reversal');
    }
    if (req.status === 'APPLIED' && input.decision === 'APPROVE') return req;
    if (req.status !== 'REQUESTED') throw new ConflictError(`Reversal request is already ${req.status}`);

    if (input.decision === 'REJECT') {
      await req.update({ status: 'REJECTED', approvedBy: input.approverId, approvedAt: new Date(), decisionNotes: input.notes ?? null }, { transaction: tx });
      await audit(input.approverId, 'FINANCE_REVERSAL_REJECTED', 'LedgerReversalRequest', req.id, { notes: input.notes }, tx);
      return req;
    }

    const reversalEntry = await reverseEntry(req.targetEntryId, req.reason, input.approverId, tx);
    await req.update(
      {
        status: 'APPLIED',
        approvedBy: input.approverId,
        approvedAt: new Date(),
        decisionNotes: input.notes ?? null,
        reversalEntryId: reversalEntry.id,
      },
      { transaction: tx },
    );
    await audit(input.approverId, 'FINANCE_REVERSAL_APPLIED', 'LedgerReversalRequest', req.id, { reversalEntryId: reversalEntry.id }, tx);
    return req;
  });
}
