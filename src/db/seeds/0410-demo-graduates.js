import { publicId } from '../../modules/identity/crypto.js';
import { encryptField, hashField, maskCnic } from '../../shared/lib/secureField.js';
import { applyTermStanding } from '../../modules/students/index.js';
import { startClearance, updateClearanceItem } from '../../modules/students/services.service.js';
import { conferDegree, createConvocation, issueTranscript, runBatchAudit } from '../../modules/exams/records.service.js';
import { demoPasswordHash, demoTools } from './demo.js';

/**
 * A finished batch, BSCS-FA22, with all eight semesters: the end of student life (docs/13 EX13–EX15, ST14).
 *   • Three students graduated at Convocation 2026 and hold final transcripts.
 *   • One is cleared and waits for a degree, one has an open clearance, one still owes the second part of the final project.
 *   • Final projects with their supervisors, and the next convocation.
 * Skipped when the batch exists.
 */
export const productionSafe = false;

const YEARS = [['2022-23', '2022-08-01', '2023-07-31'], ['2023-24', '2023-08-01', '2024-07-31']];
const OLD_TERMS = [
  ['FA22', 'Fall 2022', 'fall', '2022-23', '2022-09-05', '2023-01-20', '2022-12-23', '2023-02-03'], ['SP23', 'Spring 2023', 'spring', '2022-23', '2023-02-13', '2023-06-30', '2023-06-09', '2023-07-14'],
  ['FA23', 'Fall 2023', 'fall', '2023-24', '2023-09-04', '2024-01-19', '2023-12-22', '2024-02-02'], ['SP24', 'Spring 2024', 'spring', '2023-24', '2024-02-12', '2024-06-28', '2024-06-07', '2024-07-12'],
];
const TERM_ORDER = ['FA22', 'SP23', 'FA23', 'SP24', 'FA24', 'SP25', 'FA25', 'SP26'];
/** name, father, gender, average percent, final project, clearance (done / part / none) */
const STUDENTS = [
  ['Hassan Raza', 'Raza Ahmad', 'male', 86, 'Crop disease detection from phone photos', 'done'], ['Mahnoor Khalid', 'Khalid Saeed', 'female', 91, 'Urdu speech to text for lectures', 'done'],
  ['Ali Hamza', 'Muhammad Hamza Butt', 'male', 74, 'Bus arrival times for Lahore', 'done'], ['Sidra Yousaf', 'Yousaf Jamil', 'female', 79, 'Timetable planning with constraints', 'done'],
  ['Zeeshan Haider', 'Haider Ali', 'male', 70, 'Low-cost weather station network', 'part'], ['Nida Farooq', 'Farooq Umar', 'female', 68, 'Reading help for children with dyslexia', 'none'],
];
const GRADUATED = 3;
const OFFICES = { library: 'librarian', finance: 'finance.officer', hostel: 'hostel.warden', transport: 'transport.manager', department: 'emp-2014-0001', examinations: 'controller.exams' };

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'graduates');
  const { one, rows, actor, part, add } = tools;
  await part('batch BSCS-FA22 with eight semesters', 'batches', () => tools.together(history), "code = 'BSCS-FA22'");
  const batch = await one("SELECT id FROM batches WHERE code = 'BSCS-FA22'");
  if (!batch) return;
  const people = await rows('SELECT id, full_name FROM students WHERE batch_id = :id ORDER BY registration_no', { id: batch.id });
  const controller = await actor('controller.exams');

  await part('final projects', 'thesis_supervisions', async () => {
    const supervisors = await rows("SELECT id FROM employees WHERE is_faculty = 1 AND status = 'active' AND full_name IN ('Dr. Usman Tariq', 'Ali Hassan', 'Prof. Dr. Saima Qureshi') ORDER BY FIELD(full_name, 'Dr. Usman Tariq', 'Ali Hassan', 'Prof. Dr. Saima Qureshi')");
    for (const [index, student] of people.entries()) {
      const [, , , , title, clearance] = STUDENTS[index];
      await add('INSERT INTO thesis_supervisions (student_id, supervisor_employee_id, co_supervisor_employee_id, title, status) VALUES (:student, :main, :second, :title, :status)',
        { student: student.id, main: supervisors[index % 2].id, second: index % 3 === 0 ? supervisors[2].id : null, title, status: clearance === 'none' ? 'active' : 'completed' });
    }
    return people.length;
  });
  await part('degree audits', 'degree_audits', async () => (await runBatchAudit(batch.id, controller)).audits.length);
  await part('clearances', 'clearance_requests', async () => {
    const registrar = await actor('registrar');
    for (const [index, student] of people.entries()) {
      const stage = STUDENTS[index][5];
      if (stage === 'none') continue;
      const request = await startClearance(student.id, 'graduation', registrar);
      const items = await rows('SELECT id, office FROM clearance_items WHERE request_id = :request', { request });
      for (const item of items) if (stage === 'done' || !['library', 'examinations'].includes(item.office)) await updateClearanceItem(item.id, { status: 'cleared', remarks: item.office === 'library' ? 'All books returned' : null }, await actor(OFFICES[item.office]));
    }
    return people.length - 1;
  });
  await part('convocations and degrees', 'convocations', async () => {
    const [hall] = await rows("SELECT id FROM rooms WHERE room_type = 'auditorium' AND status = 'active' ORDER BY capacity DESC LIMIT 1");
    const held = await createConvocation({ title: 'Convocation 2026', heldOn: '2026-11-28', venueRoomId: hall.id }, controller);
    for (const student of people.slice(0, GRADUATED)) {
      await conferDegree(held.id, student.id, null, controller);
      await issueTranscript(student.id, 'final', controller);
    }
    await tools.exec("UPDATE convocations SET status = 'completed' WHERE id = :id", { id: held.id });
    await createConvocation({ title: 'Convocation 2027', heldOn: '2027-11-20', venueRoomId: hall.id }, controller);
    await issueTranscript(people[GRADUATED].id, 'provisional', controller);
    const senior = await one("SELECT id FROM students WHERE full_name = 'Ayesha Siddiqui' AND status = 'active' ORDER BY id LIMIT 1");
    if (senior) await issueTranscript(senior.id, 'provisional', controller);
    return GRADUATED;
  });
}

