import { publicId } from '../../modules/identity/crypto.js';
import { QueryTypes } from 'sequelize';
import { insert } from './helpers.js';

/**
 * Development demo data — an admissions pipeline to walk through (docs/01 §admissions flow):
 * online and walk-in applications at every early stage, with documents, qualifications and timelines,
 * plus two weeks of website / walk-in leads. Demo applicant accounts get an unusable password hash (no sign-in).
 */
export const productionSafe = false;

const DEMO_DOMAIN = 'demo.northbridge.edu.pk';

// [name, gender, city, guardian, relation, matric %, inter %, first choice, second choice, status, channel, feePaid]
const APPLICANTS = [
  ['Ayesha Siddiqui', 'female', 'Lahore', 'Tariq Siddiqui', 'Father', 91, 86, 'BSCS', 'BSAI', 'eligible', 'online', true],
  ['Muhammad Hamza', 'male', 'Faisalabad', 'Khalid Mehmood', 'Father', 88, 82, 'BSSE', 'BSCS', 'eligible', 'walk_in', true],
  ['Fatima Zahra', 'female', 'Lahore', 'Nadia Parveen', 'Mother', 94, 90, 'BSAI', 'BSCS', 'eligible', 'online', true],
  ['Ali Raza Khan', 'male', 'Multan', 'Imran Khan', 'Father', 79, 74, 'BBA', 'BSAF', 'eligible', 'online', true],
  ['Zainab Noor', 'female', 'Gujranwala', 'Shahid Noor', 'Father', 85, 81, 'BSPSY', 'BSENG', 'eligible', 'walk_in', true],
  ['Usman Ghani', 'male', 'Sialkot', 'Abdul Ghani', 'Father', 83, 77, 'BSCS', 'BSSE', 'under_scrutiny', 'online', true],
  ['Hira Batool', 'female', 'Lahore', 'Syed Ali Shah', 'Father', 90, 88, 'BSPH', 'BSPSY', 'under_scrutiny', 'online', true],
  ['Bilal Ahmed', 'male', 'Sheikhupura', 'Rashid Ahmed', 'Father', 76, 70, 'BSAF', 'BBA', 'under_scrutiny', 'walk_in', true],
  ['Maryam Javed', 'female', 'Kasur', 'Javed Iqbal', 'Father', 87, 84, 'BSMATH', 'BSCS', 'under_scrutiny', 'online', true],
  ['Hassan Ali', 'male', 'Lahore', 'Sajid Ali', 'Father', 81, 79, 'BSSE', 'BSAI', 'correction_requested', 'online', true],
  ['Iqra Shafiq', 'female', 'Okara', 'Muhammad Shafiq', 'Father', 72, 68, 'BSENG', 'BSPSY', 'correction_requested', 'walk_in', true],
  ['Saad Qureshi', 'male', 'Rawalpindi', 'Asif Qureshi', 'Father', 58, 41, 'BSCS', 'BSSE', 'ineligible', 'online', true],
  ['Amna Tariq', 'female', 'Lahore', 'Tariq Mehmood', 'Father', 89, 85, 'BSAI', 'BSSE', 'submitted', 'online', true],
  ['Daniyal Akram', 'male', 'Gujrat', 'Akram Butt', 'Father', 84, 80, 'BSCS', 'BSAI', 'submitted', 'walk_in', true],
  ['Sana Fatima', 'female', 'Faisalabad', 'Rubina Kausar', 'Mother', 86, 83, 'BBA', 'BSAF', 'submitted', 'online', false],
  ['Hamza Yousaf', 'male', 'Lahore', 'Yousaf Raza', 'Father', 78, 75, 'BSAF', 'BBA', 'submitted', 'online', false],
  ['Areeba Khalid', 'female', 'Sahiwal', 'Khalid Javed', 'Father', 92, 89, 'BSPH', 'BSMATH', 'submitted', 'walk_in', true],
  ['Taha Imran', 'male', 'Islamabad', 'Imran Saeed', 'Father', 80, 76, 'BSSE', 'BSCS', 'submitted', 'online', false],
];

