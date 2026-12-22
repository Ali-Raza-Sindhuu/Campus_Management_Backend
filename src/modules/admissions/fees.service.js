import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';
import { createApplicantInvoice, recordSettledPayment } from '../finance/index.js';

/**
 * Admission fee challans — docs/13 §7.0 AD4, AD5, AD11, AD13 and §10.0 F19.
 * `processing` (PF-) on submission, `admission` (AF-) when an offer is issued. Each challan with an amount is backed by a
 * Finance applicant invoice + voucher (`invoice_id`): marking it paid here records a verified Finance payment, and a
 * payment verified in Finance settles the challan here (settleChallanFromFinance).
 */
const PREFIX = { processing: 'PF', admission: 'AF' };
const day = (value) => new Date(value).toISOString().slice(0, 10);
const rows = (sql, replacements, transaction) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });

async function nextChallanNo(kind, cycleCode, transaction) {
  const prefix = `${PREFIX[kind]}-${cycleCode}-`;
  const [{ total }] = await rows('SELECT COUNT(*) AS total FROM admission_fee_challans WHERE challan_no LIKE :like FOR UPDATE', { like: `${prefix}%` }, transaction);
  return `${prefix}${String(Number(total) + 1).padStart(5, '0')}`;
}

/** Creates a challan (and its Finance invoice) inside the caller's transaction. A `paid` option records a counter payment on the spot. */
export async function createChallan({ applicationId, offerId = null, kind, amount, dueOn, cycleCode, paid = null }, transaction) {
  const challanNo = await nextChallanNo(kind, cycleCode, transaction);
  const userId = paid?.userId ?? null;
  const invoice = await createApplicantInvoice({ applicationId, kind, amount, dueOn, challanNo }, { userId }, transaction);
  const id = await insertRow('admission_fee_challans', {
    challanNo, applicationId, offerId, invoiceId: invoice?.id ?? null, kind, amount: Number(amount), dueOn: day(dueOn),
    status: paid ? 'paid' : 'unpaid', paidOn: paid ? day(paid.paidOn ?? new Date()) : null,
    paidVia: paid?.paidVia ?? null, paymentReference: paid?.reference ?? null, recordedBy: userId,
  }, transaction);
  if (paid && invoice) await recordSettledPayment({ invoiceId: invoice.id, paidOn: paid.paidOn ?? new Date(), paidVia: paid.paidVia, reference: paid.reference }, { userId }, transaction);
  return { id, challanNo, amount: Number(amount), dueOn: day(dueOn), status: paid ? 'paid' : 'unpaid', voucherNo: invoice?.voucher.challanNo ?? null };
}

const CHALLAN_COLUMNS = `c.id,c.challan_no,c.offer_id,c.kind,c.amount,c.due_on,c.status,c.paid_on,c.paid_via,c.payment_reference,c.version,c.created_at,c.invoice_id,
  (SELECT v.challan_no FROM challans v WHERE v.invoice_id=c.invoice_id AND v.status<>'void' ORDER BY v.sequence LIMIT 1) AS voucher_no`;
export const listChallans = (applicationId) => select(`SELECT ${CHALLAN_COLUMNS},u.full_name AS recorded_by_name
  FROM admission_fee_challans c LEFT JOIN users u ON u.id=c.recorded_by WHERE c.application_id=:applicationId AND c.status<>'void' ORDER BY c.id`, { applicationId }, ['amount']);

/** Public view (tracker): no recorder names; the voucher number lets the applicant print the bank voucher. */
export const publicChallans = (applicationId) => select(`SELECT c.challan_no,c.kind,c.amount,c.due_on,c.status,c.paid_on,
  (SELECT v.challan_no FROM challans v WHERE v.invoice_id=c.invoice_id AND v.status<>'void' ORDER BY v.sequence LIMIT 1) AS voucher_no
  FROM admission_fee_challans c WHERE c.application_id=:applicationId AND c.status<>'void' ORDER BY c.id`, { applicationId }, ['amount']);