/** Closed terms, sections, registrations, results, GPA and standing of the batch. */
async function history({ rows, one, exec, add, transaction }) {
  for (const [code, starts, ends] of YEARS) await exec("INSERT IGNORE INTO academic_years (code, starts_on, ends_on, status) VALUES (:code, :starts, :ends, 'closed')", { code, starts, ends });
  for (const [code, name, type, year, starts, ends, lastClass, publish] of OLD_TERMS) {
    await exec(`INSERT IGNORE INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, classes_end_on, result_publish_on, status, timetable_published)
      SELECT id, :code, :name, :type, :starts, :ends, :starts, :lastClass, :publish, 'closed', 1 FROM academic_years WHERE code = :year`, { code, name, type, year, starts, ends, lastClass, publish });
  }
  const terms = new Map((await rows("SELECT id, code, DATE_FORMAT(starts_on, '%Y-%m-%d') AS starts FROM terms WHERE code IN (:codes)", { codes: TERM_ORDER })).map((row) => [row.code, row]));
  const program = await one("SELECT id FROM programs WHERE code = 'BSCS'");
  const curriculum = await one("SELECT id FROM curricula WHERE code = 'BSCS-2025'");
  if (terms.size !== TERM_ORDER.length || !program || !curriculum) throw new Error('needs the terms FA24 to SP26 and the BSCS scheme');
  const courses = await rows(`SELECT cc.semester_number AS semester, cc.elective_group_id AS elective, c.id, c.code, c.department_id, c.credit_hours_theory + c.credit_hours_lab AS credits
    FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id WHERE cc.curriculum_id = :id AND (cc.elective_group_id IS NULL OR c.code IN ('CS-421', 'CS-424')) ORDER BY cc.semester_number, cc.sort_order, c.code`, { id: curriculum.id });
  const bands = await rows('SELECT letter, min_percent, grade_point FROM grading_scheme_bands WHERE grading_scheme_id = 1 ORDER BY min_percent DESC');
  const teachers = await rows("SELECT id, department_id, user_id FROM employees WHERE is_faculty = 1 AND status = 'active' AND user_id IS NOT NULL ORDER BY id");
  const registrar = await one("SELECT id FROM users WHERE username = 'registrar'");
  const batchId = await add("INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:program, :curriculum, :term, 'BSCS-FA22', 'BSCS Fall 2022 intake', 'active')", { program: program.id, curriculum: curriculum.id, term: terms.get('FA22').id });
  const groupId = await add("INSERT INTO batch_sections (batch_id, code, capacity, shift) VALUES (:batchId, 'A', 40, 'morning')", { batchId });

  const sections = [];
  for (const [index, course] of courses.entries()) {
    const own = teachers.filter((row) => Number(row.department_id) === Number(course.department_id)); const teacher = (own.length ? own : teachers)[index % (own.length || teachers.length)];
    const term = terms.get(TERM_ORDER[course.semester - 1]);
    const offering = await add("INSERT INTO course_offerings (term_id, course_id, department_id, offered_for_batch_id, status) VALUES (:term, :course, :department, :batchId, 'closed')", { term: term.id, course: course.id, department: course.department_id, batchId });
    const id = await add(`INSERT INTO class_sections (course_offering_id, code, batch_section_id, max_seats, enrolled_count, instructor_employee_id, grading_scheme_id, delivery, status)
      VALUES (:offering, 'A', :groupId, 40, :count, :teacher, 1, 'in_person', 'active')`, { offering, groupId, count: STUDENTS.length, teacher: teacher.id });
    await add("INSERT INTO section_results (class_section_id, status, submitted_by) VALUES (:id, 'locked', :user)", { id, user: teacher.user_id });
    sections.push({ ...course, id, termId: term.id, starts: term.starts });
  }

  const hash = await demoPasswordHash();
  for (const [index, [fullName, fatherName, gender, average, , clearance]] of STUDENTS.entries()) {
    const registrationNo = `NBU-FA22-${String(101 + index).padStart(6, '0')}`;
    const email = `${fullName.toLowerCase().replace(/[^a-z]+/g, '.')}.f22@students.northbridge.edu.pk`; const cnic = `35202-${String(3301457 + index * 91_373).padStart(7, '0')}-${gender === 'female' ? 2 * index : 2 * index + 1}`.replace(/-(\d)\d$/, '-$1');
    const userId = await add(`INSERT INTO users (public_id, username, email, personal_email, phone, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :email, :phone, :fullName, :hash, 0, 'active')`,
      { publicId: publicId(), username: registrationNo, email, phone: `0333-${4100200 + index * 1717}`, fullName, hash });
    const id = await add(`INSERT INTO students (public_id, user_id, registration_no, roll_no, admission_source, program_id, batch_id, batch_section_id, admission_term_id, full_name, father_name, cnic_ciphertext, cnic_hash, cnic_masked, dob, gender,
        nationality, domicile, personal_email, address, status, academic_standing)
      VALUES (:publicId, :userId, :no, :no, 'import', :program, :batchId, :groupId, :term, :fullName, :fatherName, :cipher, :cnicHash, :masked, :dob, :gender, 'Pakistani', 'Punjab', :email, :address, 'active', 'good')`,
    { publicId: publicId(), userId, no: registrationNo, program: program.id, batchId, groupId, term: terms.get('FA22').id, fullName, fatherName, cipher: encryptField(cnic), cnicHash: hashField(cnic), masked: maskCnic(cnic),
      dob: `2004-0${1 + index}-1${index}`, gender, email, address: JSON.stringify({ current: `House ${21 + index * 7}, Block ${'ABCDEF'[index]}, Johar Town, Lahore`, city: 'Lahore' }) });
    const guardian = await add("INSERT INTO guardians (public_id, full_name, relation, phone) VALUES (:publicId, :name, 'father', :phone)", { publicId: publicId(), name: fatherName, phone: `0300-${8120300 + index * 2311}` });
    await exec('INSERT INTO student_guardians (student_id, guardian_id, is_primary, is_emergency_contact) VALUES (:id, :guardian, 1, 1)', { id, guardian });
    await exec("INSERT INTO student_status_history (student_id, from_status, to_status, reason, effective_on) VALUES (:id, NULL, 'active', 'Enrolled (from the previous records system)', '2022-09-05')", { id });

    let points = 0; let credits = 0; let earned = 0;
    for (const [semesterIndex, code] of TERM_ORDER.entries()) {
      const termId = terms.get(code).id; let termPoints = 0; let termCredits = 0; let termEarned = 0; let hasFail = false;
      await exec("INSERT INTO student_terms (student_id, term_id, semester_no, status, activated_by, note) VALUES (:id, :termId, :semester, 'completed', :user, 'Completed')", { id, termId, semester: semesterIndex + 1, user: registrar?.id ?? null });
      for (const [courseIndex, section] of sections.filter((row) => Number(row.semester) === semesterIndex + 1).entries()) {
        const failed = clearance === 'none' && section.code === 'CS-411';
        const percent = failed ? 41 : Math.max(52, Math.min(97, average + ((index * 5 + courseIndex * 7 + semesterIndex * 3) % 13) - 6));
        const band = bands.find((row) => percent >= Number(row.min_percent)); const gradePoint = Number(band.grade_point); const hours = Number(section.credits);
        const enrollment = await add(`INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status, registered_at) VALUES (:id, :section, :termId, 'regular', 'completed', :at)`, { id, section: section.id, termId, at: `${section.starts} 10:00:00` });
        await exec(`INSERT INTO student_course_results (student_enrollment_id, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status) VALUES (:enrollment, :percent, :letter, :gradePoint, :quality, :hours, :passed, 'published')`,
          { enrollment, percent, letter: band.letter, gradePoint, quality: Math.round(gradePoint * hours * 100) / 100, hours, passed: Number(gradePoint > 0) });
        termPoints += gradePoint * hours; termCredits += hours; if (gradePoint > 0) termEarned += hours; else hasFail = true;
      }
      points += termPoints; credits += termCredits; earned += termEarned;
      const sgpa = Math.round((termPoints / termCredits) * 100) / 100; const cgpa = Math.round((points / credits) * 100) / 100;
      await exec('INSERT INTO term_results (student_id, term_id, attempted_credits, earned_credits, sgpa, cgpa) VALUES (:id, :termId, :termCredits, :termEarned, :sgpa, :cgpa)', { id, termId, termCredits, termEarned, sgpa, cgpa });
      await exec('UPDATE students SET cgpa = :cgpa, earned_credits = :earned WHERE id = :id', { id, cgpa, earned });
      await applyTermStanding(id, termId, { sgpa, cgpa, credits: termCredits, hasFail }, transaction);
    }
  }
  return `${STUDENTS.length} students, ${sections.length} courses`;
}
