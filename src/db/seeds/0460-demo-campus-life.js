import { updateCourse } from '../../modules/academic/courses.service.js';
import { createBooking } from '../../modules/campus/admin.service.js';
import { markRead } from '../../modules/comms/announcements.service.js';
import { listMedia, pageDetail, publishPage, saveDraft, updateMessage } from '../../modules/content/admin.service.js';
import { addIncident, billTerm as billHostel, closeIncident } from '../../modules/hostel/hostel.service.js';
import { saveSelfAssessment } from '../../modules/hr/appraisal.service.js';
import { issue, reserve, takeBack } from '../../modules/library/circulation.service.js';
import { billTerm as billTransport } from '../../modules/transport/transport.service.js';
import { day, demoTools, workday } from './demo.js';

/**
 * The rest of a working university: course outcomes, room bookings, hostel incidents, hostel and transport bills, library
 * reservations, self-assessments, website messages, drafts and photos, and who has read the announcements (docs/13 §4, §10–§16).
 */
export const productionSafe = false;

/** course code → [outcome, Bloom level, mapped PLO numbers] */
const OUTCOMES = {
  'CS-201': [['Choose a fitting data structure and explain the choice.', 'Understand', [1]], ['Write lists, trees, heaps and graphs in code.', 'Apply', [1, 2]], ['Compare algorithms by time and memory.', 'Analyze', [1]]],
  'CS-202': [['Explain how a processor runs an instruction.', 'Understand', [1]], ['Write and debug short assembly programs.', 'Apply', [1, 2]]],
  'CS-301': [['Describe the layers of a network and what each one does.', 'Understand', [1]], ['Plan addresses and routes for a campus network.', 'Create', [2]], ['Find a network fault with standard tools.', 'Analyze', [1, 4]]],
  'CS-302': [['Build automata and grammars for a language.', 'Apply', [1]], ['Show that a problem cannot be decided.', 'Evaluate', [1, 5]]],
  'CS-303': [['Solve problems with search and planning.', 'Apply', [1, 2]], ['Judge a model for bias and harm.', 'Evaluate', [2]], ['Present a small AI project to a class.', 'Create', [3, 4]]],
  'CS-304': [['Build a responsive web page that everyone can use.', 'Apply', [2]], ['Build and secure a web service with a database.', 'Create', [1, 2]], ['Work in a team with version control.', 'Apply', [4]]],
  'CS-311': [['Write a scanner and a parser.', 'Create', [1, 2]], ['Explain how a compiler improves code.', 'Understand', [1]]],
  'CS-312': [['Find weak points in a system and rate the risk.', 'Analyze', [1, 2]], ['Choose encryption and access rules for a case.', 'Evaluate', [2]]],
  'CS-313': [['Train and test a model on real data.', 'Apply', [1]], ['Explain results to people outside the field.', 'Understand', [3]]],
  'MATH-201': [['Solve systems of equations with matrices.', 'Apply', [1]], ['Use eigenvalues in a computing problem.', 'Analyze', [1, 5]]],
};
const MESSAGES = [
  ['Areeba Khalid', 'areeba.khalid@example.com', '0300 1112233', 'Hostel for first-year students', 'My daughter has applied for BS Computer Science. Does the girls hostel keep rooms for first-year students?', 'new', null, 0],
  ['Danish Mehmood', 'danish.mehmood@example.com', null, 'Credit transfer', 'I have finished two semesters at another university. Which courses can I transfer to BS Software Engineering?', 'new', null, 1],
  ['Rukhsana Bibi', 'rukhsana.bibi@example.com', '0333 4445566', 'Fee instalments', 'Can the first fee be paid in two parts? We need the dates before the end of the month.', 'read', null, 2],
  ['City Science College', 'office@citysciencecollege.example.com', '042 1112233', 'Campus visit in February', 'Forty of our students would like to visit the engineering labs. Which day suits you?', 'replied', 'Visit agreed for the second week of February.', 5],
  ['Hassan Raza', 'hassan.raza@example.com', null, 'Degree verification', 'My employer needs a letter that confirms my degree. Where do I send the request?', 'replied', 'Sent the link of the verification page.', 9],
  ['Web Traffic Team', 'offers@example.net', null, 'More visitors for your website', 'We can bring ten thousand visitors to your website every day. Reply for a price.', 'archived', 'Advertising.', 14],
];