/** The Admissions effects of a paid challan (AD5, AD13): fee status or offer `fee_paid`, plus a public timeline note. */
async function applyPaid(challan, { paidOn, paidVia, reference }, actor, transaction) {
  const [affected] = [await sequelize.query(`UPDATE admission_fee_challans SET status='paid',paid_on=:paidOn,paid_via=:paidVia,payment_reference=:reference,recorded_by=:userId,version=version+1 WHERE id=:id AND status='unpaid'`,
    { replacements: { id: challan.id, paidOn, paidVia, reference, userId: actor.userId ?? null }, type: QueryTypes.BULKUPDATE, transaction })];
  if (!affected) throw new AppError(409, 'INVALID_STATE', 'This challan was paid elsewhere. Reload and try again.');
  if (challan.kind === 'processing') {
    await sequelize.query("UPDATE admission_applications SET fee_status='paid',fee_reference=:reference,version=version+1 WHERE id=:applicationId", { replacements: { applicationId: challan.applicationId, reference }, transaction });
  } else {
    await sequelize.query("UPDATE admission_offers SET status='fee_paid',version=version+1 WHERE id=:offerId AND status='accepted'", { replacements: { offerId: challan.offerId }, transaction });
  }
  await insertRow('admission_application_events', {
    applicationId: challan.applicationId, fromStatus: null, toStatus: null, actorUserId: actor.userId ?? null, isPublic: 1,
    note: `${challan.kind === 'processing' ? 'Processing fee' : 'Admission fee'} received — challan ${challan.challanNo} (${paidVia}, ref ${reference}).`,
  }, transaction);
}

/** AD5: one-way mark-paid at the Admissions office; also records the verified Finance payment (F19). */
export async function payChallan(id, { paidOn, paidVia, reference }, actor) {
  const challan = await selectOne(`SELECT c.*,a.status AS application_status FROM admission_fee_challans c JOIN admission_applications a ON a.id=c.application_id WHERE c.id=:id`, { id });
  if (!challan) throw notFound('Challan not found');
  if (challan.status !== 'unpaid') throw new AppError(409, 'INVALID_STATE', `Challan ${challan.challanNo} is already ${challan.status}.`);
  if (new Date(paidOn) > new Date()) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'paidOn', message: 'The payment date cannot be in the future' }]);
  if (challan.kind === 'admission') {
    const offer = await selectOne('SELECT id,status FROM admission_offers WHERE id=:offerId', { offerId: challan.offerId });
    if (!offer || !['accepted', 'issued'].includes(offer.status)) throw new AppError(409, 'INVALID_STATE', 'The admission fee can only be recorded on a live offer.');
  }
  if (challan.invoiceId) {
    const pending = await selectOne("SELECT p.receipt_no FROM payments p JOIN payment_allocations pa ON pa.payment_id=p.id WHERE pa.invoice_id=:invoiceId AND p.status='pending_verification' LIMIT 1", { invoiceId: challan.invoiceId });
    if (pending) throw new AppError(409, 'INVALID_STATE', `Finance has payment ${pending.receiptNo} waiting for verification on this challan.`);
  }
  await sequelize.transaction(async (transaction) => {
    await applyPaid(challan, { paidOn, paidVia, reference }, actor, transaction);
    if (challan.invoiceId) await recordSettledPayment({ invoiceId: challan.invoiceId, paidOn, paidVia, reference }, actor, transaction);
  });
  await audit({ userId: actor.userId, action: 'pay', entityType: 'admission_fee_challan', entityId: id, before: { status: 'unpaid' }, after: { status: 'paid', paidOn, paidVia, reference }, context: actor.context });
  return selectOne('SELECT id,challan_no,kind,amount,due_on,status,paid_on,paid_via,payment_reference,version FROM admission_fee_challans WHERE id=:id', { id }, ['amount']);
}

/** F19: Finance verified a payment that cleared an applicant invoice → settle the linked challan (inside Finance's transaction). */
export async function settleChallanFromFinance(invoiceId, details, actor, transaction) {
  const [challan] = await rows('SELECT id,challan_no AS challanNo,application_id AS applicationId,offer_id AS offerId,kind,status FROM admission_fee_challans WHERE invoice_id=:invoiceId', { invoiceId }, transaction);
  if (!challan || challan.status !== 'unpaid') return false;
  await applyPaid(challan, details, actor, transaction);
  return true;
}
