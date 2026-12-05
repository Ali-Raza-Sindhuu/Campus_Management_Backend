import { createHmac, timingSafeEqual } from 'node:crypto';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import PDFDocument from 'pdfkit';
import { sequelize } from '../../../../db/connection.js';
import { nextValue, withTransaction } from '../../../../lib/concurrency.js';
import { AdmissionApplication, AdmissionSession, ProgramAdmissionSession } from '../../../../models/index.js';
import {
  AdmissionGatewayEvent,
  AdmissionSettings,
  FeeStructure,
  FeeChallan,
  FeePayment,
  type Row,
} from '../../student-records/models/admissionManagement.js';
import { recordPayment } from '../../fees/services/feeService.js';
import { createRefundRequest, previewRefund, RefundError } from '../../refunds/services/refundService.js';
import type { RefundReason } from '../../refunds/services/refundEngine.js';
import { audit } from '../../../../services/admission/auditLog.js';

export type AdmissionPaymentPurpose = 'APPLICATION_FEE' | 'SEAT_CONFIRMATION' | 'ENROLLMENT_FEE';

export class AdmissionPaymentError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

async function applicationFeePricing(
  offering: ProgramAdmissionSession,
  session: AdmissionSession,
  submittedAt: Date,
  transaction: Transaction,
) {
  const amount = round2(Number(offering.applicationFee ?? 0));
  const currency = String(offering.applicationFeeCurrency ?? 'PKR');
  const close = session.applicationCloseAt
    ? new Date(session.applicationCloseAt)
    : new Date(`${session.applicationEndDate}T23:59:59.999Z`);
  let lateFee = 0;
  if (submittedAt > close) {
    const structure = await FeeStructure.findOne({
      where: { programId: offering.programId, status: 'PUBLISHED', admissionSessionId: session.id },
      transaction,
      order: [['effectiveFrom', 'DESC']],
    });
    const perDay = round2(Number(structure?.lateFeePerDay ?? 0));
    const grace = Number(structure?.graceDays ?? 0);
    const cap = Number(structure?.lateFeeCap ?? 0);
    const lateDays = Math.max(0, Math.ceil((submittedAt.getTime() - close.getTime()) / 86_400_000) - grace);
    lateFee = round2(perDay * lateDays);
    if (cap > 0) lateFee = Math.min(lateFee, round2(cap));
  }
  return { baseAmount: amount, lateFee, amount: round2(amount + lateFee), currency };
}

async function purposeAmount(applicationId: number, purpose: AdmissionPaymentPurpose, transaction: Transaction): Promise<{ amount: number; currency: string; dueDate: string }> {
  const application = await AdmissionApplication.findByPk(applicationId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!application) throw new AdmissionPaymentError(404, 'Application not found.');
  const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction });
  if (!offering) throw new AdmissionPaymentError(404, 'Program offering not found.');
  const session = await AdmissionSession.findByPk(application.admissionSessionId, { transaction });
  if (!session) throw new AdmissionPaymentError(404, 'Admission cycle not found.');
  const settings = await AdmissionSettings.findByPk(1, { transaction });

  if (purpose === 'APPLICATION_FEE') {
    const submitted = application.submittedAt ? new Date(application.submittedAt) : new Date();
    const due = new Date(Date.now() + Number(settings?.defaultDeadlineGraceDays ?? 7) * 86_400_000).toISOString().slice(0, 10);
    const pricing = await applicationFeePricing(offering, session, submitted, transaction);
    return { amount: pricing.amount, currency: pricing.currency, dueDate: due };
  }
  if (purpose === 'SEAT_CONFIRMATION') {
    return {
      amount: round2(Number(settings?.seatConfirmationFee ?? 0)),
      currency: String(settings?.seatConfirmationCurrency ?? 'PKR'),
      dueDate: new Date(Date.now() + Number(settings?.defaultOfferValidityDays ?? 7) * 86_400_000).toISOString().slice(0, 10),
    };
  }
  throw new AdmissionPaymentError(409, 'Enrollment fee invoices are created from the fee assessment service.');
}

export async function previewAdmissionApplicationFee(programOfferingId: number, at = new Date()) {
  return sequelize.transaction(async (transaction) => {
    const offering = await ProgramAdmissionSession.findByPk(programOfferingId, { transaction });
    if (!offering) throw new AdmissionPaymentError(404, 'Program offering not found.');
    const session = await AdmissionSession.findByPk(offering.admissionSessionId, { transaction });
    if (!session) throw new AdmissionPaymentError(404, 'Admission cycle not found.');
    const pricing = await applicationFeePricing(offering, session, at, transaction);
    return { ...pricing, calculatedAt: at };
  });
}

