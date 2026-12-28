import { AppError, notFound } from '../../shared/errors/AppError.js';
import { pakistanToday } from '../../shared/lib/day.js';
import { audit } from '../identity/auth.service.js';
import { newToken, sha256 } from '../identity/crypto.js';
import { notify } from '../comms/index.js';
import { exec, insertRow, invalid, one, transaction } from '../teaching/shared.js';

/** Job offers answered by the candidate through a private link — docs/13 §11.0 rule HR22. */

const conflict = (message) => new AppError(409, 'VALIDATION_FAILED', message);
const day = (value) => String(value).slice(0, 10);

/** Makes the link and answers its token once; an earlier open link stops working. */
export async function createOfferLink(applicationId, { replyBy }, actor) {
  const token = newToken();
  await transaction(async (tx) => {
    const application = await one('SELECT id, stage, offered_salary, offered_joining_date FROM candidate_applications WHERE id = :applicationId FOR UPDATE', { applicationId }, tx);
    if (!application) throw notFound('Application not found');
    if (application.stage !== 'offered') throw conflict('Move the candidate to Offered first.');
    if (await one("SELECT id FROM job_offers WHERE candidate_application_id = :applicationId AND status = 'accepted'", { applicationId }, tx)) throw conflict('The candidate has already accepted this offer.');
    if (replyBy < pakistanToday()) throw invalid('replyBy', 'Choose today or a later date.');
    if (replyBy > day(application.offeredJoiningDate)) throw invalid('replyBy', 'The answer must come before the joining date.');
    await exec("UPDATE job_offers SET status = 'withdrawn' WHERE candidate_application_id = :applicationId AND status = 'open'", { applicationId }, tx);
    await insertRow('job_offers', { candidateApplicationId: applicationId, tokenHash: sha256(token), salary: application.offeredSalary, joiningDate: day(application.offeredJoiningDate), replyBy, createdBy: actor.userId }, tx);
  });
  await audit({ userId: actor.userId, action: 'offer_link', entityType: 'candidate_application', entityId: applicationId, after: { replyBy }, context: actor.context });
  return { path: `/careers/offers/${token}`, replyBy };
}

const OFFER_SQL = `SELECT o.id, o.candidate_application_id, o.salary, o.joining_date, o.reply_by, o.status, o.decided_at, o.created_by, a.stage, a.vacancy_id, c.full_name, v.title, v.employment_type,
    d.name AS department_name, g.title AS designation_title
  FROM job_offers o JOIN candidate_applications a ON a.id = o.candidate_application_id JOIN candidates c ON c.id = a.candidate_id JOIN vacancies v ON v.id = a.vacancy_id
  LEFT JOIN departments d ON d.id = v.department_id LEFT JOIN designations g ON g.id = v.designation_id WHERE o.token_hash = :hash`;

/** What the candidate may still do: `open`, `accepted`, `declined`, `expired` or `closed`. */
export function offerState({ status, stage, replyBy }, today = pakistanToday()) {
  if (status === 'declined' || (status === 'accepted' && stage !== 'rejected')) return status;
  if (status !== 'open' || stage !== 'offered') return 'closed';
  return day(replyBy) < today ? 'expired' : 'open';
}

const publicOffer = (row) => {
  const state = offerState(row);
  const head = { state, title: row.title, fullName: row.fullName };
  return state === 'closed' ? head : { ...head, departmentName: row.departmentName, designationTitle: row.designationTitle, employmentType: row.employmentType,
    salary: Number(row.salary), joiningDate: day(row.joiningDate), replyBy: day(row.replyBy), decidedAt: row.decidedAt };
};

async function byToken(token, tx) {
  const row = await one(OFFER_SQL, { hash: sha256(token) }, tx);
  if (!row) throw notFound('This offer link is not valid. Ask the HR office for a new one.');
  return row;
}

export const viewOffer = async (token) => publicOffer(await byToken(token));

export async function answerOffer(token, { decision, reason }, context) {
  if (decision === 'declined' && !reason) throw invalid('reason', 'Tell us the reason in a few words.');
  const offer = await transaction(async (tx) => {
    const found = await byToken(token, tx);
    // Same order as a move by the office: the application is locked first, then read again.
    await one('SELECT id FROM candidate_applications WHERE id = :id FOR UPDATE', { id: found.candidateApplicationId }, tx);
    const row = await one(`${OFFER_SQL} FOR UPDATE`, { hash: sha256(token) }, tx);
    const state = offerState(row);
    if (state === 'expired') throw conflict('The reply date has passed. Ask the HR office for a new link.');
    if (state === 'closed') throw conflict('This offer is no longer open.');
    if (state !== 'open') throw conflict(`This offer was already ${state}.`);
    await exec('UPDATE job_offers SET status = :decision, decline_reason = :reason, decided_at = NOW(3) WHERE id = :id', { id: row.id, decision, reason: decision === 'declined' ? reason : null }, tx);
    if (decision === 'declined') {
      await exec("UPDATE candidate_applications SET stage = 'rejected', rejection_reason = :reason, version = version + 1 WHERE id = :id", { id: row.candidateApplicationId, reason: `Offer declined: ${reason}`.slice(0, 500) }, tx);
    }
    if (row.createdBy) await notify([row.createdBy], { portal: 'admin', category: 'hr', title: `${row.fullName} ${decision} the offer`, body: row.title, link: `/admin/hr/recruitment?vacancy=${row.vacancyId}` }, tx);
    return row;
  });
  await audit({ userId: null, action: `offer_${decision}`, entityType: 'candidate_application', entityId: offer.candidateApplicationId, context });
  return viewOffer(token);
}
