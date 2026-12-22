import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { hashPassword, publicId } from '../../modules/identity/crypto.js';
import { encryptField, hashField, maskCnic } from '../../shared/lib/secureField.js';
import { applyTermStanding } from '../../modules/students/index.js';

/**
 * Senior students with real history (docs/13 §8.0 data-entry rehearsal; feeds Registration §6.0 and Exams §9.0).
 *   • Closed terms FA24, SP25, FA25, SP26 (academic years 2024-25, 2025-26).
 *   • Batches BSCS-FA24 (now semester 5), BSCS-FA25 and BSSE-FA25 (now semester 3), each with section A.
 *   • 22 students. For every past semester: curriculum courses offered, enrolled, graded on the HEC scale and published,
 *     term results (SGPA / CGPA, best attempt counts) and academic standing applied by the same rule Exams will use.
 *   • One failed course already repeated (Faizan), one failed course not yet repeated (Hira), weak students on probation.
 *   • FA26 (status exams): semester courses registered with attendance marked — one student is below 75% in one course.
 *   • SP27 is not activated for seniors, so Term activation (A-412) has real work.
 * Demo staff: `registrar` (Registrar) and `student.affairs` (Student Affairs) for two-person discipline decisions.
 * Deterministic (seeded random) and skipped when BSCS-FA24 exists.
 */
export const productionSafe = false;

const rows = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const exec = (sequelize, sql, replacements = {}) => sequelize.query(sql, { replacements });
const insert = async (sequelize, sql, replacements) => (await sequelize.query(sql, { replacements, type: QueryTypes.INSERT }))[0];

