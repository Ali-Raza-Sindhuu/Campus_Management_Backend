import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/**
 * Admission fee challans — docs/13 §7.0 AD4, AD5, AD11, AD13.
 * Stand-in for Finance invoices (payer_type 'applicant') until the Finance module is signed off.
 * `processing` (PF-) on submission, `admission` (AF-) when an offer is issued.
 */
const PREFIX = { processing: 'PF', admission: 'AF' };
const day = (value) => new Date(value).toISOString().slice(0, 10);
const rows = (sql, replacements, transaction) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT, transaction });

async function nextChallanNo(kind, cycleCode, transaction) {
  const prefix = `${PREFIX[kind]}-${cycleCode}-`;
  const [{ total }] = await rows('SELECT COUNT(*) AS total FROM admission_fee_challans WHERE challan_no LIKE :like FOR UPDATE', { like: `${prefix}%` }, transaction);
  return `${prefix}${String(Number(total) + 1).padStart(5, '0')}`;
}

/** Creates a challan inside the caller's transaction. A `paid` option records a counter payment on the spot. */
export async function createChallan({ applicationId, offerId = null, kind, amount, dueOn, cycleCode, paid = null }, transaction) {
  const challanNo = await nextChallanNo(kind, cycleCode, transaction);
  const id = await insertRow('admission_fee_challans', {
    challanNo, applicationId, offerId, kind, amount: Number(amount), dueOn: day(dueOn),
    status: paid ? 'paid' : 'unpaid', paidOn: paid ? day(paid.paidOn ?? new Date()) : null,
    paidVia: paid?.paidVia ?? null, paymentReference: paid?.reference ?? null, recordedBy: paid?.userId ?? null,
  }, transaction);
  return { id, challanNo, amount: Number(amount), dueOn: day(dueOn), status: paid ? 'paid' : 'unpaid' };
}

export const listChallans = (applicationId) => select(`SELECT c.id,c.challan_no,c.offer_id,c.kind,c.amount,c.due_on,c.status,c.paid_on,c.paid_via,c.payment_reference,c.version,c.created_at,u.full_name AS recorded_by_name
  FROM admission_fee_challans c LEFT JOIN users u ON u.id=c.recorded_by WHERE c.application_id=:applicationId AND c.status<>'void' ORDER BY c.id`, { applicationId }, ['amount']);

/** Public view (tracker): no recorder names. */
export const publicChallans = (applicationId) => select(`SELECT challan_no,kind,amount,due_on,status,paid_on FROM admission_fee_challans
  WHERE application_id=:applicationId AND status<>'void' ORDER BY id`, { applicationId }, ['amount']);

/** AD5: one-way mark-paid. A processing challan pays the application fee; an admission challan moves an accepted offer to fee_paid. */
export async function payChallan(id, { paidOn, paidVia, reference }, actor) {
  const challan = await selectOne(`SELECT c.*,a.status AS application_status FROM admission_fee_challans c JOIN admission_applications a ON a.id=c.application_id WHERE c.id=:id`, { id });
  if (!challan) throw notFound('Challan not found');
  if (challan.status !== 'unpaid') throw new AppError(409, 'INVALID_STATE', `Challan ${challan.challanNo} is already ${challan.status}.`);
  if (new Date(paidOn) > new Date()) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'paidOn', message: 'The payment date cannot be in the future' }]);
  let offer = null;
  if (challan.kind === 'admission') {
    offer = await selectOne('SELECT id,status FROM admission_offers WHERE id=:offerId', { offerId: challan.offerId });
    if (!offer || !['accepted', 'issued'].includes(offer.status)) throw new AppError(409, 'INVALID_STATE', 'The admission fee can only be recorded on a live offer.');
  }
  await sequelize.transaction(async (transaction) => {
    const affected = await sequelize.query(`UPDATE admission_fee_challans SET status='paid',paid_on=:paidOn,paid_via=:paidVia,payment_reference=:reference,recorded_by=:userId,version=version+1 WHERE id=:id AND status='unpaid'`,
      { replacements: { id, paidOn, paidVia, reference, userId: actor.userId }, type: QueryTypes.BULKUPDATE, transaction });
    if (!affected) throw new AppError(409, 'INVALID_STATE', 'This challan was paid elsewhere. Reload and try again.');
    if (challan.kind === 'processing') {
      await sequelize.query("UPDATE admission_applications SET fee_status='paid',fee_reference=:reference,version=version+1 WHERE id=:applicationId", { replacements: { applicationId: challan.applicationId, reference }, transaction });
    } else if (offer.status === 'accepted') {
      await sequelize.query("UPDATE admission_offers SET status='fee_paid',version=version+1 WHERE id=:offerId", { replacements: { offerId: offer.id }, transaction });
    }
    await insertRow('admission_application_events', {
      applicationId: challan.applicationId, fromStatus: null, toStatus: null, actorUserId: actor.userId, isPublic: 1,
      note: `${challan.kind === 'processing' ? 'Processing fee' : 'Admission fee'} received — challan ${challan.challanNo} (${paidVia}, ref ${reference}).`,
    }, transaction);
  });
  await audit({ userId: actor.userId, action: 'pay', entityType: 'admission_fee_challan', entityId: id, before: { status: 'unpaid' }, after: { status: 'paid', paidOn, paidVia, reference }, context: actor.context });
  return selectOne('SELECT id,challan_no,kind,amount,due_on,status,paid_on,paid_via,payment_reference,version FROM admission_fee_challans WHERE id=:id', { id }, ['amount']);
}
