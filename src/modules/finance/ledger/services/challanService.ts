import { Op, type Transaction } from 'sequelize';
import { nextValue, withTransaction } from '../../../../lib/concurrency.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { AcademicCalendarEvent, StudentsUser } from '../../../../models/index.js';
import { FeeChallan, type Row } from '../../../admissions/index.js';
import { StudentLedgerEntry } from '../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { ensureAndLockFinanceAccount, loadFinanceSettings, reverseEntry } from './ledgerService.js';

function mod10CheckDigit(digits: string): string {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const d = digits.charCodeAt(i) - 48;
    if (d >= 0 && d <= 9) sum += (i % 2 === 0 ? 1 : 3) * d;
  }
  return String((10 - (sum % 10)) % 10);
}

export async function generateChallanReference(
  studentUserId: number,
  transaction: Transaction,
): Promise<string> {
  const settings = await loadFinanceSettings(transaction);
  const student = await StudentsUser.findOne({ where: { userId: studentUserId }, transaction });
  const studentTag = (student?.studentNumber ?? String(studentUserId)).replace(/[^A-Z0-9]/gi, '').slice(-6).toUpperCase();
  const seq = await nextValue('FINANCE_CHALLAN_REF', 'GLOBAL', transaction);
  const seqPad = String(seq).padStart(6, '0');
  const check = mod10CheckDigit(`${studentUserId}${seqPad}`);
  const prefix = (settings.challanPrefix || 'CH').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return `${prefix}-${studentTag}-${seqPad}-${check}`;
}

export async function resolveChallanWindow(
  semesterId: number | null,
  transaction: Transaction,
): Promise<{ dueDate: string; validUntil: string }> {
  const settings = await loadFinanceSettings(transaction);
  if (semesterId) {
    const cal = await AcademicCalendarEvent.findOne({
      where: { semesterId, windowType: 'FEE_PAYMENT' },
      order: [['endsAt', 'DESC']],
      transaction,
    });
    if (cal?.endsAt) {
      const d = new Date(cal.endsAt).toISOString().slice(0, 10);
      return { dueDate: d, validUntil: d };
    }
  }
  const due = new Date(Date.now() + Number(settings.challanValidityDays || 15) * 86400000).toISOString().slice(0, 10);
  return { dueDate: due, validUntil: due };
}

export async function createStudentChallan(input: {
  studentUserId: number;
  semesterId: number | null;
  assessmentId: number;
  amountDue: number;
  currency?: string;
  installmentNumber?: number;
  dueDate?: string;
  challanType?: 'ENROLLMENT' | 'INSTALLMENT' | 'ADJUSTMENT' | 'LATE_FEE' | 'OTHER';
  transaction: Transaction;
}): Promise<Row> {
  const { transaction } = input;
  await ensureAndLockFinanceAccount(input.studentUserId, transaction, input.currency ?? 'PKR');
  const installmentNumber = input.installmentNumber ?? 1;
  const openPeriodKey = `${input.studentUserId}:${input.semesterId ?? 0}:${installmentNumber}`;

  const existingOpen = await FeeChallan.findOne({
    where: { openPeriodKey },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (existingOpen) return existingOpen;

  const ref = await generateChallanReference(input.studentUserId, transaction);
  const win = await resolveChallanWindow(input.semesterId, transaction);
  const dueDate = input.dueDate ?? win.dueDate;

  return FeeChallan.create(
    {
      challanNumber: ref,
      challanReference: ref,
      applicationId: null,
      studentUserId: input.studentUserId,
      semesterId: input.semesterId,
      assessmentId: input.assessmentId,
      challanType: input.challanType ?? (installmentNumber > 1 ? 'INSTALLMENT' : 'OTHER'),
      installmentNumber,
      currency: input.currency ?? 'PKR',
      amountDue: Math.round(input.amountDue * 100) / 100,
      amountPaid: 0,
      lateFeeAccrued: 0,
      dueDate,
      validUntil: win.validUntil,
      openPeriodKey,
      status: 'UNPAID',
      issuedAt: new Date(),
    },
    { transaction },
  );
}

export async function cancelChallan(
  challanId: number,
  reason: string,
  actorId: number | null,
  transaction?: Transaction,
): Promise<Row> {
  if (!reason.trim()) throw new ConflictError('A cancellation reason is required');
  const run = async (tx: Transaction): Promise<Row> => {
    const challan = await FeeChallan.findByPk(challanId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!challan) throw new NotFoundError('Challan not found');
    if (challan.studentUserId) {
      await ensureAndLockFinanceAccount(Number(challan.studentUserId), tx, String(challan.currency));
    }
    if (['PAID', 'CANCELLED', 'REFUNDED'].includes(String(challan.status))) {
      throw new ConflictError(`Cannot cancel challan in status ${challan.status}`);
    }
    if (Number(challan.amountPaid ?? 0) > 0) {
      throw new ConflictError('Partially paid challans require a reversal/refund workflow instead of direct cancellation');
    }

    await challan.update(
      { status: 'CANCELLED', openPeriodKey: null, cancelledReason: reason },
      { transaction: tx },
    );

    const entries = await StudentLedgerEntry.findAll({
      where: {
        challanId: challan.id,
        entryType: { [Op.in]: ['CHARGE', 'FINE'] },
      },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    for (const entry of entries) {
      await reverseEntry(entry.id, `Challan ${challan.challanReference ?? challan.challanNumber} cancelled: ${reason}`, actorId, tx);
    }

    await audit(actorId, 'FINANCE_CHALLAN_CANCELLED', 'FeeChallan', challan.id, { reason }, tx);
    return challan;
  };
  return transaction ? run(transaction) : withTransaction(run);
}