function random(seed) { // mulberry32
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');

const TERMS = [
  { code: 'FA24', name: 'Fall 2024', type: 'fall', year: '2024-25', starts: '2024-09-02', ends: '2025-01-17', classes: ['2024-09-02', '2024-12-20'], publish: '2025-01-31' },
  { code: 'SP25', name: 'Spring 2025', type: 'spring', year: '2024-25', starts: '2025-02-10', ends: '2025-06-27', classes: ['2025-02-10', '2025-06-06'], publish: '2025-07-04' },
  { code: 'FA25', name: 'Fall 2025', type: 'fall', year: '2025-26', starts: '2025-09-01', ends: '2026-01-16', classes: ['2025-09-01', '2025-12-19'], publish: '2026-01-30' },
  { code: 'SP26', name: 'Spring 2026', type: 'spring', year: '2025-26', starts: '2026-02-09', ends: '2026-06-26', classes: ['2026-02-09', '2026-06-05'], publish: '2026-07-03' },
];
const YEARS = [{ code: '2024-25', starts: '2024-08-01', ends: '2025-07-31' }, { code: '2025-26', starts: '2025-08-01', ends: '2026-07-31' }];

/** ability = mean percentage per semester; fail = [semester, course index] forced to F; repeatIn = semester where it is repeated. */
const BATCHES = [
  { code: 'BSCS-FA24', program: 'BSCS', curriculum: 'BSCS-2025', intake: 'FA24', serial: 101, students: [
    ['Ayesha Siddiqui', 'Kamran Siddiqui', 'female', [88, 90, 87, 89]],
    ['Usman Tariq', 'Tariq Mahmood', 'male', [73, 75, 72, 76]],
    ['Maham Akhtar', 'Javed Akhtar', 'female', [79, 81, 78, 80]],
    ['Bilal Ahmed', 'Nasir Ahmed', 'male', [55, 60, 66, 68]],
    ['Sana Malik', 'Arshad Malik', 'female', [70, 68, 72, 71]],
    ['Hamza Riaz', 'Riaz Hussain', 'male', [66, 64, 69, 67]],
    ['Iqra Nadeem', 'Nadeem Abbas', 'female', [82, 84, 85, 83]],
    ['Faizan Ali', 'Liaquat Ali', 'male', [62, 63, 65, 64], { fail: [1, 0], repeatIn: 3 }],
  ] },
  { code: 'BSCS-FA25', program: 'BSCS', curriculum: 'BSCS-2025', intake: 'FA25', serial: 101, students: [
    ['Noor Fatima', 'Shahid Iqbal', 'female', [85, 87]],
    ['Abdullah Khan', 'Saleem Khan', 'male', [72, 70]],
    ['Rimsha Aslam', 'Muhammad Aslam', 'female', [77, 79]],
    ['Talha Mehmood', 'Khalid Mehmood', 'male', [54, 56]],
    ['Areeba Shah', 'Syed Imtiaz Shah', 'female', [68, 70]],
    ['Daniyal Raza', 'Raza Haider', 'male', [80, 78]],
    ['Hira Batool', 'Ghulam Abbas', 'female', [64, 62], { fail: [2, 1] }],
    ['Saad Hussain', 'Altaf Hussain', 'male', [71, 73]],
  ] },
  { code: 'BSSE-FA25', program: 'BSSE', curriculum: 'BSSE-2025', intake: 'FA25', serial: 101, students: [
    ['Laiba Imran', 'Imran Yousaf', 'female', [83, 85]],
    ['Shayan Qureshi', 'Asif Qureshi', 'male', [69, 67]],
    ['Mariam Zafar', 'Zafar Iqbal', 'female', [75, 77]],
    ['Ahmed Farooq', 'Umar Farooq', 'male', [60, 63]],
    ['Zoya Kamran', 'Kamran Butt', 'female', [78, 80]],
    ['Umer Saleem', 'Saleem Akhtar', 'male', [65, 66]],
  ] },
];

async function staffUser(sequelize, { username, fullName, role }) {
  const [existing] = await rows(sequelize, 'SELECT id FROM users WHERE username = :username', { username });
  if (existing) return existing.id;
  const hash = await hashPassword(config.admin.password ?? 'ChangeMe-Dev-2026');
  const userId = await insert(sequelize, `INSERT INTO users (public_id, username, email, password_hash, full_name, status, must_change_password) VALUES (:publicId, :username, :email, :hash, :fullName, 'active', 0)`,
    { publicId: publicId(), username, email: `${username}@northbridge.edu.pk`, hash, fullName });
  await exec(sequelize, "INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :userId, id, 'global', 0 FROM roles WHERE code = :role", { userId, role });
  return userId;
}

export async function run(sequelize) {
  try { await seed(sequelize); } catch (error) { await cleanup(sequelize); throw error; }
}

const BATCH_CODES = BATCHES.map((batch) => batch.code);
/** Removes everything this seed creates (used when a run fails half-way, so the next run starts clean). */
export async function cleanup(sequelize) {
  const batchIds = (await rows(sequelize, 'SELECT id FROM batches WHERE code IN (:codes)', { codes: BATCH_CODES })).map((row) => row.id);
  const termIds = (await rows(sequelize, 'SELECT id FROM terms WHERE code IN (:codes)', { codes: TERMS.map((term) => term.code) })).map((row) => row.id);
  if (batchIds.length) {
    const ids = (await rows(sequelize, 'SELECT id, user_id FROM students WHERE batch_id IN (:batchIds)', { batchIds }));
    const studentIds = ids.map((row) => row.id); const userIds = ids.map((row) => row.userId ?? row.user_id);
    const sectionIds = (await rows(sequelize, 'SELECT cs.id FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.offered_for_batch_id IN (:batchIds)', { batchIds })).map((row) => row.id);
    if (studentIds.length) {
      for (const sql of ['DELETE m FROM attendance_marks m JOIN student_enrollments e ON e.id = m.student_enrollment_id WHERE e.student_id IN (:studentIds)',
        'DELETE r FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id WHERE e.student_id IN (:studentIds)',
        'DELETE FROM student_enrollments WHERE student_id IN (:studentIds)', 'DELETE FROM term_results WHERE student_id IN (:studentIds)',
        'DELETE FROM academic_standing_history WHERE student_id IN (:studentIds)', 'DELETE FROM student_terms WHERE student_id IN (:studentIds)',
        'DELETE g, sg FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id IN (:studentIds)',
        'DELETE FROM student_status_history WHERE student_id IN (:studentIds)', 'DELETE FROM students WHERE id IN (:studentIds)']) await exec(sequelize, sql, { studentIds });
      await exec(sequelize, 'DELETE FROM auth_sessions WHERE user_id IN (:userIds)', { userIds });
      await exec(sequelize, 'DELETE FROM users WHERE id IN (:userIds)', { userIds });
    }
    if (sectionIds.length) {
      await exec(sequelize, 'DELETE m FROM attendance_marks m JOIN attendance_sessions a ON a.id = m.attendance_session_id WHERE a.class_section_id IN (:sectionIds)', { sectionIds });
      for (const sql of ['DELETE FROM attendance_sessions WHERE class_section_id IN (:sectionIds)', 'DELETE FROM section_results WHERE class_section_id IN (:sectionIds)', 'DELETE FROM class_sections WHERE id IN (:sectionIds)']) await exec(sequelize, sql, { sectionIds });
    }
    await exec(sequelize, 'DELETE FROM course_offerings WHERE offered_for_batch_id IN (:batchIds)', { batchIds });
    await exec(sequelize, 'DELETE FROM batch_sections WHERE batch_id IN (:batchIds)', { batchIds });
    await exec(sequelize, 'DELETE FROM batches WHERE id IN (:batchIds)', { batchIds });
  }
  if (termIds.length) await exec(sequelize, 'DELETE FROM terms WHERE id IN (:termIds) AND NOT EXISTS (SELECT 1 FROM course_offerings o WHERE o.term_id = terms.id)', { termIds });
  await exec(sequelize, "DELETE FROM academic_years WHERE code IN ('2024-25','2025-26') AND NOT EXISTS (SELECT 1 FROM terms t WHERE t.academic_year_id = academic_years.id)");
}

async function seed(sequelize) {
  const registrar = await staffUser(sequelize, { username: 'registrar', fullName: 'Nadeem Akhtar', role: 'REGISTRAR' });
  await staffUser(sequelize, { username: 'student.affairs', fullName: 'Rabia Anwar', role: 'STUDENT_AFFAIRS' });
  if ((await rows(sequelize, "SELECT id FROM batches WHERE code = 'BSCS-FA24'")).length) { console.log('  senior students: already present'); return; }

  const rand = random(20261222);
  const bands = await rows(sequelize, 'SELECT letter, min_percent, grade_point FROM grading_scheme_bands WHERE grading_scheme_id = 1 ORDER BY min_percent DESC');
  const grade = (percent) => bands.find((band) => percent >= Number(band.min_percent)) ?? bands.at(-1);
  const studentHash = await hashPassword(config.admin.password ?? 'ChangeMe-Dev-2026');
  const faculty = await rows(sequelize, "SELECT id, department_id, user_id FROM employees WHERE is_faculty = 1 AND status = 'active' ORDER BY id");
  const teacherFor = (departmentId, index) => { const pool = faculty.filter((row) => Number(row.departmentId ?? row.department_id) === Number(departmentId)); const list = pool.length ? pool : faculty; return list[index % list.length]; };

  // Years and closed terms
  const termIds = {};
  for (const year of YEARS) {
    await exec(sequelize, "INSERT IGNORE INTO academic_years (code, starts_on, ends_on, status) VALUES (:code, :starts, :ends, 'closed')", year);
  }
  for (const term of TERMS) {
    const [year] = await rows(sequelize, 'SELECT id FROM academic_years WHERE code = :code', { code: term.year });
    await exec(sequelize, `INSERT IGNORE INTO terms (academic_year_id, code, name, term_type, starts_on, ends_on, classes_start_on, classes_end_on, result_publish_on, timetable_published, status)
      VALUES (:yearId, :code, :name, :type, :starts, :ends, :classStart, :classEnd, :publish, 1, 'closed')`, { yearId: year.id, ...term, classStart: term.classes[0], classEnd: term.classes[1] });
    termIds[term.code] = (await rows(sequelize, 'SELECT id FROM terms WHERE code = :code', { code: term.code }))[0].id;
  }
  const [fa26] = await rows(sequelize, "SELECT id, classes_start_on FROM terms WHERE code = 'FA26'");
  termIds.FA26 = fa26.id;
  const termOrder = ['FA24', 'SP25', 'FA25', 'SP26', 'FA26'];

  const sectionCache = new Map(); // `${termCode}:${courseId}:${batchId}` → class section id
  async function sectionFor(termCode, course, batch, batchSectionId, teacherIndex, past) {
    const key = `${termCode}:${course.courseId}:${batch.id}`;
    if (sectionCache.has(key)) return sectionCache.get(key);
    const offeringId = await insert(sequelize, `INSERT INTO course_offerings (term_id, course_id, department_id, offered_for_batch_id, status) VALUES (:termId, :courseId, :departmentId, :batchId, :status)`,
      { termId: termIds[termCode], courseId: course.courseId, departmentId: course.departmentId, batchId: batch.id, status: past ? 'closed' : 'open' });
    const teacher = teacherFor(course.departmentId, teacherIndex);
    const sectionId = await insert(sequelize, `INSERT INTO class_sections (course_offering_id, code, batch_section_id, max_seats, enrolled_count, instructor_employee_id, grading_scheme_id, delivery, status)
      VALUES (:offeringId, 'A', :batchSectionId, 40, 0, :teacher, 1, 'in_person', 'active')`, { offeringId, batchSectionId, teacher: teacher?.id ?? null });
    await exec(sequelize, 'INSERT INTO section_results (class_section_id, status, submitted_by) VALUES (:sectionId, :status, :submittedBy)', { sectionId, status: past ? 'locked' : 'draft', submittedBy: past ? teacher?.userId ?? teacher?.user_id ?? null : null });
    const entry = { id: sectionId, teacherUserId: teacher?.userId ?? teacher?.user_id ?? null };
    sectionCache.set(key, entry);
    return entry;
  }

  let created = 0;
  for (const spec of BATCHES) {
    const [program] = await rows(sequelize, 'SELECT id, department_id FROM programs WHERE code = :code', { code: spec.program });
    const [curriculum] = await rows(sequelize, 'SELECT id FROM curricula WHERE code = :code', { code: spec.curriculum });
    const batchId = await insert(sequelize, `INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:programId, :curriculumId, :intakeId, :code, :name, 'active')`,
      { programId: program.id, curriculumId: curriculum.id, intakeId: termIds[spec.intake], code: spec.code, name: `${spec.program} ${TERMS.find((term) => term.code === spec.intake).name} intake` });
    const batch = { id: batchId };
    const batchSectionId = await insert(sequelize, "INSERT INTO batch_sections (batch_id, code, capacity, shift) VALUES (:batchId, 'A', 40, 'morning')", { batchId });
    const courses = await rows(sequelize, `SELECT cc.semester_number AS semester, cc.sort_order, c.id AS courseId, c.code, c.department_id AS departmentId, c.credit_hours_theory + c.credit_hours_lab AS credits
      FROM curriculum_courses cc JOIN courses c ON c.id = cc.course_id WHERE cc.curriculum_id = :curriculumId AND cc.elective_group_id IS NULL ORDER BY cc.semester_number, cc.sort_order, c.code`, { curriculumId: curriculum.id });
    const firstTerm = termOrder.indexOf(spec.intake);

    for (const [index, [fullName, fatherName, gender, ability, extra = {}]] of spec.students.entries()) {
      const registrationNo = `NBU-${spec.intake}-${String(spec.serial + index + (spec.code.startsWith('BSSE') ? 50 : 0)).padStart(6, '0')}`;
      const email = `${slug(fullName)}.${registrationNo.slice(-3)}@students.northbridge.edu.pk`;
      const userId = await insert(sequelize, `INSERT INTO users (public_id, username, email, personal_email, phone, full_name, password_hash, must_change_password, status) VALUES (:publicId, :username, :email, :email, :phone, :fullName, :hash, 0, 'active')`,
        { publicId: publicId(), username: registrationNo, email, phone: `03${String(10 + index)}-${String(4000000 + Math.floor(rand() * 999999)).padStart(7, '0')}`, fullName, hash: studentHash });
      const cnic = `3520${1 + (index % 3)}-${String(1000000 + Math.floor(rand() * 8999999))}-${gender === 'female' ? 2 * Math.floor(rand() * 5) : 2 * Math.floor(rand() * 5) + 1}`;
      const birthYear = Number(spec.intake.slice(2)) + 2000 - 18;
      const studentId = await insert(sequelize, `INSERT INTO students (public_id, user_id, registration_no, roll_no, application_id, admission_source, program_id, batch_id, batch_section_id, admission_term_id,
        full_name, father_name, cnic_ciphertext, cnic_hash, cnic_masked, dob, gender, nationality, domicile, phone, personal_email, address, status, academic_standing)
        VALUES (:publicId, :userId, :reg, :reg, NULL, 'import', :programId, :batchId, :batchSectionId, :intakeId, :fullName, :fatherName, :cipher, :hash, :masked, :dob, :gender, 'Pakistani', 'Punjab', :phone, :email, :address, 'active', 'good')`, {
        publicId: publicId(), userId, reg: registrationNo, programId: program.id, batchId, batchSectionId, intakeId: termIds[spec.intake], fullName, fatherName,
        cipher: encryptField(cnic), hash: hashField(cnic), masked: maskCnic(cnic), dob: `${birthYear}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 27)).padStart(2, '0')}`,
        gender, phone: null, email, address: JSON.stringify({ current: `House ${10 + Math.floor(rand() * 400)}, Block ${'ABCDEFGH'[Math.floor(rand() * 8)]}, ${['Johar Town', 'Model Town', 'Gulberg III', 'Wapda Town', 'DHA Phase 5', 'Township'][index % 6]}, Lahore` }),
      });
      const guardianId = await insert(sequelize, "INSERT INTO guardians (public_id, full_name, relation, phone) VALUES (:publicId, :name, 'father', :phone)", { publicId: publicId(), name: fatherName, phone: `0300-${String(1000000 + Math.floor(rand() * 8999999))}` });
      await exec(sequelize, 'INSERT INTO student_guardians (student_id, guardian_id, is_primary, is_emergency_contact) VALUES (:studentId, :guardianId, 1, 1)', { studentId, guardianId });
      await exec(sequelize, "INSERT INTO student_status_history (student_id, from_status, to_status, reason, effective_on) VALUES (:studentId, NULL, 'active', 'Enrolled (migrated from the previous records system)', :on)", { studentId, on: TERMS[firstTerm].starts });

      const best = new Map(); // courseId → { gp, credits, passed }
      const pastSemesters = ability.length;
      for (let semester = 1; semester <= pastSemesters + 1; semester += 1) {
        const termCode = termOrder[firstTerm + semester - 1];
        const current = semester > pastSemesters; // FA26
        await exec(sequelize, 'INSERT INTO student_terms (student_id, term_id, semester_no, status, activated_by, note) VALUES (:studentId, :termId, :semester, :status, :registrar, :note)',
          { studentId, termId: termIds[termCode], semester, status: current ? 'activated' : 'completed', registrar, note: current ? 'Term activation' : 'Completed' });
        const load = courses.filter((course) => Number(course.semester) === semester).map((course) => ({ ...course, type: 'regular' }));
        if (extra.repeatIn === semester) { const failed = courses.filter((course) => Number(course.semester) === extra.fail[0])[extra.fail[1]]; load.push({ ...failed, type: 'repeat' }); }
        let attempted = 0; let quality = 0; let hasFail = false;
        for (const [courseIndex, course] of load.entries()) {
          const section = await sectionFor(termCode, course, batch, batchSectionId, courseIndex, !current);
          const enrollmentId = await insert(sequelize, `INSERT INTO student_enrollments (student_id, class_section_id, term_id, enrollment_type, status, registered_at) VALUES (:studentId, :sectionId, :termId, :type, :status, :at)`,
            { studentId, sectionId: section.id, termId: termIds[termCode], type: course.type, status: current ? 'registered' : 'completed', at: `${TERMS[Math.min(firstTerm + semester - 1, 3)].starts} 10:00:00` });
          await exec(sequelize, 'UPDATE class_sections SET enrolled_count = enrolled_count + 1 WHERE id = :id', { id: section.id });
          if (current) { course.enrollmentId = enrollmentId; course.sectionId = section.id; course.teacherUserId = section.teacherUserId; continue; }
          const forcedFail = extra.fail && extra.fail[0] === semester && extra.fail[1] === courseIndex && course.type === 'regular';
          const percent = forcedFail ? 38 + Math.floor(rand() * 8) : Math.max(35, Math.min(97, Math.round(ability[semester - 1] + (rand() - 0.5) * 16 + (course.type === 'repeat' ? 6 : 0))));
          const band = grade(percent);
          const gp = Number(band.gradePoint ?? band.grade_point);
          const credits = Number(course.credits);
          await exec(sequelize, `INSERT INTO student_course_results (student_enrollment_id, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status) VALUES (:enrollmentId, :percent, :letter, :gp, :qp, :credits, :passed, 'published')`,
            { enrollmentId, percent, letter: band.letter, gp, qp: Math.round(gp * credits * 100) / 100, credits, passed: gp > 0 ? 1 : 0 });
          attempted += credits; quality += gp * credits; if (gp === 0) hasFail = true;
          const prior = best.get(course.courseId);
          if (!prior || gp > prior.gp) best.set(course.courseId, { gp, credits, passed: gp > 0 });
        }
        if (current) { await seedAttendance(sequelize, load, termIds.FA26, fa26.classesStartOn ?? fa26.classes_start_on, ability.at(-1), rand, index); continue; }
        const all = [...best.values()];
        const totalCredits = all.reduce((sum, row) => sum + row.credits, 0);
        const cgpa = Math.round((all.reduce((sum, row) => sum + row.gp * row.credits, 0) / totalCredits) * 100) / 100;
        const sgpa = Math.round((quality / attempted) * 100) / 100;
        const earned = all.filter((row) => row.passed).reduce((sum, row) => sum + row.credits, 0);
        await exec(sequelize, 'INSERT INTO term_results (student_id, term_id, attempted_credits, earned_credits, sgpa, cgpa) VALUES (:studentId, :termId, :attempted, :earned, :sgpa, :cgpa)',
          { studentId, termId: termIds[termCode], attempted, earned, sgpa, cgpa });
        await exec(sequelize, 'UPDATE students SET cgpa = :cgpa, earned_credits = :earned WHERE id = :studentId', { cgpa, earned, studentId });
        const standing = await applyTermStanding(studentId, termIds[termCode], { sgpa, cgpa, credits: attempted, hasFail });
        // A mid-history dismissal recommendation was decided by the committee: continue on probation.
        if (standing === 'dismissal_recommended' && semester < pastSemesters) {
          await exec(sequelize, "INSERT INTO academic_standing_history (student_id, term_id, cgpa, standing, source, note, decided_by) VALUES (:studentId, :termId, :cgpa, 'probation', 'registrar', 'Academic committee allowed one more term on probation with a reduced load', :registrar)",
            { studentId, termId: termIds[termCode], cgpa, registrar });
          await exec(sequelize, "UPDATE students SET academic_standing = 'probation' WHERE id = :studentId", { studentId });
        }
      }
      created += 1;
    }
  }
  console.log(`  senior students: ${created} with ${TERMS.length} closed terms of history; FA26 registered with attendance`);
}

/** FA26 attendance: two sessions a week for 12 weeks per section; one weak student falls below 75% in their first course,
 *  and Saad Hussain (ability 73) has exactly 17 of 24 (70.8%) in his second — the condonable band (RG14). */
async function seedAttendance(sequelize, load, termId, classesStart, ability, rand, studentIndex) {
  for (const [courseIndex, course] of load.entries()) {
    const sessions = await rows(sequelize, 'SELECT id FROM attendance_sessions WHERE class_section_id = :sectionId ORDER BY session_date', { sectionId: course.sectionId });
    if (!sessions.length) {
      const start = new Date(`${String(classesStart).slice(0, 10)}T00:00:00Z`);
      for (let week = 0; week < 12; week += 1) {
        for (const offset of [courseIndex % 3, (courseIndex % 3) + 2]) {
          const day = new Date(start.getTime() + (week * 7 + offset) * 86_400_000).toISOString().slice(0, 10);
          const hour = 8 + (courseIndex % 5);
          sessions.push({ id: await insert(sequelize, "INSERT INTO attendance_sessions (class_section_id, session_date, start_time, end_time, topic, marked_by, status) VALUES (:sectionId, :day, :start, :end, :topic, :markedBy, 'submitted')",
            { sectionId: course.sectionId, day, start: `${String(hour).padStart(2, '0')}:30:00`, end: `${String(hour + 1).padStart(2, '0')}:20:00`, topic: `Week ${week + 1} lecture`, markedBy: course.teacherUserId }) });
        }
      }
    }
    const shortfall = ability < 62 && courseIndex === 0; // below the 75% line
    const absentChance = shortfall ? 0.34 : ability >= 80 ? 0.03 : 0.08;
    const condonable = ability === 73 && courseIndex === 1;
    for (const [sessionIndex, session] of sessions.entries()) {
      const roll = rand();
      const status = condonable ? (sessionIndex % 3 === 1 && sessionIndex < 21 ? 'absent' : 'present') : roll < absentChance ? 'absent' : roll < absentChance + 0.04 ? 'late' : 'present';
      await exec(sequelize, 'INSERT INTO attendance_marks (attendance_session_id, student_enrollment_id, status) VALUES (:sessionId, :enrollmentId, :status)', { sessionId: session.id, enrollmentId: course.enrollmentId, status });
    }
    void studentIndex;
  }
}
