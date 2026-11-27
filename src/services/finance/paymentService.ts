import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import { config } from '../../config/env.js';
import { withTransaction } from '../../lib/concurrency.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import { User } from '../../models/index.js';
import { ApplicantFeeCredit, FeeChallan, FeePayment, type Row } from '../../models/admissionManagement.js';
import { BankFileImport, BankFileRow, PaymentIntent } from '../../models/finance/index.js';
import { audit } from '../admission/auditLog.js';
import { queueAdmissionEmail } from '../admissionEmailService.js';
import { ensureAndLockFinanceAccount, postCredit } from './ledgerService.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;

export type PaymentChannel = 'SANDBOX' | 'BANK_IMPORT' | 'COUNTER';

export interface PostPaymentInput {
  challanReference: string;
  amount: number;
  channel: PaymentChannel;
  bankReference?: string | null;
  paidAt: Date | string;
  idempotencyKey: string;
  actorId?: number | null;
  transaction?: Transaction;
}

export interface PostPaymentResult {
  payment: Row;
  challan: Row;
  overpaymentAmount: number;
  ledgerEntryId: number | null;
  idempotentReplay: boolean;
}

function channelToMethod(channel: PaymentChannel): string {
  if (channel === 'SANDBOX') return 'ONLINE_GATEWAY';
  if (channel === 'BANK_IMPORT') return 'BANK_DEPOSIT';
  return 'CASH_COUNTER';
}

