import { QueryTypes } from 'sequelize';
import { sequelize } from './connection.js';

async function main(): Promise<void> {
  try {
    const database = await sequelize.query<{ databaseName: string | null }>(
      'SELECT DATABASE() AS databaseName',
      { type: QueryTypes.SELECT },
    );
    const requisition = await sequelize.query(
      `SELECT id, requisition_number AS requisitionNumber, status, requested_positions AS requestedPositions,
              position_id AS positionId, application_closing_date AS closingDate
       FROM hr_requisitions WHERE requisition_number='REQ-2026-1124-533378-001'`,
      { type: QueryTypes.SELECT },
    );
    const vacancy = await sequelize.query(
      `SELECT id, requisition_id AS requisitionId, slug, public_title AS publicTitle,
              status, opening_date AS openingDate, closing_date AS closingDate
       FROM hr_vacancies WHERE requisition_id=(SELECT id FROM hr_requisitions WHERE requisition_number='REQ-2026-1124-533378-001')`,
      { type: QueryTypes.SELECT },
    );
    const candidate = await sequelize.query(
      `SELECT id, requisition_id AS requisitionId, application_number AS applicationNumber,
              status, eligibility_result AS eligibilityResult, hired_employee_id AS hiredEmployeeId
       FROM hr_candidates WHERE email='persistent-recruitment-candidate@example.invalid'`,
      { type: QueryTypes.SELECT },
    );
    const rounds = await sequelize.query(
      `SELECT r.id, r.round_no AS roundNo, r.round_type AS roundType, r.status,
              COUNT(s.id) AS scoreCount
       FROM hr_interview_rounds r
       LEFT JOIN hr_interview_scores s ON s.round_id=r.id
       WHERE r.candidate_id=(SELECT id FROM hr_candidates WHERE email='persistent-recruitment-candidate@example.invalid')
       GROUP BY r.id
       ORDER BY r.round_no`,
      { type: QueryTypes.SELECT },
    );
    const selection = await sequelize.query(
      `SELECT decision, board_members AS boardMembers, rationale
       FROM hr_candidate_selection_decisions
       WHERE candidate_id=(SELECT id FROM hr_candidates WHERE email='persistent-recruitment-candidate@example.invalid')`,
      { type: QueryTypes.SELECT },
    );
    const offers = await sequelize.query(
      `SELECT id, candidate_id AS candidateId, status, start_date AS startDate,
              expires_on AS expiresOn, proposed_salary AS proposedSalary
       FROM hr_offers
       WHERE candidate_id=(SELECT id FROM hr_candidates WHERE email='persistent-recruitment-candidate@example.invalid')
       ORDER BY id DESC`,
      { type: QueryTypes.SELECT },
    );
    const onboardingTasks = await sequelize.query(
      `SELECT id, candidate_id AS candidateId, employee_id AS employeeId, task, owner_role AS ownerRole,
              due_date AS dueDate, is_required AS isRequired, status
       FROM hr_onboarding_tasks
       WHERE candidate_id=(SELECT id FROM hr_candidates WHERE email='persistent-recruitment-candidate@example.invalid')
       ORDER BY id`,
      { type: QueryTypes.SELECT },
    );
    console.log(JSON.stringify({ database, requisition, vacancy, candidate, rounds, selection, offers, onboardingTasks }, null, 2));
  } finally {
    await sequelize.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
