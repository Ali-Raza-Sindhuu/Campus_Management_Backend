import { changeApplicationStatus, createWalkInApplication } from '../../modules/admissions/applications.service.js';
import { createTestSession, allocateTestCandidates, createInterviews, publishTestSession, saveInterviewScores, saveTestMarks } from '../../modules/admissions/operations.service.js';
import { issueOffers, publishMeritRun, runMerit, updateOffer } from '../../modules/admissions/decisions.service.js';
import { respondGrievance } from '../../modules/admissions/grievances.service.js';
import { payChallan } from '../../modules/admissions/fees.service.js';
import { updateLead } from '../../modules/admissions/admin.service.js';
import { freeRoom } from '../../modules/campus/index.js';
import { at, day, demoTools, workday } from './demo.js';

/**
 * Admissions from the counter to the class (docs/13 §7.0): walk-in applicants, an entry test with marks, interviews, merit lists,
 * offers in every state, admission fees, and four applicants enrolled in BSCS-SP27. Also the follow-up of inquiries and complaints.
 */
export const productionSafe = false;
const HALLS = ['lecture_hall', 'classroom', 'exam_hall'];

/** name, gender, city, guardian, matric %, intermediate %, test marks, programme, what happens after the offer */
const APPLICANTS = [
  ['Rohan Aftab', 'male', 'Lahore', 'Aftab Alam', 93, 91, 88, 'BSCS', 'enrol'], ['Mishal Tahir', 'female', 'Lahore', 'Tahir Nawaz', 90, 89, 91, 'BSCS', 'enrol'],
  ['Huzaifa Latif', 'male', 'Sialkot', 'Abdul Latif', 88, 86, 79, 'BSCS', 'enrol'], ['Komal Shehzad', 'female', 'Kasur', 'Shehzad Anwar', 87, 85, 82, 'BSCS', 'enrol'],
  ['Ammar Yasir', 'male', 'Gujranwala', 'Yasir Mehmood', 85, 83, 76, 'BSCS', 'paid'], ['Eman Waheed', 'female', 'Lahore', 'Waheed Akhtar', 89, 80, 74, 'BSCS', 'accept'],
  ['Shahmeer Ijaz', 'male', 'Faisalabad', 'Ijaz Ahmed', 82, 78, 71, 'BSCS', 'decline'], ['Aleena Rauf', 'female', 'Lahore', 'Abdul Rauf', 80, 77, 69, 'BSCS', 'wait'],
  ['Moiz Ansari', 'male', 'Multan', 'Naeem Ansari', 78, 74, null, 'BSCS', null], ['Dua Fahad', 'female', 'Lahore', 'Fahad Munir', 86, 84, 80, 'BSSE', 'accept'],
  ['Arham Siddique', 'male', 'Okara', 'Siddique Akbar', 81, 79, 73, 'BSSE', 'wait'], ['Hoorain Asad', 'female', 'Lahore', 'Asad Ullah', 92, 90, 87, 'BSAI', 'wait'],
];

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'admissions');
  const { rows, one, add, actor, part } = tools;
  const cycle = await one("SELECT id, code FROM admission_cycles WHERE status = 'open' AND NOW() BETWEEN opens_at AND closes_at ORDER BY closes_at LIMIT 1");
  const officer = await actor('admissions.officer'); const manager = await actor('admissions.manager');

  await part('inquiries followed up', 'admission_lead_events', async () => {
    const leads = await rows("SELECT id, status, version FROM admission_leads WHERE status IN ('new', 'contacted', 'interested') ORDER BY id LIMIT 8");
    const steps = { new: ['contacted', 'Called and explained the fee and the entry test.'], contacted: ['interested', 'Wants to visit the campus on Saturday.'], interested: ['applied', 'Will apply at the counter this week.'] };
    for (const lead of leads) { const [status, notes] = steps[lead.status]; await updateLead(lead.id, { status, assignedTo: officer.userId, notes, version: Number(lead.version) }, officer); }
    return leads.length;
  });
  if (!cycle) { console.log('  admissions: no cycle is open now, so the entry test and offers are left out'); return; }
  const programs = new Map((await rows('SELECT cp.id, p.code FROM admission_cycle_programs cp JOIN programs p ON p.id = cp.program_id WHERE cp.cycle_id = :id', { id: cycle.id })).map((row) => [row.code, Number(row.id)]));
  const open = await one("SELECT id FROM quota_types WHERE code = 'OPEN'");

  await part('walk-in applicants', 'admission_test_sessions', async () => {
    const documents = (await rows("SELECT id FROM admission_document_types WHERE status = 'active'")).map((row) => Number(row.id));
    for (const [index, [fullName, gender, city, guardian, matric, inter, , code]] of APPLICANTS.entries()) {
      const second = code === 'BSCS' ? 'BSSE' : 'BSCS'; const email = `${fullName.toLowerCase().replace(/[^a-z]+/g, '.')}@demo.northbridge.edu.pk`;
      const application = await createWalkInApplication({
        cycleId: Number(cycle.id), isInternational: false, feeStatus: 'paid', feeReference: `CTR-${4100 + index}`, documentsSeen: documents,
        personal: { fullName, cnic: `35202-${String(7710045 + index * 6151).padStart(7, '0')}-${gender === 'female' ? (index % 5) * 2 : (index % 5) * 2 + 1}`, dateOfBirth: `2008-${String(1 + (index % 12)).padStart(2, '0')}-${String(4 + index).padStart(2, '0')}`, gender, email,
          phone: `0322-${String(4710300 + index * 877)}`, address: `House ${14 + index * 5}, Street ${3 + (index % 8)}, ${city}`, city },
        guardian: { name: guardian, relation: 'Father', phone: `0301-${String(6620100 + index * 733)}`, occupation: ['Businessman', 'Teacher', 'Engineer', 'Bank officer'][index % 4] },
        preferences: [code, second].map((item) => ({ cycleProgramId: programs.get(item), quotaTypeId: Number(open.id) })),
        qualifications: [['matric', matric, 2024, `Govt. High School ${city}`], ['intermediate', inter, 2026, `Punjab College ${city}`]].map(([level, percent, passingYear, institution]) => ({
          level, boardUniversity: 'BISE Lahore', institution, passingYear, rollNo: String(310000 + index * 91), totalMarks: 1100, obtainedMarks: Math.round(11 * percent) })),
      }, officer);
      await changeApplicationStatus(application.id, 'mark_eligible', { note: 'Documents seen in original; meets the criteria.', isPublic: true }, officer);
    }
    return APPLICANTS.length;
  });

  await part('entry test', 'admission_test_sessions', async () => {
    const hall = await freeRoom({ roomTypes: HALLS, seats: 80, date: day(-6), startTime: '10:00', endTime: '11:40' });
    const session = await createTestSession({ cycleId: Number(cycle.id), testName: 'Entry test 1', startsAt: at(day(-6), '10:00'), durationMin: 100, rooms: [{ roomId: Number(hall.id), seatCapacity: 40 }] }, manager);
    await allocateTestCandidates(session.id, manager);
    await publishTestSession(session.id, 'roll_slips', manager);
    const marks = new Map(APPLICANTS.map(([name, , , , , , score]) => [name, score]));
    const list = await rows(`SELECT c.id, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName')) AS name FROM admission_test_candidates c JOIN admission_applications a ON a.id = c.application_id WHERE c.session_id = :id ORDER BY c.id`, { id: session.id });
    const sheet = list.map((row, index) => { const score = marks.has(row.name) ? marks.get(row.name) : 62 + ((index * 7) % 24); return { id: Number(row.id), attendance: score === null ? 'absent' : 'present', marks: score }; });
    await saveTestMarks(session.id, sheet, officer);
    await saveTestMarks(session.id, sheet, manager, true);
    await publishTestSession(session.id, 'results', manager);
    const next = await freeRoom({ roomTypes: HALLS, seats: 80, date: workday(9), startTime: '10:00', endTime: '11:40' });
    await createTestSession({ cycleId: Number(cycle.id), testName: 'Entry test 2', startsAt: at(workday(9), '10:00'), durationMin: 100, rooms: [{ roomId: Number(next.id), seatCapacity: 40 }] }, manager);
    return `${list.length} candidates`;
  });

  await part('interviews', 'admission_interviews', async () => {
    const panel = (await rows("SELECT user_id FROM employees WHERE full_name IN ('Dr. Usman Tariq', 'Dr. Hina Javed') AND status = 'active' AND user_id IS NOT NULL")).map((row) => Number(row.user_id));
    const people = await rows("SELECT DISTINCT a.id FROM admission_applications a JOIN admission_application_preferences p ON p.application_id = a.id AND p.preference_order = 1 WHERE a.cycle_id = :cycle AND a.status = 'eligible' AND p.cycle_program_id = :program ORDER BY a.id LIMIT 3", { cycle: cycle.id, program: programs.get('BSAI') });
    const meeting = (date) => freeRoom({ roomTypes: ['meeting_room', 'seminar_room'], date, startTime: '11:00', endTime: '12:20' }).then((row) => Number(row.id));
    const list = await createInterviews({ cycleId: Number(cycle.id), cycleProgramId: programs.get('BSAI'), applicationIds: people.map((row) => Number(row.id)), scheduledAt: at(day(-2), '11:00'), durationMin: 20, roomId: await meeting(day(-2)), panel }, manager);
    await saveInterviewScores(list[0].id, [{ criterion: 'Communication', score: 78, remarks: 'Clear and confident' }, { criterion: 'Subject knowledge', score: 82, remarks: null }, { criterion: 'Motivation', score: 88, remarks: 'Has built a small robot at school' }], { userId: panel[0], context: {} });
    const later = await rows("SELECT DISTINCT a.id FROM admission_applications a JOIN admission_application_preferences p ON p.application_id = a.id AND p.preference_order = 1 WHERE a.cycle_id = :cycle AND a.status = 'eligible' AND p.cycle_program_id = :program ORDER BY a.id LIMIT 2", { cycle: cycle.id, program: programs.get('BSSE') });
    if (later.length) await createInterviews({ cycleId: Number(cycle.id), cycleProgramId: programs.get('BSSE'), applicationIds: later.map((row) => Number(row.id)), scheduledAt: at(workday(3), '11:00'), durationMin: 20, roomId: await meeting(workday(3)), panel }, manager);
    return people.length + later.length;
  });

  await part('merit lists and offers', 'merit_runs', async () => {
    const plan = new Map(APPLICANTS.map((row) => [row[0], row[8]])); const expiresAt = at(workday(12), '17:00');
    for (const code of ['BSCS', 'BSSE']) {
      const merit = await runMerit({ cycleProgramId: programs.get(code), quotaTypeId: Number(open.id) }, manager);
      await publishMeritRun(merit.id, manager);
      await issueOffers({ meritRunId: merit.id, expiresAt }, manager);
      const offers = await rows(`SELECT o.id, a.id AS application_id, JSON_UNQUOTE(JSON_EXTRACT(a.personal, '$.fullName')) AS name, f.id AS challan_id FROM admission_offers o JOIN admission_applications a ON a.id = o.application_id
        JOIN merit_list_entries e ON e.id = o.merit_entry_id LEFT JOIN admission_fee_challans f ON f.offer_id = o.id WHERE e.merit_run_id = :id AND o.status = 'issued' ORDER BY o.id`, { id: merit.id });
      for (const [index, offer] of offers.entries()) {
        const next = plan.get(offer.name) ?? 'wait';
        if (next === 'decline') await updateOffer(offer.id, 'decline', { reason: 'Took admission in another university.' }, officer);
        if (!['enrol', 'paid', 'accept'].includes(next)) continue;
        await updateOffer(offer.id, 'accept', {}, officer);
        if (next === 'accept') continue;
        await payChallan(offer.challan_id, { paidOn: day(-1), paidVia: ['HBL Model Town', 'Meezan Bank Gulberg'][index % 2], reference: `AF-${88120 + index * 13}` }, officer);
        if (next === 'enrol') await updateOffer(offer.id, 'confirm-enrollment', {}, manager);
      }
    }
    // One list waits for its offers, one is still a draft.
    await publishMeritRun((await runMerit({ cycleProgramId: programs.get('BSAI'), quotaTypeId: Number(open.id) }, manager)).id, manager);
    await runMerit({ cycleProgramId: programs.get('BBA'), quotaTypeId: Number(open.id) }, manager);
    return (await one('SELECT COUNT(*) AS total FROM admission_offers')).total;
  });

  await part('complaints', 'admission_grievances', async () => {
    const people = await rows("SELECT a.id FROM admission_applications a WHERE a.cycle_id = :cycle AND a.status IN ('ineligible', 'correction_requested', 'eligible') ORDER BY FIELD(a.status, 'ineligible', 'correction_requested', 'eligible'), a.id LIMIT 4", { cycle: cycle.id });
    const texts = [['eligibility', 'My intermediate result was improved in the second annual exam. Please check the new result card.'], ['documents', 'I gave the original result card at the counter but the page still asks for a correction.'], ['test', 'My roll number slip shows the wrong hall. Please correct it.'], ['fee', 'I paid the processing fee twice by mistake.']];
    const ids = [];
    for (const [index, person] of people.entries()) ids.push(await add("INSERT INTO admission_grievances (application_id, category, description, status, created_at) VALUES (:id, :category, :text, 'open', :created)", { id: person.id, category: texts[index][0], text: texts[index][1], created: `${day(-5 + index)} 07:30:00` }));
    await respondGrievance(ids[1], { response: 'Thank you. The office is checking your file.', internalNote: 'Ask the counter for the receiving slip.', resolve: false, version: 1 }, officer);
    if (ids[3]) await respondGrievance(ids[3], { response: 'The second payment will be returned within ten working days.', internalNote: 'Sent to Finance.', resolve: true, version: 1 }, manager);
    return ids.length;
  });
}
