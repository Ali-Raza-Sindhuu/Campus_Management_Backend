import { select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { sequelize } from '../../db/connection.js';
import { audit } from '../identity/index.js';

/** The employee's side of the yearly appraisal — docs/13 §11.0 HR18, docs/14 T-13. */

const scoresOf = (value) => (typeof value === 'string' ? JSON.parse(value) : value) ?? [];

/** The open cycle with the own self-assessment, and the approved reviews. A review that waits for approval is only named. */
export async function ownAppraisal(employeeId) {
  const cycle = await selectOne(`SELECT c.id, c.name, c.year, c.starts_on, c.ends_on, a.status AS review_status, r.full_name AS reviewer_name FROM appraisal_cycles c LEFT JOIN appraisals a ON a.cycle_id = c.id AND a.employee_id = :employeeId
    LEFT JOIN employees r ON r.id = a.reviewer_employee_id WHERE c.status = 'open' AND CURRENT_DATE BETWEEN c.starts_on AND c.ends_on ORDER BY c.starts_on DESC LIMIT 1`, { employeeId });
  const [self, reviews] = await Promise.all([
    cycle ? selectOne('SELECT achievements, plans, support_needed, submitted_at FROM appraisal_self_assessments WHERE cycle_id = :cycleId AND employee_id = :employeeId', { cycleId: cycle.id, employeeId }) : null,
    select(`SELECT a.id, c.name AS cycle_name, c.year, a.scores, a.total_rating, a.comments, a.outcome, r.full_name AS reviewer_name FROM appraisals a JOIN appraisal_cycles c ON c.id = a.cycle_id JOIN employees r ON r.id = a.reviewer_employee_id
      WHERE a.employee_id = :employeeId AND a.status = 'approved' ORDER BY c.year DESC, a.id DESC`, { employeeId }, ['totalRating']),
  ]);
  return { cycle: cycle ? { ...cycle, canWrite: !cycle.reviewStatus } : null, self, reviews: reviews.map((row) => ({ ...row, scores: scoresOf(row.scores) })) };
}

export async function saveSelfAssessment(employeeId, input, actor) {
  const { cycle } = await ownAppraisal(employeeId);
  if (!cycle) throw new AppError(409, 'INVALID_STATE', 'No appraisal cycle is open now.');
  if (!cycle.canWrite) throw new AppError(409, 'INVALID_STATE', 'Your review is already written, so the self-assessment is closed.');
  await sequelize.query(`INSERT INTO appraisal_self_assessments (cycle_id, employee_id, achievements, plans, support_needed, submitted_at) VALUES (:cycleId, :employeeId, :achievements, :plans, :supportNeeded, UTC_TIMESTAMP(3))
    ON DUPLICATE KEY UPDATE achievements = VALUES(achievements), plans = VALUES(plans), support_needed = VALUES(support_needed), submitted_at = VALUES(submitted_at)`, { replacements: { cycleId: cycle.id, employeeId, achievements: input.achievements, plans: input.plans, supportNeeded: input.supportNeeded || null } });
  await audit({ userId: actor.userId, action: 'self_assess', entityType: 'appraisal_cycle', entityId: cycle.id, after: { employeeId }, context: actor.context });
  return ownAppraisal(employeeId);
}

/** HR18 — a cycle closes when no review waits for approval; then nothing is written in it any more. */
export async function closeCycle(id, actor) {
  const cycle = await selectOne("SELECT c.id, c.status, (SELECT COUNT(*) FROM appraisals a WHERE a.cycle_id = c.id AND a.status <> 'approved') AS waiting FROM appraisal_cycles c WHERE c.id = :id", { id }, ['waiting']);
  if (!cycle) throw notFound('Appraisal cycle not found');
  if (cycle.status !== 'open') throw new AppError(409, 'INVALID_STATE', 'This cycle is not open.');
  if (cycle.waiting) throw new AppError(409, 'INVALID_STATE', `${cycle.waiting} ${cycle.waiting === 1 ? 'review waits' : 'reviews wait'} for approval. Approve them first.`);
  await sequelize.query("UPDATE appraisal_cycles SET status = 'closed', version = version + 1 WHERE id = :id", { replacements: { id } });
  await audit({ userId: actor.userId, action: 'close', entityType: 'appraisal_cycle', entityId: id, context: actor.context });
  return { id: Number(id), status: 'closed' };
}

/** For the reviewer (A-711): the self-assessments of the open cycles. */
export const listSelfAssessments = () => select(`SELECT s.cycle_id, s.employee_id, s.achievements, s.plans, s.support_needed, s.submitted_at, e.full_name, e.employee_no, c.name AS cycle_name FROM appraisal_self_assessments s JOIN employees e ON e.id = s.employee_id JOIN appraisal_cycles c ON c.id = s.cycle_id
  WHERE c.status = 'open' ORDER BY s.submitted_at DESC`);
