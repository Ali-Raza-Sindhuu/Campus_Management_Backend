import { pakistanToday } from '../../shared/lib/day.js';
import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/auth.service.js';
import { createEmployee, getEmployee } from './people.service.js';

/** Hiring sub-part of HR — vacancies and the candidate pipeline, docs/13 §11.0 rule HR16. */

export const STAGES = ['applied', 'shortlisted', 'interview', 'selected', 'offered', 'hired'];
const conflict = (message) => new AppError(409, 'VALIDATION_FAILED', message);
const invalid = (field, message) => new AppError(422, 'VALIDATION_FAILED', message, [{ path: field, message }]);

const VACANCY_SQL = `SELECT v.id, v.slug, v.title, v.department_id, v.designation_id, v.employment_type, v.positions, v.summary, v.description,
    v.requirements, v.closes_on, v.status, v.published_at, v.version, d.name AS department_name, g.title AS designation_title, g.bps_grade,
    (SELECT COUNT(*) FROM candidate_applications a WHERE a.vacancy_id = v.id) AS applicants,
    (SELECT COUNT(*) FROM candidate_applications a WHERE a.vacancy_id = v.id AND a.stage = 'hired') AS hired
  FROM vacancies v LEFT JOIN departments d ON d.id = v.department_id LEFT JOIN designations g ON g.id = v.designation_id`;

export async function listVacancies() {
  const rows = await select(`${VACANCY_SQL} ORDER BY FIELD(v.status, 'published', 'draft', 'closed'), v.closes_on DESC`);
  return rows.map((row) => ({ ...row, requirements: json(row.requirements, []) }));
}

async function vacancy(id) {
  const row = await selectOne(`${VACANCY_SQL} WHERE v.id = :id`, { id });
  if (!row) throw notFound('Vacancy not found');
  return { ...row, requirements: json(row.requirements, []) };
}

export async function saveVacancy(input, actor, id = null) {
  const [department, designation] = await Promise.all([
    selectOne("SELECT id FROM departments WHERE id = :departmentId AND deleted_at IS NULL AND status = 'active'", input),
    selectOne("SELECT id FROM designations WHERE id = :designationId AND status = 'active'", input),
  ]);
  if (!department) throw invalid('departmentId', 'Choose an active department.');
  if (!designation) throw invalid('designationId', 'Choose an active designation.');
  const values = { ...input, summary: input.summary ?? null, requirements: JSON.stringify(input.requirements ?? []) };
  if (id) {
    const before = await vacancy(id);
    if (before.status === 'closed') throw conflict('A closed vacancy cannot be edited.');
    if (input.positions < Number(before.hired)) throw conflict(`${before.hired} people are already hired against this vacancy.`);
    await sequelize.query(`UPDATE vacancies SET title = :title, department_id = :departmentId, designation_id = :designationId, employment_type = :employmentType,
      positions = :positions, summary = :summary, description = :description, requirements = :requirements, closes_on = :closesOn, version = version + 1 WHERE id = :id`,
    { replacements: { ...values, id }, type: QueryTypes.UPDATE });
  } else {
    const slug = `${input.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 130)}-${Date.now().toString(36)}`;
    [id] = await sequelize.query(`INSERT INTO vacancies (slug, title, department_id, designation_id, employment_type, positions, summary, description, requirements, closes_on, is_public, status)
      VALUES (:slug, :title, :departmentId, :designationId, :employmentType, :positions, :summary, :description, :requirements, :closesOn, 0, 'draft')`,
    { replacements: { ...values, slug }, type: QueryTypes.INSERT });
  }
  await audit({ userId: actor.userId, action: 'save', entityType: 'vacancy', entityId: id, after: { title: input.title, positions: input.positions }, context: actor.context });
  return vacancy(id);
}

