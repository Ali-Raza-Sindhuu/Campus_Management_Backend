import { sequelize } from '../../db/connection.js';
import { audit } from '../identity/index.js';
import { exec, fail, insertRow, notFound, one, rows } from './shared.js';

/** Final projects and theses — docs/13 §8.0 ST20 (A-413). Supervisors and students read them in their own portals. */

const RUNNING = "('proposed', 'active')";
const PROJECT = `SELECT v.id, v.student_id, v.title, v.status, v.supervisor_employee_id AS supervisor_id, v.co_supervisor_employee_id AS co_supervisor_id, v.created_at, s.full_name, s.registration_no, p.code AS program_code, b.code AS batch_code,
    m.full_name AS supervisor_name, c.full_name AS co_supervisor_name
  FROM thesis_supervisions v JOIN students s ON s.id = v.student_id JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id JOIN employees m ON m.id = v.supervisor_employee_id LEFT JOIN employees c ON c.id = v.co_supervisor_employee_id`;
const field = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);

export const listProjects = ({ status, search } = {}) => rows(`${PROJECT} WHERE (:status IS NULL OR v.status = :status) AND (:search IS NULL OR s.full_name LIKE :pattern OR s.registration_no LIKE :pattern OR v.title LIKE :pattern OR m.full_name LIKE :pattern)
  ORDER BY FIELD(v.status, 'proposed', 'active', 'completed', 'cancelled'), v.id DESC LIMIT 500`, { status: status ?? null, search: search || null, pattern: `%${search ?? ''}%` });

/** Active teachers with the number of projects they already supervise. */
export const supervisors = () => rows(`SELECT e.id, e.full_name, d.code AS department_code, (SELECT COUNT(*) FROM thesis_supervisions v WHERE v.supervisor_employee_id = e.id AND v.status IN ${RUNNING}) AS running
  FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.is_faculty = 1 AND e.status = 'active' ORDER BY e.full_name`, {}, undefined, ['running']);

async function checkSupervisors({ supervisorId, coSupervisorId }, transaction) {
  if (coSupervisorId && Number(coSupervisorId) === Number(supervisorId)) throw field('coSupervisorId', 'Choose a different person from the main supervisor');
  for (const [path, id] of [['supervisorId', supervisorId], ['coSupervisorId', coSupervisorId]]) {
    if (id && !await one("SELECT id FROM employees WHERE id = :id AND is_faculty = 1 AND status = 'active'", { id }, transaction)) throw field(path, 'Choose an active teacher');
  }
}
const locked = async (id, transaction) => {
  const project = await one('SELECT id, student_id, title, status, supervisor_employee_id, co_supervisor_employee_id FROM thesis_supervisions WHERE id = :id FOR UPDATE', { id }, transaction);
  if (!project) throw notFound('Project');
  return project;
};

export async function createProject(input, actor) {
  const id = await sequelize.transaction(async (transaction) => {
    const student = await one('SELECT id, status FROM students WHERE id = :id FOR UPDATE', { id: input.studentId }, transaction);
    if (!student) throw notFound('Student');
    if (student.status !== 'active') throw field('studentId', 'Only an active student can start a project');
    if (await one(`SELECT id FROM thesis_supervisions WHERE student_id = :id AND status IN ${RUNNING} LIMIT 1`, { id: input.studentId }, transaction)) throw fail(409, 'PROJECT_RUNNING', 'This student already has a running project.');
    await checkSupervisors(input, transaction);
    return insertRow('thesis_supervisions', { studentId: input.studentId, supervisorEmployeeId: input.supervisorId, coSupervisorEmployeeId: input.coSupervisorId ?? null, title: input.title, status: 'proposed' }, transaction);
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'final_project', entityId: id, after: input, context: actor.context });
  return one(`${PROJECT} WHERE v.id = :id`, { id });
}

export async function updateProject(id, input, actor) {
  const before = await sequelize.transaction(async (transaction) => {
    const project = await locked(id, transaction);
    if (!['proposed', 'active'].includes(project.status)) throw fail(409, 'INVALID_STATE', `A ${project.status} project cannot be changed.`);
    await checkSupervisors(input, transaction);
    await exec('UPDATE thesis_supervisions SET title = :title, supervisor_employee_id = :supervisorId, co_supervisor_employee_id = :coSupervisorId WHERE id = :id', { id, title: input.title, supervisorId: input.supervisorId, coSupervisorId: input.coSupervisorId ?? null }, transaction);
    return project;
  });
  await audit({ userId: actor.userId, action: 'update', entityType: 'final_project', entityId: id, before, after: input, context: actor.context });
  return one(`${PROJECT} WHERE v.id = :id`, { id });
}

const MOVES = { approve: [['proposed'], 'active'], complete: [['active'], 'completed'], cancel: [['proposed', 'active'], 'cancelled'] };
export async function moveProject(id, action, actor) {
  const [from, status] = MOVES[action];
  const before = await sequelize.transaction(async (transaction) => {
    const project = await locked(id, transaction);
    if (!from.includes(project.status)) throw fail(409, 'INVALID_STATE', `This project is ${project.status}.`);
    await exec('UPDATE thesis_supervisions SET status = :status WHERE id = :id', { id, status }, transaction);
    return project;
  });
  await audit({ userId: actor.userId, action, entityType: 'final_project', entityId: id, before: { status: before.status }, after: { status }, context: actor.context });
  return one(`${PROJECT} WHERE v.id = :id`, { id });
}

/** The student's own project: the running one, else the last finished one. */
export const ownProject = (userId) => one(`SELECT v.title, v.status, m.full_name AS supervisor_name, u.email AS supervisor_email, c.full_name AS co_supervisor_name FROM thesis_supervisions v JOIN students s ON s.id = v.student_id JOIN employees m ON m.id = v.supervisor_employee_id
  LEFT JOIN users u ON u.id = m.user_id LEFT JOIN employees c ON c.id = v.co_supervisor_employee_id WHERE s.user_id = :userId AND v.status <> 'cancelled' ORDER BY v.status = 'completed', v.id DESC LIMIT 1`, { userId });