export async function run(sequelize) {
  const { rows, one, exec, add, actor, part } = demoTools(sequelize, 'campus life');
  const coordinator = await actor('academic.coordinator'); const facilities = await actor('facilities.manager'); const warden = await actor('hostel.warden');
  const transport = await actor('transport.manager'); const librarian = await actor('librarian'); const editor = await actor('content.editor');
  const student = async (no) => Number((await one('SELECT id FROM students WHERE registration_no = :no', { no: `NBU-${no}` })).id);
  const course = (code) => one('SELECT id, version FROM courses WHERE code = :code AND deleted_at IS NULL', { code });

  await part('course outcomes', 'course_learning_outcomes', async () => {
    const plos = await rows("SELECT o.id FROM program_learning_outcomes o JOIN programs p ON p.id = o.program_id WHERE p.code = 'BSCS' ORDER BY o.sort_order, o.id");
    let made = 0;
    for (const [code, list] of Object.entries(OUTCOMES)) {
      const found = await course(code); if (!found) continue;
      await updateCourse(Number(found.id), { version: found.version, clos: list.map(([statement, bloomLevel, mapped], index) => ({ code: `CLO${index + 1}`, statement, bloomLevel, mappedPlos: mapped.map((n) => Number(plos[n - 1].id)) })) }, coordinator);
      made += list.length;
    }
    return made;
  });
  await part('equivalent courses', 'course_equivalencies', async () => {
    const pairs = [['BSCS-ID1', 'BSSE-ID1'], ['BSCS-ID3', 'BSSE-ID3']]; let made = 0;
    for (const [code, same] of pairs) {
      const a = await course(code); const b = await course(same); if (!a || !b) continue;
      await updateCourse(Number(a.id), { version: a.version, equivalents: [Number(b.id)] }, coordinator); made += 1;
    }
    return made;
  });

  await part('room bookings', 'room_bookings', async () => {
    const room = async (code) => Number((await one('SELECT id FROM rooms WHERE code = :code', { code })).id);
    const list = [['CSB-0-005', workday(1), '14:00', '15:30', 'meeting', 'Computer Science staff meeting'], ['ENG-1-105', workday(2), '11:00', '13:00', 'seminar', 'Seminar: solar power for small towns'], ['BUS-2-207', workday(3), '15:00', '17:00', 'event', 'Student business plan contest'],
      ['BUS-3-308', workday(2), '10:00', '12:00', 'meeting', 'Curriculum committee'], ['ENG-2-206', workday(8), '10:00', '12:00', 'event', 'Welcome day rehearsal']];
    for (const [code, date, startTime, endTime, bookingType, title] of list) await createBooking({ roomId: await room(code), date, startTime, endTime, bookingType, title }, facilities);
    await createBooking({ roomId: await room('BUS-2-207'), date: workday(5), startTime: '16:00', endTime: '18:00', bookingType: 'study', title: 'Study circle: finals', repeatUntil: day(26) }, facilities);
    return list.length + 1;
  }, "source_type = 'office'");

  await part('hostel incidents', 'hostel_incidents', async () => {
    const hostel = async (code) => Number((await one('SELECT id FROM buildings WHERE code = :code', { code })).id);
    const list = [['BH1', 'FA24-000104', 'health', -1, '22:40', 'High fever. Taken to the medical centre by the duty warden.', null], ['GH1', null, 'safety', -2, '07:15', 'No hot water on the second floor.', null],
      ['BH1', 'FA25-000104', 'discipline', -9, '01:10', 'Loud music after midnight.', 'Spoken to; a written apology was given.'], ['GH1', 'FA24-000105', 'other', -15, '18:30', 'Lost room key.', 'Lock changed and a new key issued.']];
    for (const [building, no, category, ago, time, description, action] of list) {
      const buildingId = await hostel(building);
      await addIncident({ buildingId, registrationNo: no ? `NBU-${no}` : undefined, date: day(ago), time, category, description }, warden);
      if (action) await closeIncident(Number((await one('SELECT MAX(id) AS id FROM hostel_incidents')).id), action, warden);
    }
    return list.length;
  });
  const term = await one('SELECT id FROM terms WHERE ends_on >= :today ORDER BY starts_on LIMIT 1', { today: day() });
  await part('hostel bills', 'service_bills', async () => (!term ? 0 : (await billHostel({ termId: Number(term.id), dueDate: day(14) }, warden)).count), "service = 'hostel'");
  await part('transport bills', 'service_bills', async () => {
    const riders = term && await one("SELECT id FROM transport_subscriptions WHERE term_id = :id AND status = 'active' LIMIT 1", { id: term.id });
    return riders ? (await billTransport({ termId: Number(term.id), dueDate: day(14) }, transport)).count : 0;
  }, "service = 'transport'");

  await part('library reservations', 'library_reservations', async () => {
    // Two titles whose last copy goes out: one reader waits, for the other a copy has just come back.
    const lastCopies = async (title) => {
      const item = await one('SELECT id FROM library_items WHERE title = :title', { title });
      return { itemId: Number(item.id), codes: (await rows("SELECT barcode FROM library_copies WHERE item_id = :id AND status = 'available'", { id: item.id })).map((row) => row.barcode) };
    };
    const readers = [await student('FA25-000101'), await student('FA25-000102'), await student('FA25-000103')];
    const circuits = await lastCopies('Microelectronic Circuits'); const algorithms = await lastCopies('Introduction to Algorithms');
    for (const [index, code] of [...circuits.codes, ...algorithms.codes].entries()) await issue({ readerType: 'student', readerId: readers[index % readers.length], code }, librarian);
    await reserve({ readerType: 'student', readerId: await student('FA24-000107'), itemId: circuits.itemId }, librarian);
    await reserve({ readerType: 'student', readerId: await student('FA24-000108'), itemId: algorithms.itemId }, librarian);
    await reserve({ readerType: 'student', readerId: await student('FA25-000105'), itemId: algorithms.itemId }, librarian);
    await takeBack({ code: algorithms.codes[0] }, librarian);
    return 3;
  });

  await part('self-assessments', 'appraisal_self_assessments', async () => {
    if (!await one("SELECT id FROM appraisal_cycles WHERE status = 'open' AND :today BETWEEN starts_on AND ends_on LIMIT 1", { today: day() })) return 0;
    const texts = [['Taught three courses and guided two final projects.', 'Prepare the machine learning lab for spring.', 'Two more lab computers.'], ['Published one paper and ran a workshop for new teachers.', 'Write a second paper with a student.', null], ['Rewrote the slides of two courses.', 'Join the national teacher programme.', 'Time off for four weeks of training.']];
    const staff = await rows(`SELECT e.id, e.user_id FROM employees e WHERE e.is_faculty = 1 AND e.status = 'active' AND e.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM appraisals a WHERE a.employee_id = e.id) ORDER BY e.id LIMIT 3`);
    for (const [index, person] of staff.entries()) { const [achievements, plans, supportNeeded] = texts[index]; await saveSelfAssessment(Number(person.id), { achievements, plans, supportNeeded }, { userId: Number(person.user_id), context: {} }); }
    return staff.length;
  });

  await part('website messages', 'contact_messages', async () => {
    for (const [name, email, phone, subject, message, status, note, ago] of MESSAGES) {
      const id = await add('INSERT INTO contact_messages (name, email, phone, subject, message, status, created_at) VALUES (:name, :email, :phone, :subject, :message, \'new\', DATE_SUB(UTC_TIMESTAMP(3), INTERVAL :hours HOUR))', { name, email, phone, subject, message, hours: ago * 24 + 3 });
      if (status !== 'new') await updateMessage(id, { status, note }, editor);
    }
    return MESSAGES.length;
  });
  await part('website page history', 'cms_page_versions', async () => {
    const open = async (slug) => pageDetail(Number((await one('SELECT id FROM cms_pages WHERE slug = :slug', { slug })).id));
    const content = (page) => { const { title, subtitle, heroImageUrl, seoTitle, seoDescription, sections } = page.draft ?? page.live; return { title, subtitle: subtitle ?? '', heroImageUrl: heroImageUrl ?? '', seoTitle: seoTitle ?? '', seoDescription: seoDescription ?? '', sections }; };
    let page = await open('campus-life');
    page = await saveDraft(page.id, { version: page.version, ...content(page), seoDescription: 'Clubs, sports, food and daily life at Northbridge University.' }, editor);
    await publishPage(page.id, page.version, editor);
    page = await open('research');
    await saveDraft(page.id, { version: page.version, ...content(page), subtitle: 'What our teachers and students are working on this year.' }, editor);
    return 2;
  });
  await part('photo library', 'media_files', async () => (await listMedia({ q: null, page: 1, pageSize: 1 })).count);

  await part('read announcements', 'announcement_reads', async () => {
    const readers = await rows("SELECT id FROM users WHERE status = 'active' AND MOD(id, 3) <> 0 AND NOT EXISTS (SELECT 1 FROM user_roles r JOIN roles x ON x.id = r.role_id WHERE r.user_id = users.id AND x.code = 'SUPER_ADMIN') ORDER BY id");
    for (const { id } of readers) await markRead(Number(id));
    await exec('UPDATE announcement_reads r JOIN announcements a ON a.id = r.announcement_id SET r.read_at = LEAST(UTC_TIMESTAMP(3), DATE_ADD(a.publish_at, INTERVAL MOD(r.user_id * 37, 900) MINUTE))');
    return readers.length;
  });
}
