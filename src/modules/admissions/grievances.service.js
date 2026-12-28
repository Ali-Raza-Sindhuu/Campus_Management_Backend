import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/** Applicant complaints — docs/13 §7.0 AD15 (A-312). The applicant writes them on the public tracking page or at the counter. */
export const GRIEVANCE_CATEGORIES = ['eligibility', 'documents', 'fee', 'test', 'interview', 'merit', 'offer', 'other'];
const MAX_OPEN = 3;

export const listGrievances = ({ status } = {}) => select(`SELECT g.id, g.application_id, g.category, g.description, g.status, g.response, g.internal_note, g.resolved_by, g.resolved_at, g.version, g.created_at, a.application_no,
    COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName')), 'Applicant') AS applicant_name
  FROM admission_grievances g JOIN admission_applications a ON a.id = g.application_id ${status ? 'WHERE g.status = :status' : ''} ORDER BY FIELD(g.status, 'open', 'in_review', 'resolved'), g.created_at`, { status });

/** What the applicant sees: never the internal note or who answered (AD14). */
export const publicGrievances = (applicationId) => select('SELECT category, description, status, response, created_at, resolved_at FROM admission_grievances WHERE application_id = :applicationId ORDER BY created_at DESC, id DESC', { applicationId });

/** Also used by the applicant portal. */
export async function create(application, { category, description }, actor) {
  const id = await sequelize.transaction(async (transaction) => {
    await sequelize.query('SELECT id FROM admission_applications WHERE id = :id FOR UPDATE', { replacements: { id: application.id }, transaction });
    const [{ total }] = await sequelize.query("SELECT COUNT(*) AS total FROM admission_grievances WHERE application_id = :id AND status <> 'resolved'", { replacements: { id: application.id }, type: QueryTypes.SELECT, transaction });
    if (Number(total) >= MAX_OPEN) throw new AppError(409, 'TOO_MANY_OPEN', `${MAX_OPEN} complaints of this application are still open. Please wait for the answers.`);
    return insertRow('admission_grievances', { applicationId: application.id, category, description, status: 'open' }, transaction);
  });
  await audit({ userId: actor.userId, realm: actor.userId ? 'member' : 'applicant', action: 'create', entityType: 'admission_grievance', entityId: id, after: { applicationId: application.id, category }, context: actor.context });
  return id;
}

export async function raisePublicGrievance({ applicationNo, cnic, ...input }, context) {
  const application = await selectOne("SELECT id FROM admission_applications WHERE application_no = :applicationNo AND JSON_UNQUOTE(JSON_EXTRACT(personal, '$.cnic')) = :cnic", { applicationNo, cnic });
  if (!application) throw notFound('No application matches this application number and CNIC.');
  await create(application, input, { userId: null, context });
  return publicGrievances(application.id);
}
export async function recordGrievance({ applicationNo, ...input }, actor) {
  const application = await selectOne('SELECT id FROM admission_applications WHERE application_no = :applicationNo', { applicationNo });
  if (!application) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'applicationNo', message: 'No application has this number' }]);
  await create(application, input, actor);
  return listGrievances();
}

export async function respondGrievance(id, { response, internalNote, resolve, version }, actor) {
  const grievance = await selectOne('SELECT id, status, version, response FROM admission_grievances WHERE id = :id', { id });
  if (!grievance) throw notFound('Grievance not found');
  if (resolve && !(response ?? '').trim()) throw new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path: 'response', message: 'Write an answer for the applicant first' }]);
  const status = resolve ? 'resolved' : 'in_review';
  const affected = await sequelize.query('UPDATE admission_grievances SET response = :response, internal_note = :internalNote, status = :status, resolved_by = :userId, resolved_at = :resolvedAt, version = version + 1 WHERE id = :id AND version = :version',
    { replacements: { id, version, response: response || null, internalNote: internalNote || null, status, userId: resolve ? actor.userId : null, resolvedAt: resolve ? new Date() : null }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This grievance changed elsewhere. Reload and try again.');
  await audit({ userId: actor.userId, action: resolve ? 'resolve' : 'respond', entityType: 'admission_grievance', entityId: id, before: { status: grievance.status }, after: { status, response, internalNote }, context: actor.context });
  return listGrievances();
}
