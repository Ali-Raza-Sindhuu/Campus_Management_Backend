import { QueryTypes } from 'sequelize';
import { insert } from './helpers.js';

/**
 * Development demo data for admission rules v2.9 (docs/13 §7.0 AD4, AD11, AD10):
 * the open cycle's admission fee, a processing-fee challan for every demo application (paid where the demo marked
 * the fee paid), an admission challan for every demo offer, and the seat-ledger fix (a confirmed seat is one row).
 * Idempotent: it only fills what is missing.
 */
export const productionSafe = false;

const sql = (sequelize, query, replacements = {}) => sequelize.query(query, { replacements, type: QueryTypes.SELECT });
const exec = (sequelize, query, replacements = {}) => sequelize.query(query, { replacements });
const BANKS = ['HBL Model Town', 'Meezan Bank Gulberg', 'UBL Johar Town', 'Bank Alfalah Mall Road', 'MCB Garden Town'];
const day = (value) => new Date(value).toISOString().slice(0, 10);

export async function run(sequelize) {
  await exec(sequelize, "UPDATE admission_cycles SET admission_fee = 25000 WHERE admission_fee = 0 AND status IN ('draft','open')");

  const applications = await sql(sequelize, `SELECT a.id, a.channel, a.fee_status, a.fee_reference, a.submitted_at, a.recorded_by, c.code, c.application_fee, c.closes_at
    FROM admission_applications a JOIN admission_cycles c ON c.id = a.cycle_id
    WHERE NOT EXISTS (SELECT 1 FROM admission_fee_challans f WHERE f.application_id = a.id AND f.kind = 'processing') ORDER BY a.id`);
  for (const [index, app] of applications.entries()) {
    const [{ total }] = await sql(sequelize, 'SELECT COUNT(*) AS total FROM admission_fee_challans WHERE challan_no LIKE :like', { like: `PF-${app.code}-%` });
    const paid = app.fee_status === 'paid';
    const counter = paid && app.channel === 'walk_in';
    await insert(sequelize, 'admission_fee_challans', {
      challanNo: `PF-${app.code}-${String(Number(total) + 1).padStart(5, '0')}`, applicationId: app.id, kind: 'processing',
      amount: app.application_fee, dueOn: day(app.closes_at), status: paid ? 'paid' : 'unpaid',
      paidOn: paid ? day(new Date(new Date(app.submitted_at).getTime() + (counter ? 0 : 86400000))) : null,
      paidVia: paid ? (counter ? 'counter' : BANKS[index % BANKS.length]) : null,
      paymentReference: paid ? (app.fee_reference ?? `TRX-${app.code}-${1000 + app.id}`) : null, recordedBy: paid ? app.recorded_by : null,
    });
  }

  const offers = await sql(sequelize, `SELECT o.id, o.application_id, o.status, o.expires_at, c.code, c.admission_fee FROM admission_offers o
    JOIN admission_applications a ON a.id = o.application_id JOIN admission_cycles c ON c.id = a.cycle_id
    WHERE NOT EXISTS (SELECT 1 FROM admission_fee_challans f WHERE f.offer_id = o.id) ORDER BY o.id`);
  for (const [index, offer] of offers.entries()) {
    const [{ total }] = await sql(sequelize, 'SELECT COUNT(*) AS total FROM admission_fee_challans WHERE challan_no LIKE :like', { like: `AF-${offer.code}-%` });
    const paid = ['fee_paid', 'enrolled'].includes(offer.status);
    const live = ['issued', 'accepted'].includes(offer.status);
    await insert(sequelize, 'admission_fee_challans', {
      challanNo: `AF-${offer.code}-${String(Number(total) + 1).padStart(5, '0')}`, applicationId: offer.application_id, offerId: offer.id, kind: 'admission',
      amount: offer.admission_fee || 25000, dueOn: day(offer.expires_at), status: paid ? 'paid' : live ? 'unpaid' : 'void',
      paidOn: paid ? day(offer.expires_at < new Date() ? offer.expires_at : new Date()) : null, paidVia: paid ? BANKS[(index + 2) % BANKS.length] : null,
      paymentReference: paid ? `AF-TRX-${offer.code}-${2000 + offer.id}` : null,
    });
  }

  // A confirmed seat was recorded as hold + confirm by older builds; keep the single confirm row.
  await exec(sequelize, `DELETE h FROM admission_seat_ledger h JOIN admission_seat_ledger c ON c.offer_id = h.offer_id AND c.movement = 'confirm' WHERE h.movement = 'hold'`);
}
