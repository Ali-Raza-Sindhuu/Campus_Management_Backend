import { updateDepartment } from '../../modules/academic/structure.service.js';
import { hireCandidate, moveApplication } from '../../modules/hr/hiring.service.js';
import { updateOnboardingTask } from '../../modules/hr/employees.service.js';
import { insertRow } from '../../shared/db/query.js';
import { day, demoTools } from './demo.js';

/** Two people who have just been hired and are being onboarded (docs/13 HR4, HR16), one more aid application, a department with a history, and a marks sheet a teacher has not finished. */
export const productionSafe = false;

export async function run(sequelize) {
  const { rows, one, actor, part } = demoTools(sequelize, 'new staff');
  const manager = await actor('emp-2018-0001'); const coordinator = await actor('academic.coordinator');

  await part('people being onboarded', 'employees', async () => {
    const STEPS = ['applied', 'shortlisted', 'interview', 'selected', 'offered'];
    const facts = [
      { name: 'Dr. Owais Qureshi', fatherName: 'Abdul Hameed Qureshi', dob: '1988-04-18', gender: 'male', salary: 245_000, joins: -6, done: 5 },
      { name: 'Areeba Shafique', fatherName: 'Muhammad Shafique', dob: '1997-09-02', gender: 'female', salary: 145_000, joins: 4, done: 2 },
    ];
    let hired = 0;
    for (const fact of facts) {
      const candidate = await one("SELECT a.id FROM candidate_applications a JOIN candidates c ON c.id = a.candidate_id JOIN vacancies v ON v.id = a.vacancy_id WHERE c.full_name = :name AND v.status = 'published' AND a.stage IN (:steps) LIMIT 1", { name: fact.name, steps: STEPS });
      if (!candidate) continue;
      const { id } = candidate; const now = () => one('SELECT stage, version FROM candidate_applications WHERE id = :id', { id });
      for (let row = await now(); row.stage !== 'offered'; row = await now()) {
        const stage = STEPS[STEPS.indexOf(row.stage) + 1];
        await moveApplication(Number(id), { stage, version: Number(row.version), interviewAt: `${day(-20)}T11:00`, panelScore: 8.2, panelRemarks: 'Clear answers and a good demonstration.', offeredSalary: fact.salary, offeredJoiningDate: day(fact.joins) }, manager);
      }
      const employee = await hireCandidate(Number(id), { version: Number((await now()).version), fatherName: fact.fatherName, dob: fact.dob, gender: fact.gender }, manager);
      const tasks = await rows('SELECT t.id, t.version FROM onboarding_tasks t JOIN onboarding_checklists c ON c.id = t.checklist_id WHERE c.employee_id = :id ORDER BY t.id LIMIT :done', { id: employee.id, done: fact.done });
      for (const task of tasks) await updateOnboardingTask(Number(task.id), { status: 'completed', version: Number(task.version) }, manager);
      hired += 1;
    }
    return hired;
  }, "status = 'onboarding'");

  const student = await one("SELECT id FROM students WHERE registration_no = 'NBU-FA24-000101'"); const scheme = await one("SELECT id FROM scholarship_schemes WHERE code = 'SPORTS'");
  await part('aid application', 'scholarship_applications', async () => {
    if (!student || !scheme) return 0;
    await insertRow('scholarship_applications', { schemeId: scheme.id, studentId: student.id, statement: 'I captain the university badminton team and won the Punjab finals in November.', status: 'submitted' });
    return 1;
  }, `student_id = ${Number(student?.id ?? 0)}`);

  const department = await one("SELECT id, version, phone FROM departments WHERE code = 'CS' AND deleted_at IS NULL");
  await part('department history', 'audit_logs', async () => {
    if (!department) return 0;
    await updateDepartment(Number(department.id), { version: Number(department.version), phone: department.phone === '042 3578 1201' ? '042 3578 1202' : '042 3578 1201' }, coordinator);
    return 1;
  }, `entity_type = 'department' AND entity_id = '${Number(department?.id ?? 0)}'`);

  // One project sheet a teacher is still marking, so the marks form has something to finish (EX5).
  await part('marks being entered', 'assessment_components', async () => {
    const sheet = await one(`SELECT c.id FROM assessment_components c JOIN assessment_schemes s ON s.id = c.scheme_id JOIN class_sections cs ON cs.id = s.class_section_id JOIN employees e ON e.id = cs.instructor_employee_id
      WHERE e.employee_no = 'EMP-2016-0001' AND s.status = 'locked' AND c.component_type = 'project' AND c.is_published = 1
        AND EXISTS (SELECT 1 FROM assessment_components f WHERE f.scheme_id = s.id AND f.component_type = 'final' AND f.is_published = 0) ORDER BY c.id LIMIT 1`);
    if (!sheet) return 0;
    await sequelize.query('UPDATE assessment_components SET is_published = 0 WHERE id = :id', { replacements: sheet });
    await sequelize.query('DELETE FROM assessment_marks WHERE component_id = :id ORDER BY student_enrollment_id DESC LIMIT 3', { replacements: sheet });
    return 1;
  }, "is_published = 0 AND component_type <> 'final'");
}