export async function generateAdmissionChallan(input: {
  applicationId: number;
  purpose: AdmissionPaymentPurpose;
  actorId: number | null;
  dueDate?: string;
  forceNew?: boolean;
  transaction?: Transaction;
}): Promise<Row> {
  const run = async (transaction: Transaction): Promise<Row> => {
    const application = await AdmissionApplication.findByPk(input.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) throw new AdmissionPaymentError(404, 'Application not found.');
    const existing = await FeeChallan.findOne({
      where: {
        applicationId: input.applicationId,
        challanType: input.purpose,
        status: { [Op.in]: ['UNPAID', 'PARTIAL', 'PARTIALLY_PAID', 'PENDING_VERIFICATION', 'OVERDUE'] },
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
      order: [['id', 'DESC']],
    });
    if (existing && !input.forceNew) return existing;
    if (existing && input.forceNew) {
      if (Number(existing.amountPaid) > 0 || existing.status === 'PAID') {
        throw new AdmissionPaymentError(409, 'A paid challan cannot be regenerated.');
      }
      await existing.update({ status: 'CANCELLED', openPeriodKey: null, cancelledReason: 'Regenerated' }, { transaction });
    }

    const pricing = await purposeAmount(input.applicationId, input.purpose, transaction);
    if (pricing.amount <= 0) throw new AdmissionPaymentError(409, 'No configured fee amount is available for this purpose.');
    const cycle = await AdmissionSession.findByPk(application.admissionSessionId, { transaction });
    const year = String(cycle?.code ?? new Date().getUTCFullYear()).replace(/[^A-Z0-9]/gi, '').toUpperCase();
    const seq = await nextValue('ADMISSION_PAYMENT_CHALLAN', `${year}:${input.purpose}`, transaction);
    const challanNumber = `ADM-${year}-${String(seq).padStart(6, '0')}`;
    const dueDate = input.dueDate ?? pricing.dueDate;
    const challan = await FeeChallan.create({
      challanNumber,
      challanReference: challanNumber,
      openPeriodKey: `application:${input.applicationId}:${input.purpose}`,
      applicationId: input.applicationId,
      assessmentId: null,
      challanType: input.purpose,
      installmentNumber: 1,
      currency: pricing.currency,
      amountDue: pricing.amount,
      amountPaid: 0,
      lateFeeAccrued: 0,
      dueDate,
      validUntil: dueDate,
      status: 'UNPAID',
      issuedAt: new Date(),
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_CHALLAN_GENERATED', 'FeeChallan', challan.id, {
      applicationId: input.applicationId,
      purpose: input.purpose,
      amount: pricing.amount,
      currency: pricing.currency,
    }, transaction);
    return challan;
  };
  return input.transaction ? run(input.transaction) : withTransaction(run);
}

export async function listAdmissionPayments(input: {
  applicationId?: number;
  purpose?: AdmissionPaymentPurpose;
  status?: string;
  method?: string;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}): Promise<{ items: Row[]; total: number; page: number; pageSize: number; totals: { amount: number; count: number } }> {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = { limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  if (input.applicationId) { conditions.push('payment.application_id = :applicationId'); replacements.applicationId = input.applicationId; }
  if (input.status) { conditions.push('payment.status = :status'); replacements.status = input.status; }
  if (input.method) { conditions.push('payment.method = :method'); replacements.method = input.method; }
  if (input.from) { conditions.push('payment.created_at >= :from'); replacements.from = input.from; }
  if (input.to) { conditions.push('payment.created_at <= :to'); replacements.to = input.to; }
  if (input.purpose) { conditions.push('challan.challan_type = :purpose'); replacements.purpose = input.purpose; }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const items = await sequelize.query<Record<string, unknown>>(
    `SELECT payment.*, challan.challan_type AS purpose
       FROM fee_payments payment
       LEFT JOIN fee_challans challan ON challan.id = payment.challan_id
      ${where}
      ORDER BY payment.created_at DESC, payment.id DESC
      LIMIT :limit OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const [countRow, totalRow] = await Promise.all([
    sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total FROM fee_payments payment LEFT JOIN fee_challans challan ON challan.id = payment.challan_id ${where}`, { replacements, type: QueryTypes.SELECT }),
    sequelize.query<{ amount: number }>(`SELECT COALESCE(SUM(payment.amount),0) AS amount FROM fee_payments payment LEFT JOIN fee_challans challan ON challan.id = payment.challan_id ${where}`, { replacements, type: QueryTypes.SELECT }),
  ]);
  return { items: items as unknown as Row[], total: Number(countRow[0]?.total ?? 0), page: input.page, pageSize: input.pageSize, totals: { amount: Number(totalRow[0]?.amount ?? 0), count: Number(countRow[0]?.total ?? 0) } };
}