const LEADS = [
  ['Rida Kamran', 'Lahore', 'BSCS', 'new', 'website', 0], ['Owais Farooq', 'Multan', 'BBA', 'new', 'website', 0], ['Laiba Aslam', 'Lahore', 'BSPSY', 'new', 'website', 1],
  ['Faizan Haider', 'Sialkot', 'BSAI', 'contacted', 'website', 1], ['Mahnoor Ali', 'Lahore', 'BSPH', 'contacted', 'walk_in', 2], ['Arslan Shah', 'Gujranwala', 'BSSE', 'interested', 'website', 3],
  ['Noor ul Ain', 'Faisalabad', 'BSENG', 'new', 'website', 3], ['Shahzaib Malik', 'Lahore', 'BSCS', 'applied', 'website', 4], ['Kinza Riaz', 'Kasur', 'BSAF', 'interested', 'phone', 5],
  ['Waleed Anwar', 'Okara', 'BBA', 'contacted', 'website', 6], ['Esha Rehman', 'Lahore', 'BSAI', 'applied', 'website', 7], ['Zohaib Iqbal', 'Rawalpindi', 'MSCS', 'interested', 'website', 8],
  ['Anaya Butt', 'Lahore', 'BSMATH', 'lost', 'website', 9], ['Fahad Mustafa', 'Sheikhupura', 'BSSE', 'contacted', 'walk_in', 10], ['Mehwish Saleem', 'Lahore', 'MBA', 'new', 'website', 11],
  ['Rayyan Nadeem', 'Islamabad', 'BSCS', 'applied', 'website', 12], ['Hafsa Irfan', 'Gujrat', 'BSPSY', 'interested', 'website', 13],
];

const STEPS = { submitted: [], under_scrutiny: ['under_scrutiny'], eligible: ['under_scrutiny', 'eligible'], correction_requested: ['under_scrutiny', 'correction_requested'], ineligible: ['under_scrutiny', 'ineligible'] };
const NOTES = {
  under_scrutiny: ['Documents are being checked by the admissions office.', true],
  eligible: ['All documents verified — eligible for the entry test.', true],
  correction_requested: ['Intermediate result card is unclear. Please bring the original to the admissions office.', true],
  ineligible: ['Intermediate marks are below the 50% minimum for this programme.', true],
};

const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
const daysAgo = (days, hour = 10) => { const date = new Date(); date.setDate(date.getDate() - days); date.setHours(hour, (days * 7) % 60, 0, 0); return date; };
const sql = (sequelize, query, replacements = {}) => sequelize.query(query, { replacements, type: QueryTypes.SELECT });