export async function postPayment(input: PostPaymentInput): Promise<PostPaymentResult> {
  if (!(input.amount > 0)) throw new ConflictError('Payment amount must be greater than zero');
  if (!input.challanReference.trim()) throw new ConflictError('Challan reference is required');
  if (!input.idempotencyKey.trim()) throw new ConflictError('Idempotency key is required');

  const run = async (tx: Transaction): Promise<PostPaymentResult> => {
    const existingByKey = await FeePayment.findOne({
      where: { idempotencyKey: input.idempotencyKey },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (existingByKey) {
      const ch = await FeeChallan.findByPk(existingByKey.challanId, { transaction: tx });
      return {
        payment: existingByKey,
        challan: ch!,
        overpaymentAmount: 0,
        ledgerEntryId: existingByKey.ledgerEntryId ? Number(existingByKey.ledgerEntryId) : null,
        idempotentReplay: true,
      };
    }

    const challan = await FeeChallan.findOne({
      where: {
        [Op.or]: [
          { challanReference: input.challanReference },
          { challanNumber: input.challanReference },
        ],
      },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (!challan) throw new NotFoundError(`Unknown challan reference: ${input.challanReference}`);

    if (challan.studentUserId) {
      await ensureAndLockFinanceAccount(Number(challan.studentUserId), tx, String(challan.currency));
    }

    if (['CANCELLED', 'EXPIRED', 'REFUNDED', 'WAIVED'].includes(String(challan.status))) {
      throw new ConflictError(`Challan ${challan.challanReference ?? challan.challanNumber} is ${challan.status} and cannot accept payment`);
    }

    if (input.bankReference) {
      const dupBank = await FeePayment.findOne({
        where: { paymentChannel: input.channel, bankReference: input.bankReference },
        transaction: tx,
      });
      if (dupBank) {
        throw new ConflictError(`Duplicate bank reference ${input.bankReference} for channel ${input.channel}`);
      }
    }

    const totalOwed = round2(Number(challan.amountDue) + Number(challan.lateFeeAccrued ?? 0));
    const alreadyPaid = round2(Number(challan.amountPaid ?? 0));
    const remaining = round2(Math.max(0, totalOwed - alreadyPaid));
    const paidAmount = round2(input.amount);
    const appliedToChallan = round2(Math.min(paidAmount, remaining));
    const overpayment = round2(Math.max(0, paidAmount - remaining));
    const newAmountPaid = round2(alreadyPaid + appliedToChallan);
    const newStatus = newAmountPaid >= totalOwed ? 'PAID' : 'PARTIAL';

    const receiptNumber = `RCPT-${Date.now()}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const paidAtDate = input.paidAt instanceof Date ? input.paidAt : new Date(input.paidAt);

    let ledgerEntryId: number | null = null;
    if (challan.studentUserId) {
      const entry = await postCredit({
        studentUserId: Number(challan.studentUserId),
        semesterId: challan.semesterId ? Number(challan.semesterId) : null,
        challanId: Number(challan.id),
        entryType: 'PAYMENT',
        amount: paidAmount,
        currency: String(challan.currency),
        referenceType: `PAYMENT_${input.channel}`,
        referenceId: input.bankReference ?? input.idempotencyKey,
        description: `Payment for challan ${challan.challanReference ?? challan.challanNumber} via ${input.channel}`,
        idempotencyKey: `payment:${input.idempotencyKey}`,
        postedBy: input.actorId ?? null,
        transaction: tx,
      });
      ledgerEntryId = entry.id;
    }

    const payment = await FeePayment.create(
      {
        receiptNumber,
        challanId: challan.id,
        applicationId: challan.applicationId ?? null,
        studentUserId: challan.studentUserId ?? null,
        amount: paidAmount,
        currency: challan.currency,
        method: channelToMethod(input.channel),
        channel: input.channel === 'SANDBOX' ? 'ONLINE' : 'OFFLINE',
        paymentChannel: input.channel,
        reference: input.bankReference ?? receiptNumber,
        bankReference: input.bankReference ?? null,
        paidAt: paidAtDate,
        depositDate: paidAtDate.toISOString().slice(0, 10),
        receivedBy: input.actorId ?? null,
        status: 'VERIFIED',
        verifiedBy: input.actorId ?? null,
        verifiedAt: new Date(),
        idempotencyKey: input.idempotencyKey,
        ledgerEntryId,
      },
      { transaction: tx },
    );

    await challan.update(
      {
        amountPaid: newAmountPaid,
        status: newStatus,
        ...(newStatus === 'PAID' ? { openPeriodKey: null } : {}),
      },
      { transaction: tx },
    );

    if (overpayment > 0 && challan.applicationId) {
      await ApplicantFeeCredit.create(
        {
          applicationId: challan.applicationId,
          studentUserId: challan.studentUserId ?? null,
          currency: challan.currency,
          amount: overpayment,
          remainingAmount: overpayment,
          reason: 'OVERPAYMENT',
          sourcePaymentId: payment.id,
          status: 'AVAILABLE',
          notes: `Overpayment on ${challan.challanReference ?? challan.challanNumber}`,
          createdBy: input.actorId ?? null,
        },
        { transaction: tx },
      );
    }

    if (challan.studentUserId) {
      const user = await User.findByPk(Number(challan.studentUserId), { transaction: tx });
      if (user?.email) {
        await queueAdmissionEmail({
          eventKey: `finance-receipt:${payment.id}`,
          recipient: user.email,
          subject: `Payment Receipt ${receiptNumber}`,
          body: `Received ${challan.currency} ${paidAmount.toFixed(2)} for challan ${challan.challanReference ?? challan.challanNumber} via ${input.channel}.`,
          transaction: tx,
        });
      }
    }

    await audit(
      input.actorId ?? null,
      'FINANCE_PAYMENT_POSTED',
      'FeePayment',
      payment.id,
      { challanId: challan.id, amount: paidAmount, channel: input.channel, overpayment, ledgerEntryId },
      tx,
    );

    return { payment, challan, overpaymentAmount: overpayment, ledgerEntryId, idempotentReplay: false };
  };

  return input.transaction ? run(input.transaction) : withTransaction(run);
}

/* ------------------------------------------------------------------ Door 1: Sandbox Gateway */

export function signSandboxPayload(payload: string): string {
  return createHmac('sha256', config.payment.sandboxSecret).update(payload).digest('hex');
}

export function verifySandboxSignature(payload: string, signature: string): boolean {
  const expected = signSandboxPayload(payload);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature.trim(), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function createSandboxPaymentIntent(input: {
  challanId: number;
  studentUserId: number;
  idempotencyKey: string;
}): Promise<PaymentIntent> {
  return withTransaction(async (tx) => {
    const existing = await PaymentIntent.findOne({
      where: { idempotencyKey: input.idempotencyKey },
      transaction: tx,
      lock: tx.LOCK.UPDATE,
    });
    if (existing) return existing;

    const challan = await FeeChallan.findByPk(input.challanId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!challan || Number(challan.studentUserId) !== input.studentUserId) {
      throw new NotFoundError('Challan not found');
    }
    if (['PAID', 'CANCELLED', 'EXPIRED', 'REFUNDED', 'WAIVED'].includes(String(challan.status))) {
      throw new ConflictError(`Cannot create payment intent for challan in status ${challan.status}`);
    }
    const due = round2(Number(challan.amountDue) + Number(challan.lateFeeAccrued ?? 0) - Number(challan.amountPaid ?? 0));
    if (due <= 0) throw new ConflictError('Challan has no remaining balance due');

    return PaymentIntent.create(
      {
        challanId: challan.id,
        studentUserId: input.studentUserId,
        amount: due,
        currency: String(challan.currency),
        provider: 'SANDBOX',
        status: 'CREATED',
        idempotencyKey: input.idempotencyKey,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
      { transaction: tx },
    );
  });
}

export async function handleSandboxCallback(input: {
  intentId: number;
  status: 'SUCCEEDED' | 'FAILED';
  gatewayReference: string;
  signature: string;
  rawPayload: string;
}): Promise<{ intent: PaymentIntent; paymentResult: PostPaymentResult | null }> {
  if (!verifySandboxSignature(input.rawPayload, input.signature)) {
    throw new ForbiddenError('Invalid sandbox webhook HMAC signature');
  }

  return withTransaction(async (tx) => {
    const intent = await PaymentIntent.findByPk(input.intentId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!intent) throw new NotFoundError('Payment intent not found');

    if (intent.status === 'SUCCEEDED') {
      const existingPayment = await FeePayment.findOne({
        where: { idempotencyKey: `sandbox-intent:${intent.id}` },
        transaction: tx,
      });
      const ch = await FeeChallan.findByPk(intent.challanId, { transaction: tx });
      return {
        intent,
        paymentResult: existingPayment && ch
          ? { payment: existingPayment, challan: ch, overpaymentAmount: 0, ledgerEntryId: existingPayment.ledgerEntryId ? Number(existingPayment.ledgerEntryId) : null, idempotentReplay: true }
          : null,
      };
    }

    if (intent.status === 'EXPIRED' || new Date(intent.expiresAt).getTime() < Date.now()) {
      await intent.update({ status: 'EXPIRED' }, { transaction: tx });
      throw new ConflictError('Payment intent has expired');
    }

    if (input.status === 'FAILED') {
      await intent.update({ status: 'FAILED', gatewayReference: input.gatewayReference, completedAt: new Date() }, { transaction: tx });
      return { intent, paymentResult: null };
    }

    const challan = await FeeChallan.findByPk(intent.challanId, { transaction: tx, lock: tx.LOCK.UPDATE });
    if (!challan) throw new NotFoundError('Challan not found');
    if (['CANCELLED', 'EXPIRED'].includes(String(challan.status))) {
      await intent.update({ status: 'FAILED', gatewayReference: input.gatewayReference, completedAt: new Date() }, { transaction: tx });
      throw new ConflictError(`Challan is ${challan.status}`);
    }

    const paymentResult = await postPayment({
      challanReference: String(challan.challanReference ?? challan.challanNumber),
      amount: Number(intent.amount),
      channel: 'SANDBOX',
      bankReference: input.gatewayReference,
      paidAt: new Date(),
      idempotencyKey: `sandbox-intent:${intent.id}`,
      actorId: intent.studentUserId,
      transaction: tx,
    });

    await intent.update(
      { status: 'SUCCEEDED', gatewayReference: input.gatewayReference, completedAt: new Date() },
      { transaction: tx },
    );

    return { intent, paymentResult };
  });
}

/* ------------------------------------------------------------------ Door 2: Bank CSV Import */

export async function importBankFile(input: {
  fileName: string;
  csvText: string;
  uploadedBy: number | null;
}): Promise<{ importRecord: BankFileImport; rows: BankFileRow[]; duplicateFile: boolean }> {
  const fileHash = createHash('sha256').update(input.csvText.trim()).digest('hex');

  const existing = await BankFileImport.findOne({ where: { fileHash } });
  if (existing) {
    const rows = await BankFileRow.findAll({ where: { importId: existing.id }, order: [['rowNumber', 'ASC']] });
    return { importRecord: existing, rows, duplicateFile: true };
  }

  let importRecord: BankFileImport;
  try {
    importRecord = await BankFileImport.create({
      fileHash,
      fileName: input.fileName,
      totalRows: 0,
      postedRows: 0,
      duplicateRows: 0,
      errorRows: 0,
      uploadedBy: input.uploadedBy,
    });
  } catch (err) {
    if ((err as { name?: string }).name === 'SequelizeUniqueConstraintError') {
      const winner = await BankFileImport.findOne({ where: { fileHash } });
      if (winner) {
        const rows = await BankFileRow.findAll({ where: { importId: winner.id }, order: [['rowNumber', 'ASC']] });
        return { importRecord: winner, rows, duplicateFile: true };
      }
    }
    throw err;
  }

  const lines = input.csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const dataLines = lines[0]?.toLowerCase().includes('reference') ? lines.slice(1) : lines;

  let postedRows = 0;
  let duplicateRows = 0;
  let errorRows = 0;
  const savedRows: BankFileRow[] = [];

  for (let i = 0; i < dataLines.length; i += 1) {
    const parts = dataLines[i].split(',').map((s) => s.trim());
    const [ref = '', amtStr = '0', paidDate = new Date().toISOString().slice(0, 10), bankRef = `ROW-${i + 1}`] = parts;
    const amount = Number(amtStr);
    let status: BankFileRow['status'] = 'POSTED';
    let message: string | null = null;
    let feePaymentId: number | null = null;

    if (!ref || !Number.isFinite(amount) || amount <= 0 || !bankRef) {
      status = 'ERROR';
      message = 'Invalid CSV row format';
      errorRows += 1;
    } else {
      try {
        const result = await postPayment({
          challanReference: ref,
          amount,
          channel: 'BANK_IMPORT',
          bankReference: bankRef,
          paidAt: paidDate,
          idempotencyKey: `bank:${bankRef}`,
          actorId: input.uploadedBy,
        });
        feePaymentId = Number(result.payment.id);
        if (result.idempotentReplay) {
          status = 'DUPLICATE';
          duplicateRows += 1;
        } else {
          status = 'POSTED';
          postedRows += 1;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error';
        if (err instanceof NotFoundError) status = 'UNKNOWN_REFERENCE';
        else if (msg.includes('Duplicate bank reference')) {
          status = 'DUPLICATE';
          duplicateRows += 1;
        } else {
          status = 'ERROR';
          errorRows += 1;
        }
        message = msg;
      }
    }

    savedRows.push(
      await BankFileRow.create({
        importId: importRecord.id,
        rowNumber: i + 1,
        challanReference: ref || 'MISSING',
        amount: Number.isFinite(amount) ? amount : 0,
        paidDate: /^\d{4}-\d{2}-\d{2}$/.test(paidDate) ? paidDate : new Date().toISOString().slice(0, 10),
        bankReference: bankRef || `MISSING-${i + 1}`,
        status,
        message,
        feePaymentId,
      }),
    );
  }

  await importRecord.update({
    totalRows: dataLines.length,
    postedRows,
    duplicateRows,
    errorRows,
  });

  return { importRecord, rows: savedRows, duplicateFile: false };
}