export async function setVacancyStatus(id, status, actor) {
  const before = await vacancy(id);
  if (status === 'published') {
    if (before.status === 'closed') throw conflict('A closed vacancy cannot be re-published; create a new one.');
    if (String(before.closesOn).slice(0, 10) < pakistanToday()) throw conflict('Move the closing date into the future before publishing.');
  }
  await sequelize.query(`UPDATE vacancies SET status = :status, is_public = IF(:status = 'published', 1, 0),
    published_at = IF(:status = 'published', COALESCE(published_at, NOW(3)), published_at), version = version + 1 WHERE id = :id`,
  { replacements: { id, status }, type: QueryTypes.UPDATE });
  await audit({ userId: actor.userId, action: 'status_change', entityType: 'vacancy', entityId: id, before: { status: before.status }, after: { status }, context: actor.context });
  return vacancy(id);
}

export async function vacancyPipeline(id) {
  const [row, applications] = await Promise.all([
    vacancy(id),
    select(`SELECT a.id, a.reference_no, a.stage, a.cover_letter, a.interview_at, a.panel_score, a.panel_remarks, a.offered_salary, a.offered_joining_date,
        a.rejection_reason, a.employee_id, a.version, a.created_at, a.updated_at, c.full_name, c.email, c.phone, c.cnic, c.highest_qualification,
        c.experience_years, c.cv_file_id, DATEDIFF(CURDATE(), DATE(a.updated_at)) AS days_in_stage, o.status AS offer_status, o.reply_by AS offer_reply_by, o.decided_at AS offer_decided_at
      FROM candidate_applications a JOIN candidates c ON c.id = a.candidate_id
      LEFT JOIN job_offers o ON o.id = (SELECT MAX(x.id) FROM job_offers x WHERE x.candidate_application_id = a.id) WHERE a.vacancy_id = :id ORDER BY a.panel_score DESC, a.created_at`, { id }),
  ]);
  return { vacancy: row, stages: STAGES, applications };
}

/**
 * HR16 — forward-only moves with the facts each stage needs. `rejected` is allowed from any stage before `hired`.
 * Hiring is done by hireCandidate (it creates the employee).
 */
export async function moveApplication(id, input, actor) {
  const application = await selectOne('SELECT a.*, v.status AS vacancy_status FROM candidate_applications a JOIN vacancies v ON v.id = a.vacancy_id WHERE a.id = :id', { id });
  if (!application) throw notFound('Application not found');
  if (Number(application.version) !== Number(input.version)) throw new AppError(409, 'VERSION_CONFLICT', 'This application changed. Reload and try again.');
  if (['hired', 'rejected'].includes(application.stage)) throw conflict(`This application is already ${application.stage}.`);
  const target = input.stage;
  const set = { stage: target };
  if (target === 'rejected') {
    if (!input.reason?.trim()) throw invalid('reason', 'Give a reason for rejecting.');
    set.rejectionReason = input.reason.trim();
  } else {
    const from = STAGES.indexOf(application.stage);
    const to = STAGES.indexOf(target);
    if (target === 'hired') throw conflict('Use Hire to create the employee record.');
    if (to !== from + 1) throw conflict(`Move to "${STAGES[from + 1]}" next; stages cannot be skipped or reversed.`);
    if (target === 'interview') {
      if (!input.interviewAt) throw invalid('interviewAt', 'Set the interview date and time.');
      set.interviewAt = input.interviewAt.replace('T', ' ').slice(0, 19);
    }
    if (target === 'selected') {
      if (input.panelScore === undefined || input.panelScore === null) throw invalid('panelScore', 'Enter the panel score (0–10).');
      set.panelScore = input.panelScore; set.panelRemarks = input.panelRemarks ?? null;
    }
    if (target === 'offered') {
      if (!input.offeredSalary) throw invalid('offeredSalary', 'Enter the offered monthly salary.');
      if (!input.offeredJoiningDate) throw invalid('offeredJoiningDate', 'Enter the joining date.');
      set.offeredSalary = input.offeredSalary; set.offeredJoiningDate = input.offeredJoiningDate;
    }
  }
  const columns = { stage: 'stage', rejectionReason: 'rejection_reason', interviewAt: 'interview_at', panelScore: 'panel_score', panelRemarks: 'panel_remarks', offeredSalary: 'offered_salary', offeredJoiningDate: 'offered_joining_date' };
  const assignments = Object.keys(set).map((key) => `${columns[key]} = :${key}`).join(', ');
  const [, affected] = await sequelize.query(`UPDATE candidate_applications SET ${assignments}, version = version + 1 WHERE id = :id AND version = :version`,
    { replacements: { ...set, id, version: input.version }, type: QueryTypes.UPDATE });
  if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This application changed. Reload and try again.');
  await audit({ userId: actor.userId, action: 'stage_change', entityType: 'candidate_application', entityId: id, before: { stage: application.stage }, after: set, context: actor.context });
  return vacancyPipeline(application.vacancyId);
}