export async function getAdmissionPayment(paymentId: number): Promise<Row> {
  const payment = await FeePayment.findByPk(paymentId);
  if (!payment) throw new AdmissionPaymentError(404, 'Payment not found.');
  return payment;
}

export async function cancelAdmissionChallan(input: { challanId: number; reason: string; actorId: number | null }): Promise<Row> {
  if (!input.reason.trim()) throw new AdmissionPaymentError(422, 'A cancellation reason is required.');
  return withTransaction(async (transaction) => {
    const challan = await FeeChallan.findByPk(input.challanId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!challan) throw new AdmissionPaymentError(404, 'Challan not found.');
    if (challan.status === 'PAID' || Number(challan.amountPaid) > 0) throw new AdmissionPaymentError(409, 'Cannot cancel a paid challan.');
    await challan.update({ status: 'CANCELLED', openPeriodKey: null, cancelledReason: input.reason.trim() }, { transaction });
    await audit(input.actorId, 'ADMISSION_CHALLAN_CANCELLED', 'FeeChallan', challan.id, { reason: input.reason.trim() }, transaction);
    return challan;
  });
}

export async function markAdmissionChallanPaid(input: {
  challanId: number;
  amount: number;
  method: 'CASH_COUNTER' | 'BANK_DEPOSIT' | 'BANK_TRANSFER';
  reference?: string;
  gatewayTransactionId?: string;
  note: string;
  actorId: number | null;
}): Promise<Row> {
  if (!input.note.trim()) throw new AdmissionPaymentError(422, 'A note is required for manual mark-paid.');
  return withTransaction(async (transaction) => {
    const challan = await FeeChallan.findByPk(input.challanId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!challan) throw new AdmissionPaymentError(404, 'Challan not found.');
    if (challan.status === 'PAID') {
      const existing = await FeePayment.findOne({ where: { challanId: challan.id, status: 'VERIFIED' }, transaction });
      if (existing) return existing;
    }
    const payment = await recordPayment({
      challanId: challan.id,
      amount: input.amount,
      method: input.method,
      channel: input.method === 'CASH_COUNTER' ? 'OFFLINE' : 'ONLINE',
      reference: input.reference ?? `manual-${challan.challanNumber}-${Date.now()}`,
      bankName: null,
      instrumentNumber: null,
      instrumentDate: null,
      depositDate: new Date().toISOString().slice(0, 10),
      actorId: input.actorId,
      receivedBy: input.actorId,
      autoVerify: true,
      transaction,
    });
    await payment.update({
      gatewayTransactionId: input.gatewayTransactionId ?? null,
      reconciliationStatus: input.gatewayTransactionId ? 'MATCHED' : 'PENDING',
      reconciliationReference: input.reference ?? null,
      status: 'VERIFIED',
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_PAYMENT_MARKED_PAID', 'FeePayment', payment.id, { challanId: challan.id, note: input.note.trim(), gatewayTransactionId: input.gatewayTransactionId ?? null }, transaction);
    return payment;
  });
}

export async function reconcileAdmissionBankRows(input: {
  rows: Array<{ challanNumber: string; amount: number; date: string; bankReference: string }>;
  confirm: boolean;
  actorId: number | null;
}): Promise<{ matched: unknown[]; unmatched: unknown[]; mismatched: unknown[] }> {
  const matched: unknown[] = [];
  const unmatched: unknown[] = [];
  const mismatched: unknown[] = [];
  await withTransaction(async (transaction) => {
    for (const [index, row] of input.rows.entries()) {
      const challan = await FeeChallan.findOne({
        where: { [Op.or]: [{ challanNumber: row.challanNumber }, { challanReference: row.challanNumber }] },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!challan) { unmatched.push({ row: index + 1, ...row, reason: 'UNKNOWN_CHALLAN' }); continue; }
      if (round2(Number(row.amount)) !== round2(Number(challan.amountDue) + Number(challan.lateFeeAccrued))) {
        mismatched.push({ row: index + 1, ...row, expectedAmount: Number(challan.amountDue) + Number(challan.lateFeeAccrued), reason: 'AMOUNT_MISMATCH' });
        continue;
      }
      matched.push({ row: index + 1, ...row, challanId: challan.id });
      if (input.confirm) {
        const payment = await recordPayment({
          challanId: challan.id,
          amount: row.amount,
          method: 'BANK_TRANSFER',
          channel: 'ONLINE',
          reference: row.bankReference,
          depositDate: row.date,
          actorId: input.actorId,
          receivedBy: input.actorId,
          autoVerify: true,
          transaction,
        });
        await payment.update({
          gatewayTransactionId: row.bankReference,
          reconciliationStatus: 'MATCHED',
          reconciliationReference: row.bankReference,
        }, { transaction });
        await audit(input.actorId, 'ADMISSION_PAYMENT_RECONCILED', 'FeePayment', payment.id, {
          challanId: challan.id,
          bankReference: row.bankReference,
          row: index + 1,
        }, transaction);
      }
    }
  });
  return { matched, unmatched, mismatched };
}

export async function handleAdmissionGatewayWebhook(input: {
  gatewayTransactionId: string;
  gatewayReference?: string;
  challanNumber?: string;
  applicationId?: number;
  amount: number;
  currency?: string;
  status: 'SUCCEEDED' | 'FAILED';
  signatureValid: boolean;
  payload: Record<string, unknown>;
}): Promise<Row> {
  if (!input.signatureValid) throw new AdmissionPaymentError(401, 'Invalid gateway webhook signature.');
  return withTransaction(async (transaction) => {
    const existing = await AdmissionGatewayEvent.findOne({
      where: { gatewayTransactionId: input.gatewayTransactionId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) return existing;
    const challan = input.challanNumber
      ? await FeeChallan.findOne({
          where: { [Op.or]: [{ challanNumber: input.challanNumber }, { challanReference: input.challanNumber }] },
          transaction,
          lock: transaction.LOCK.UPDATE,
        })
      : null;
    const eventStatus = !challan
      ? 'PENDING_CHALLAN'
      : challan.status === 'CANCELLED' || challan.status === 'EXPIRED'
        ? 'LATE_AFTER_EXPIRY'
        : input.status === 'SUCCEEDED'
          ? 'SUCCEEDED'
          : 'FAILED';
    const event = await AdmissionGatewayEvent.create({
      applicationId: challan?.applicationId ?? input.applicationId ?? null,
      challanId: challan?.id ?? null,
      gatewayTransactionId: input.gatewayTransactionId,
      gatewayReference: input.gatewayReference ?? null,
      challanNumber: input.challanNumber ?? null,
      status: eventStatus,
      amount: round2(input.amount),
      currency: input.currency ?? challan?.currency ?? 'PKR',
      payload: input.payload,
      processedAt: eventStatus === 'PENDING_CHALLAN' ? null : new Date(),
    }, { transaction });
    if (eventStatus === 'SUCCEEDED' && challan) {
      const payment = await recordPayment({
        challanId: challan.id,
        amount: input.amount,
        method: 'BANK_TRANSFER',
        channel: 'ONLINE',
        reference: input.gatewayReference ?? input.gatewayTransactionId,
        actorId: null,
        receivedBy: null,
        autoVerify: true,
        transaction,
      });
      await payment.update({
        gatewayTransactionId: input.gatewayTransactionId,
        reconciliationStatus: 'MATCHED',
        reconciliationReference: input.gatewayReference ?? input.gatewayTransactionId,
      }, { transaction });
    }
    await audit(null, 'ADMISSION_GATEWAY_WEBHOOK', 'AdmissionGatewayEvent', event.id, {
      gatewayTransactionId: input.gatewayTransactionId,
      status: eventStatus,
    }, transaction);
    return event;
  });
}

export function verifyAdmissionGatewayWebhook(payload: string, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(signature.trim(), 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

export async function renderAdmissionChallanPdf(challanId: number): Promise<Buffer> {
  const challan = await FeeChallan.findByPk(challanId);
  if (!challan) throw new AdmissionPaymentError(404, 'Challan not found.');
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    document.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.fontSize(18).text('Admission Payment Challan', { align: 'center' });
    document.moveDown();
    document.fontSize(11).text(`Challan: ${challan.challanNumber}`);
    document.text(`Purpose: ${challan.challanType}`);
    document.text(`Amount: ${challan.currency} ${Number(challan.amountDue).toFixed(2)}`);
    document.text(`Due Date: ${challan.dueDate}`);
    document.text(`Status: ${challan.status}`);
    document.end();
  });
}

export async function requestAdmissionRefund(input: {
  applicationId: number;
  reason: RefundReason;
  effectiveDate?: string;
  actorId: number | null;
}): Promise<Row> {
  return withTransaction(async (transaction) => {
    try {
      const preview = await previewRefund({ applicationId: input.applicationId, reason: input.reason, effectiveDate: input.effectiveDate, transaction });
      void preview;
      return createRefundRequest({ applicationId: input.applicationId, reason: input.reason, effectiveDate: input.effectiveDate, actorId: input.actorId, pendingApproval: true, transaction });
    } catch (error) {
      if (error instanceof RefundError) throw new AdmissionPaymentError(error.status, error.message);
      throw error;
    }
  });
}