export async function run(sequelize) {
  const [{ seeded }] = await sql(sequelize, 'SELECT COUNT(*) AS seeded FROM applicant_accounts WHERE email LIKE :pattern', { pattern: `%@${DEMO_DOMAIN}` });
  if (Number(seeded) > 0) return;
  const [cycle] = await sql(sequelize, "SELECT id, code FROM admission_cycles WHERE status = 'open' ORDER BY closes_at LIMIT 1");
  if (!cycle) return;

  const programs = Object.fromEntries((await sql(sequelize, `SELECT cp.id, p.code, p.id AS program_id FROM admission_cycle_programs cp JOIN programs p ON p.id = cp.program_id WHERE cp.cycle_id = :cycleId`, { cycleId: cycle.id })).map((row) => [row.code, row]));
  const [openMerit] = await sql(sequelize, "SELECT id FROM quota_types WHERE status = 'active' ORDER BY id LIMIT 1");
  const documentTypes = await sql(sequelize, "SELECT id, is_mandatory FROM admission_document_types WHERE status = 'active' ORDER BY id");
  const [officer] = await sql(sequelize, "SELECT id FROM users WHERE status = 'active' ORDER BY id LIMIT 1");
  const [{ total }] = await sql(sequelize, 'SELECT COUNT(*) AS total FROM admission_applications WHERE cycle_id = :cycleId', { cycleId: cycle.id });
  let serial = Number(total);

  for (const [index, row] of APPLICANTS.entries()) {
    const [fullName, gender, city, guardianName, relation, matric, inter, first, second, status, channel, feePaid] = row;
    if (!programs[first] || !programs[second]) continue;
    const email = `${slug(fullName)}@${DEMO_DOMAIN}`;
    const phone = `03${String(10 + index).padStart(2, '0')}-${String(4521300 + index * 7919).slice(0, 7)}`;
    const submittedAt = daysAgo(12 - Math.floor(index * 0.6), 9 + (index % 7));
    const accountId = await insert(sequelize, 'applicant_accounts', { publicId: publicId(), email, phone, passwordHash: '!demo-account-no-sign-in', fullName, status: 'active' });
    serial += 1;
    const cnic = `35${String(201 + index).padStart(3, '0')}-${String(4012345 + index * 1311).slice(0, 7)}-${index % 10}`;
    const applicationId = await insert(sequelize, 'admission_applications', {
      publicId: publicId(), applicationNo: `APP-${cycle.code}-${String(serial).padStart(5, '0')}`, applicantAccountId: accountId, cycleId: cycle.id,
      channel, recordedBy: channel === 'walk_in' ? officer?.id ?? null : null,
      personal: { fullName, cnic, dateOfBirth: `${2006 + (index % 3)}-${String(1 + (index % 12)).padStart(2, '0')}-${String(3 + index).padStart(2, '0')}`, gender, email, phone, address: `House ${12 + index * 3}, Street ${2 + (index % 9)}, ${city}`, city },
      guardian: { name: guardianName, relation, phone: `0300-${String(7710000 + index * 3571).slice(0, 7)}`, occupation: ['Teacher', 'Businessman', 'Engineer', 'Civil servant', 'Doctor', 'Shopkeeper'][index % 6] },
      isInternational: 0, feeStatus: feePaid ? 'paid' : 'unpaid', feeReference: feePaid ? `CH-${cycle.code}-${String(10230 + index * 17)}` : null,
      status, submittedAt, decisionAt: ['eligible', 'ineligible'].includes(status) ? daysAgo(Math.max(1, 9 - index), 15) : null, createdAt: submittedAt, updatedAt: submittedAt,
    });
    await insert(sequelize, 'admission_application_preferences', { applicationId, cycleProgramId: programs[first].id, preferenceOrder: 1, quotaTypeId: openMerit.id });
    await insert(sequelize, 'admission_application_preferences', { applicationId, cycleProgramId: programs[second].id, preferenceOrder: 2, quotaTypeId: openMerit.id });
    for (const [level, percent, year, board] of [['matric', matric, 2022, 'BISE Lahore'], ['intermediate', inter, 2024, 'BISE Lahore']]) {
      await insert(sequelize, 'admission_application_qualifications', {
        applicationId, level, boardUniversity: board, institution: level === 'matric' ? `Govt. High School ${city}` : `Punjab College ${city}`, passingYear: year,
        rollNo: String(200000 + index * 113), totalMarks: 1100, obtainedMarks: Math.round(1100 * percent / 100), percent: Math.round(1100 * percent / 100) / 11,
      });
    }
    const verified = ['eligible', 'ineligible'].includes(status);
    for (const type of documentTypes) {
      const rejected = status === 'correction_requested' && type.is_mandatory && type === documentTypes.find((candidate) => candidate.is_mandatory);
      await insert(sequelize, 'admission_application_documents', {
        applicationId, documentTypeId: type.id, status: rejected ? 'rejected' : verified || (status === 'correction_requested' && type.is_mandatory) ? 'verified' : 'pending',
        reviewerId: verified || status === 'correction_requested' ? officer?.id ?? null : null, remarks: rejected ? 'Scan is unreadable — bring the original.' : null, isPublicRemark: rejected ? 1 : 0,
      });
    }
    await insert(sequelize, 'admission_application_events', {
      applicationId, fromStatus: null, toStatus: 'submitted', actorUserId: channel === 'walk_in' ? officer?.id ?? null : null, actorApplicantId: channel === 'online' ? accountId : null, isPublic: 1,
      note: channel === 'walk_in' ? `Application entered at the admissions office${feePaid ? '; processing fee received at the counter' : ''}.` : 'Application submitted online.', createdAt: submittedAt,
    });
    let from = 'submitted';
    for (const [step, to] of STEPS[status].entries()) {
      const at = new Date(submittedAt.getTime() + (step + 1) * 26 * 3600 * 1000);
      await insert(sequelize, 'admission_application_events', { applicationId, fromStatus: from, toStatus: to, actorUserId: officer?.id ?? null, note: NOTES[to][0], isPublic: Number(NOTES[to][1]), createdAt: at });
      from = to;
    }
  }

  for (const [name, city, programCode, status, source, age] of LEADS) {
    const created = daysAgo(age, 11 + (age % 6));
    await insert(sequelize, 'admission_leads', {
      name, email: `${slug(name)}@${DEMO_DOMAIN}`, phone: `0321-${String(5550000 + age * 4211 + name.length).slice(0, 7)}`, city,
      programInterestId: programs[programCode]?.program_id ?? null, message: `I would like to know the fee and eligibility for ${programCode}.`,
      source, status, assignedTo: status === 'new' ? null : officer?.id ?? null, createdAt: created, updatedAt: created,
    });
  }
}