/** HR16 — Hire: offered → hired, creates the employee (onboarding), closes the vacancy when its posts are filled. */
export async function hireCandidate(id, input, actor) {
  const application = await selectOne(`SELECT a.*, c.full_name, c.email, c.phone, c.cnic, c.highest_qualification, v.positions, v.department_id, v.designation_id,
      v.employment_type AS vacancy_type, v.title AS vacancy_title, (SELECT COUNT(*) FROM candidate_applications x WHERE x.vacancy_id = a.vacancy_id AND x.stage = 'hired') AS hired
    FROM candidate_applications a JOIN candidates c ON c.id = a.candidate_id JOIN vacancies v ON v.id = a.vacancy_id WHERE a.id = :id`, { id });
  if (!application) throw notFound('Application not found');
  if (application.stage !== 'offered') throw conflict('Only a candidate who has been offered the post can be hired.');
  if (Number(application.hired) >= Number(application.positions)) throw conflict(`All ${plural(application.positions, 'post')} of this vacancy are already filled.`);
  const employmentType = ['permanent', 'contract', 'visiting', 'tenure_track', 'daily_wage'].includes(application.vacancyType) ? application.vacancyType : 'contract';
  const employeeId = await sequelize.transaction(async (transaction) => {
    const [, affected] = await sequelize.query("UPDATE candidate_applications SET stage = 'hired', version = version + 1 WHERE id = :id AND stage = 'offered' AND version = :version",
      { replacements: { id, version: input.version }, transaction, type: QueryTypes.UPDATE });
    if (!affected) throw new AppError(409, 'VERSION_CONFLICT', 'This application changed. Reload and try again.');
    const created = await createEmployee({
      fullName: application.fullName, fatherName: input.fatherName, cnic: application.cnic, dob: input.dob, gender: input.gender,
      phone: application.phone, personalEmail: application.email, departmentId: application.departmentId, designationId: application.designationId,
      employmentType, joiningDate: String(application.offeredJoiningDate).slice(0, 10), payScaleId: input.payScaleId ?? null, payStage: input.payStage ?? 0,
      qualifications: application.highestQualification ? [{ degree: application.highestQualification, institution: input.institution ?? 'As stated on CV', hecAttested: false }] : [],
    }, actor, transaction);
    await sequelize.query('UPDATE candidate_applications SET employee_id = :employeeId WHERE id = :id', { replacements: { employeeId: created.id, id }, transaction, type: QueryTypes.UPDATE });
    if (Number(application.hired) + 1 >= Number(application.positions)) {
      await sequelize.query("UPDATE vacancies SET status = 'closed', is_public = 0, version = version + 1 WHERE id = :vacancyId", { replacements: application, transaction, type: QueryTypes.UPDATE });
    }
    return created.id;
  });
  await audit({ userId: actor.userId, action: 'hire', entityType: 'candidate_application', entityId: id, after: { employeeId }, context: actor.context });
  return getEmployee(employeeId);
}
