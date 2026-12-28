import { createStatusRequest, requestTransfer, reviewStatusRequest, reviewTransfer } from '../../modules/students/lifecycle.service.js';
import { closeCase, decideCase, issueCard, openCase, placeHold, releaseHold } from '../../modules/students/services.service.js';
import { createProject, moveProject } from '../../modules/students/projects.service.js';
import { day, demoTools } from './demo.js';

/** Student affairs (docs/13 §8.0): requests, transfers, discipline, ID cards, holds and final projects in every state. */
export const productionSafe = false;

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'student affairs');
  const { rows, one, actor, part } = tools;
  const registrar = await actor('registrar'); const affairs = await actor('student.affairs'); const coordinator = await actor('academic.coordinator');
  const student = (no) => one('SELECT id, user_id FROM students WHERE registration_no = :no', { no: `NBU-${no}` });
  const nextTerm = await one("SELECT id FROM terms WHERE starts_on > CURRENT_DATE AND status = 'planned' ORDER BY starts_on LIMIT 1");
  const programme = async (code) => Number((await one('SELECT id FROM programs WHERE code = :code', { code })).id);
  const review = async (table, work, id, body) => work(id, { ...body, version: Number((await one(`SELECT version FROM ${table} WHERE id = :id`, { id })).version) }, registrar);

  await part('status requests', 'student_status_requests', async () => {
    const list = [
      ['FA25-000156', 'freeze_semester', 'My father is in hospital and I must run the family shop until summer.', 'approve', 'Medical papers seen. Freeze approved for one term.'],
      ['FA25-000108', 'freeze_semester', 'I have a six month internship offer in Karachi.', 'reject', 'An internship can be done in the summer break. Please talk to your advisor.'],
      ['FA24-000106', 'freeze_semester', 'I need knee surgery in February and cannot attend classes.', null],
      ['FA25-000154', 'withdraw', 'My family is moving abroad in March and I will continue my studies there.', null],
    ];
    // A freeze is asked for a coming term; without one only the other requests are made.
    for (const [no, requestType, reason, decision, note] of list.filter(([, type]) => type !== 'freeze_semester' || nextTerm)) {
      const { userId } = await student(no).then((row) => ({ userId: Number(row.user_id) }));
      const { id } = await createStatusRequest(userId, { requestType, termId: requestType === 'freeze_semester' ? Number(nextTerm.id) : undefined, reason });
      if (decision) await review('student_status_requests', reviewStatusRequest, id, { decision, note });
    }
    return list.length;
  });

  await part('programme transfers', 'student_program_transfers', async () => {
    const list = [
      ['FA25-000105', 'BSSE', 'I enjoy building software in teams more than theory and want to move to Software Engineering.', null],
      ['FA25-000153', 'BSCS', 'I want to specialise in artificial intelligence, which fits Computer Science better.', 'approve', 'All 34 credits are common to both programmes.'],
      ['FA24-000108', 'BSAI', 'I would like to change to Artificial Intelligence.', 'reject', 'The CGPA is below 2.50, which this programme asks for.'],
    ];
    for (const [no, code, reason, decision, note] of list) {
      const row = await student(no); const toProgramId = await programme(code);
      const { id } = await requestTransfer(Number(row.user_id), { toProgramId, reason });
      const batch = decision === 'approve' ? await one("SELECT id FROM batches WHERE program_id = :toProgramId AND code LIKE '%FA25' LIMIT 1", { toProgramId }) : null;
      if (decision) await review('student_program_transfers', reviewTransfer, id, { decision, note, toBatchId: batch ? Number(batch.id) : undefined, creditsTransferred: batch ? 34 : undefined });
    }
    return list.length;
  });

  await part('discipline cases', 'disciplinary_cases', async () => {
    const list = [
      ['FA24-000104', -46, 'Used a mobile phone during the Database Systems quiz after two warnings.', { penaltyType: 'warning', decision: 'The student accepted the mistake in front of the committee.', penalty: 'Written warning, copy sent to the guardian' }, true],
      ['FA25-000155', -31, 'Broke the glass door of Lab 2 while playing cricket in the corridor.', { penaltyType: 'fine', fineAmount: 5000, decision: 'The damage was not on purpose, but the cost must be paid.', penalty: 'Pays for the new glass' }, false],
      ['FA25-000102', -9, 'Parked a motorcycle in the ambulance bay and argued with the guard.', null, false],
    ];
    for (const [no, daysAgo, description, decision, close] of list) {
      const { id } = await openCase({ studentId: Number((await student(no)).id), incidentDate: day(daysAgo), description }, affairs);
      if (!decision) continue;
      const { version } = await one('SELECT version FROM disciplinary_cases WHERE id = :id', { id });
      await decideCase(id, { ...decision, committee: ['Prof. Dr. Saima Qureshi', 'Dr. Hina Javed', 'Head of Student Affairs'], version: Number(version) }, registrar);
      if (close) await closeCase(id, affairs);
    }
    return list.length;
  });

  await part('ID cards', 'id_cards', async () => {
    const active = await rows("SELECT id, registration_no FROM students WHERE status = 'active' ORDER BY id");
    const waiting = new Set(active.slice(-4).map((row) => row.id)); // the new students still need a card
    for (const row of active) if (!waiting.has(row.id)) await issueCard(Number(row.id), {}, affairs);
    await issueCard(Number((await student('FA24-000107')).id), { reason: 'lost' }, affairs);
    return active.length - waiting.size;
  });

  await part('holds', 'student_holds', async () => {
    await placeHold(Number((await student('FA25-000104')).id), { holdType: 'DOCUMENTS', blocks: ['transcript', 'degree'], reason: 'The original intermediate certificate has not been shown yet.' }, registrar);
    await placeHold(Number((await student('FA24-000104')).id), { holdType: 'ACADEMIC', blocks: ['registration'], reason: 'Meet the advisor before registering: CGPA is below 2.00.' }, registrar);
    const { id } = await placeHold(Number((await student('FA24-000103')).id), { holdType: 'LIBRARY', blocks: ['transcript'], reason: 'Two books were overdue.' }, registrar);
    await releaseHold(id, { note: 'Books returned' }, registrar);
    return 3;
  }, "hold_type IN ('DOCUMENTS', 'ACADEMIC')");

  await part('final projects', 'thesis_supervisions', async () => {
    const teachers = new Map((await rows("SELECT e.id, e.full_name FROM employees e WHERE e.is_faculty = 1 AND e.status = 'active'")).map((row) => [row.full_name, Number(row.id)]));
    const list = [
      ['FA24-000101', 'Finding plagiarism in Urdu essays', 'Dr. Hina Javed', 'Ali Hassan', true], ['FA24-000103', 'Smart parking for the campus', 'Dr. Usman Tariq', null, true],
      ['FA24-000105', 'Blood donor finder for Lahore hospitals', 'Mehwish Iqbal', null, false], ['FA24-000107', 'Reading electricity meters from photos', 'Dr. Usman Tariq', 'Mehwish Iqbal', false],
    ];
    for (const [no, title, supervisor, second, approved] of list) {
      const project = await createProject({ studentId: Number((await student(no)).id), title, supervisorId: teachers.get(supervisor), coSupervisorId: second ? teachers.get(second) : null }, coordinator);
      if (approved) await moveProject(project.id, 'approve', coordinator);
    }
    return list.length;
  }, "status = 'proposed'");
}
