import { idsByCode, insert, isEmpty } from './helpers.js';

/** Development demo data: institution, faculties, departments, programmes, curricula, calendar. */
export const productionSafe = false;

const faculties = [
  ['FEC', 'Faculty of Engineering & Computing', 'Prof. Dr. Saima Qureshi', 'Building the engineers and computer scientists who will power Pakistan\'s digital economy.'],
  ['FBM', 'Faculty of Business & Management', 'Prof. Dr. Imran Hafeez', 'Entrepreneurial, ethical and data-driven business education with strong industry ties.'],
  ['FSC', 'Faculty of Sciences', 'Prof. Dr. Ayesha Siddiqui', 'Fundamental and applied research in mathematics, physics, chemistry and biosciences.'],
  ['FSSH', 'Faculty of Social Sciences & Humanities', 'Prof. Dr. Kamran Abbasi', 'Understanding people, societies and ideas through rigorous enquiry and dialogue.'],
  ['FHS', 'Faculty of Health Sciences', 'Prof. Dr. Nadia Rehman', 'Preparing compassionate, evidence-based health professionals for the community.'],
];

const departments = [
  ['CS', 'Department of Computer Science', 'FEC', 'Dr. Usman Tariq'],
  ['SE', 'Department of Software Engineering', 'FEC', 'Dr. Hina Javed'],
  ['EE', 'Department of Electrical Engineering', 'FEC', 'Dr. Faisal Mehmood'],
  ['BA', 'Department of Business Administration', 'FBM', 'Dr. Sana Malik'],
  ['AF', 'Department of Accounting & Finance', 'FBM', 'Dr. Ahmed Raza'],
  ['MATH', 'Department of Mathematics', 'FSC', 'Dr. Zainab Ali'],
  ['PHY', 'Department of Physics', 'FSC', 'Dr. Bilal Ahmad'],
  ['ENG', 'Department of English', 'FSSH', 'Dr. Maryam Khan'],
  ['PSY', 'Department of Psychology', 'FSSH', 'Dr. Omar Farooq'],
  ['PH', 'Department of Public Health', 'FHS', 'Dr. Rabia Aslam'],
];

// code, name, short, dept, level, years, semesters, credits, mode, featured, summary, careers
export const programs = [
  ['BSCS', 'BS Computer Science', 'BSCS', 'CS', 'BS', 4, 8, 133, 'morning', true, 'Algorithms, systems, AI and software development with a strong mathematical foundation.', ['Software Engineer', 'Data Scientist', 'Machine Learning Engineer', 'Systems Analyst']],
  ['BSAI', 'BS Artificial Intelligence', 'BSAI', 'CS', 'BS', 4, 8, 133, 'morning', true, 'Machine learning, deep learning, computer vision and responsible AI.', ['AI Engineer', 'ML Researcher', 'Computer Vision Engineer']],
  ['BSSE', 'BS Software Engineering', 'BSSE', 'SE', 'BS', 4, 8, 133, 'morning', true, 'Engineering reliable software at scale — requirements to deployment.', ['Software Engineer', 'QA Engineer', 'DevOps Engineer', 'Product Manager']],
  ['BSEE', 'BS Electrical Engineering', 'BSEE', 'EE', 'BS', 4, 8, 136, 'morning', false, 'PEC-accredited programme in power, electronics, communication and control.', ['Electrical Engineer', 'Power Systems Engineer', 'Embedded Systems Engineer']],
  ['BBA', 'Bachelor of Business Administration', 'BBA', 'BA', 'BBA', 4, 8, 130, 'morning', true, 'Management, marketing, finance and entrepreneurship with live industry projects.', ['Business Analyst', 'Marketing Manager', 'Entrepreneur', 'HR Specialist']],
  ['BSAF', 'BS Accounting & Finance', 'BSAF', 'AF', 'BS', 4, 8, 130, 'morning', false, 'Financial accounting, auditing, taxation and corporate finance.', ['Chartered Accountant track', 'Financial Analyst', 'Auditor']],
  ['BSMATH', 'BS Mathematics', 'BS Math', 'MATH', 'BS', 4, 8, 130, 'morning', false, 'Pure and applied mathematics with computing and statistics.', ['Data Analyst', 'Actuarial Analyst', 'Lecturer']],
  ['BSPHY', 'BS Physics', 'BS Physics', 'PHY', 'BS', 4, 8, 130, 'morning', false, 'Classical and modern physics with hands-on laboratory research.', ['Research Scientist', 'Medical Physicist', 'Lecturer']],
  ['BSENG', 'BS English (Language & Literature)', 'BS English', 'ENG', 'BS', 4, 8, 130, 'morning', false, 'Literature, linguistics and professional communication.', ['Content Strategist', 'Lecturer', 'Editor', 'Communications Officer']],
  ['BSPSY', 'BS Psychology', 'BS Psychology', 'PSY', 'BS', 4, 8, 130, 'morning', true, 'Clinical, counselling and organisational psychology with supervised practicum.', ['Clinical Psychologist', 'Counsellor', 'HR Specialist']],
  ['BSPH', 'BS Public Health', 'BS Public Health', 'PH', 'BS', 4, 8, 130, 'morning', false, 'Epidemiology, health policy and community health programmes.', ['Public Health Officer', 'Epidemiologist', 'NGO Programme Manager']],
  ['MSCS', 'MS Computer Science', 'MSCS', 'CS', 'MS', 2, 4, 30, 'evening', true, 'Advanced study and research in AI, data science and distributed systems.', ['Senior Software Engineer', 'Research Engineer', 'Lecturer']],
  ['MBA', 'Master of Business Administration', 'MBA', 'BA', 'MBA', 2, 4, 36, 'evening', true, 'Leadership and strategy for working professionals, in the evening.', ['General Manager', 'Consultant', 'Entrepreneur']],
  ['PHDCS', 'PhD Computer Science', 'PhD CS', 'CS', 'PHD', 3, 6, 54, 'morning', false, 'Doctoral research with HEC-approved supervisors.', ['Professor', 'Research Scientist']],
];

const genEd = [
  ['GE-101', 'Functional English', 3, 'gen_ed'], ['GE-102', 'Islamic Studies / Ethics', 2, 'gen_ed'], ['GE-103', 'Pakistan Studies', 2, 'gen_ed'],
  ['GE-104', 'Expository Writing', 3, 'gen_ed'], ['GE-105', 'Quantitative Reasoning', 3, 'gen_ed'], ['GE-106', 'Civics & Community Engagement', 2, 'gen_ed'],
];

export const curricula = {
  BSCS: [
    [['CS-101', 'Programming Fundamentals', 4], ['CS-102', 'Introduction to Computing', 3], ['MATH-101', 'Calculus & Analytical Geometry', 3], 'GE-101', 'GE-102'],
    [['CS-111', 'Object Oriented Programming', 4], ['CS-112', 'Digital Logic Design', 4], ['MATH-111', 'Discrete Structures', 3], 'GE-103', 'GE-104'],
    [['CS-201', 'Data Structures & Algorithms', 4], ['CS-202', 'Computer Organization & Assembly', 3], ['MATH-201', 'Linear Algebra', 3], ['MATH-202', 'Probability & Statistics', 3], 'GE-105'],
    [['CS-211', 'Database Systems', 4], ['CS-212', 'Operating Systems', 4], ['CS-213', 'Design & Analysis of Algorithms', 3], ['SE-211', 'Software Engineering', 3], 'GE-106'],
    [['CS-301', 'Computer Networks', 4], ['CS-302', 'Theory of Automata', 3], ['CS-303', 'Artificial Intelligence', 4], ['CS-304', 'Web Technologies', 3]],
    [['CS-311', 'Compiler Construction', 3], ['CS-312', 'Information Security', 3], ['CS-313', 'Machine Learning', 3], ['CS-314', 'Parallel & Distributed Computing', 3]],
    [['CS-401', 'Final Year Project I', 3], ['CS-402', 'Cloud Computing', 3], ['CS-403', 'Human Computer Interaction', 3], ['CS-404', 'Professional Practices', 3]],
    [['CS-411', 'Final Year Project II', 3], ['CS-412', 'Deep Learning', 3], ['CS-413', 'Technical & Business Writing', 3], ['CS-414', 'Entrepreneurship', 2]],
  ],
};

/** Elective groups per scheme: options are listed in the semester where they run; students pick the minimum (docs/13 §4.1 C4). */
export const electiveGroups = {
  BSCS: [{ name: 'Computing electives', minCredits: 6, minCourses: 2, options: [
    [7, 'CS-421', 'Natural Language Processing', 3], [7, 'CS-422', 'Computer Vision', 3],
    [8, 'CS-423', 'Blockchain Applications', 3], [8, 'CS-424', 'Mobile Application Development', 3],
  ] }],
};

const INTERDISCIPLINARY = ['Principles of Economics', 'Introduction to Psychology', 'Environmental Science', 'Introduction to Sociology', 'Business Communication', 'Data Literacy'];
const genEdCredits = () => Object.fromEntries(genEd.map(([code, , credits]) => [code, credits]));

/**
 * Makes a demo scheme add up to the programme's credit hours exactly (rule C4): undergraduate schemes get a 3-credit
 * internship and interdisciplinary courses (HEC UG framework buckets) from semester 5; graduate schemes that overshoot
 * drop taught courses (never the thesis). Group options are excluded; the groups' minimum credits are counted.
 */
export function fitToCredits(scheme, target, prefix, undergraduate, groupCredits = 0) {
  const ge = genEdCredits();
  const credit = (course) => (typeof course === 'string' ? ge[course] : course[2]);
  let diff = target - groupCredits - scheme.flat().reduce((sum, course) => sum + credit(course), 0);
  const last = scheme.length;
  const load = (index) => scheme[index].reduce((sum, course) => sum + credit(course), 0);
  // Added courses go to the lightest semester from the second year on (never the first year or the final semester).
  const lightest = () => { let best = Math.min(2, last - 1); for (let i = best; i < Math.max(best + 1, last - 1); i++) if (load(i) < load(best)) best = i; return best; };
  if (undergraduate && diff >= 3) { scheme[last - 2].push([`${prefix}-INT`, 'Supervised Internship', 3, { type: 'internship' }]); diff -= 3; }
  let n = 0;
  while (diff >= 3) {
    const semester = lightest();
    scheme[semester].push([`${prefix}-ID${n + 1}`, INTERDISCIPLINARY[n] ?? `Interdisciplinary Elective ${n + 1}`, 3, { category: 'interdisciplinary' }]);
    n += 1; diff -= 3;
  }
  if (diff > 0) { scheme[lightest()].push([`${prefix}-SEM`, 'Research Seminar', diff]); diff = 0; }
  while (diff < 0) {
    const busiest = scheme.reduce((best, courses, index) => (courses.length > scheme[best].length ? index : best), 0);
    const index = scheme[busiest].findLastIndex((course) => typeof course !== 'string' && !/thesis|dissertation|project/i.test(course[1]));
    if (index < 0) break;
    diff += credit(scheme[busiest][index]);
    scheme[busiest].splice(index, 1);
  }
  return scheme;
}

/** Generic curriculum for programmes without a detailed scheme in the demo data. */
export function genericCurriculum(program) {
  const [code, name, , dept, level, , semesters] = program;
  const result = [];
  for (let semester = 1; semester <= semesters; semester += 1) {
    const courses = [];
    const perSemester = level === 'BS' || level === 'BBA' ? 4 : 3;
    for (let index = 1; index <= perSemester; index += 1) {
      const courseCode = `${dept}-${code.length > 4 ? code.slice(-3) : code}${semester}${index}`.toUpperCase();
      const isProject = level !== 'BS' && level !== 'BBA' && semester === semesters && index === perSemester;
      courses.push([courseCode, isProject ? (level === 'PHD' ? 'Doctoral Dissertation' : 'Research Thesis') : `${name.replace(/^(BS|MS|PhD) /, '')} ${['Foundations', 'Methods', 'Studio', 'Seminar'][index - 1]} ${semester}`, 3]);
    }
    if ((level === 'BS' || level === 'BBA') && semester <= 6) courses.push(genEd[semester - 1][0]);
    result.push(courses);
  }
  return result;
}

export async function run(sequelize) {
  if (!(await isEmpty(sequelize, 'faculties'))) return;

  await insert(sequelize, 'institution_profile', {
    name: 'Northbridge University',
    shortName: 'NBU',
    motto: 'Knowledge · Integrity · Service',
    tagline: 'A single campus where ambitious learners, researchers and industry meet.',
    about: 'Northbridge University is a chartered, HEC-recognised university founded in 1998. From a single building with 240 students, it has grown into a green 120-acre campus with five faculties, more than thirty programmes and a community of over twelve thousand students.',
    vision: 'To be a research-led university that shapes ethical leaders and solves the problems that matter to our communities.',
    mission: 'We provide accessible, rigorous education; produce research with real-world impact; and serve society through partnerships with industry, government and civil society.',
    address: '1 University Avenue, Canal Bank Road',
    city: 'Lahore, Pakistan',
    phone: '+92 42 111 628 000',
    email: 'info@northbridge.edu.pk',
    admissionsEmail: 'admissions@northbridge.edu.pk',
    website: 'https://northbridge.edu.pk',
    hecCode: 'HEC-W-0412',
    establishedYear: 1998,
    latitude: 31.4697,
    longitude: 74.4087,
    socialLinks: { facebook: '#', instagram: '#', linkedin: '#', youtube: '#', x: '#' },
  });

  const settings = [
    ['public.stats', { students: 12500, alumni: 38000, faculty: 620, internationalPartners: 45 }, 'content', 'Headline numbers on the home page'],
    ['public.home.highlights', [
      { title: 'HEC W-category', text: 'Recognised in the highest HEC category for universities.' },
      { title: '92% employed', text: 'Graduates employed or in further study within six months.' },
      { title: 'PKR 380M', text: 'In merit and need-based scholarships awarded every year.' },
    ], 'content', 'Highlight tiles on the home page'],
    ['public.library.hours', { weekdays: '8:00 AM – 10:00 PM', saturday: '9:00 AM – 6:00 PM', sunday: 'Closed' }, 'library', 'Library opening hours'],
  ];
  for (const [key, value, module, description] of settings) await insert(sequelize, 'settings', { key, value, module, description });

  for (const [index, [code, name, deanName, summary]] of faculties.entries()) {
    await insert(sequelize, 'faculties', {
      code, name, deanName, deanTitle: 'Dean', summary, sortOrder: index, isPublic: true, status: 'active',
      description: `${summary} The faculty combines teaching excellence with research centres, industry advisory boards and modern laboratories, and its graduates lead organisations across Pakistan and abroad.`,
    });
  }
  const facultyIds = await idsByCode(sequelize, 'faculties');

  for (const [code, name, facultyCode, hodName] of departments) {
    await insert(sequelize, 'departments', {
      code, name, facultyId: facultyIds[facultyCode], hodName, isPublic: true, status: 'active',
      email: `${code.toLowerCase()}@northbridge.edu.pk`, phone: '+92 42 111 628 000',
      summary: `${name.replace('Department of ', '')} at Northbridge combines strong fundamentals with research and industry practice.`,
      description: `The ${name} offers undergraduate and graduate study supported by dedicated laboratories, experienced faculty and an active student society. Students work on real projects with partner organisations from their second year.`,
    });
  }
  const departmentIds = await idsByCode(sequelize, 'departments');
  const levelIds = await idsByCode(sequelize, 'degree_levels');

  for (const [index, [code, title, credits, category]] of genEd.entries()) {
    await insert(sequelize, 'courses', { code, title, departmentId: departmentIds.ENG, creditHoursTheory: credits, courseType: category === 'gen_ed' ? 'general' : 'core', status: 'active', description: `General education course ${index + 1}.` });
  }
  const courseIds = await idsByCode(sequelize, 'courses');

  for (const program of programs) {
    const [code, name, shortName, dept, level, years, semesters, credits, mode, isFeatured, summary, careers] = program;
    const programId = await insert(sequelize, 'programs', {
      code, name, shortName, departmentId: departmentIds[dept], degreeLevelId: levelIds[level], durationYears: years,
      totalSemesters: semesters, totalCreditHours: credits, minCgpaGraduation: level === 'BS' || level === 'BBA' ? 2.0 : 2.5,
      mode, isFeatured, summary, careerProspects: careers, isPublic: true, status: 'active',
      description: `${summary} The programme is designed with an industry advisory board and follows the HEC curriculum framework. Students complete a capstone project or thesis and can take part in exchange programmes with partner universities.`,
    });
    const plos = ['Apply foundational knowledge to solve complex problems in the discipline.', 'Design and evaluate solutions considering ethical, social and environmental impact.', 'Communicate effectively with technical and non-technical audiences.', 'Work effectively in teams and demonstrate leadership.', 'Engage in independent, life-long learning and research.'];
    for (const [plo, statement] of plos.entries()) {
      await insert(sequelize, 'program_learning_outcomes', { programId, code: `PLO${plo + 1}`, statement, sortOrder: plo });
    }

    const groups = electiveGroups[code] ?? [];
    const scheme = fitToCredits(structuredClone(curricula[code] ?? genericCurriculum(program)), credits, code, level === 'BS' || level === 'BBA',
      groups.reduce((sum, group) => sum + group.minCredits, 0));
    const curriculumId = await insert(sequelize, 'curricula', {
      programId, code: `${code}-2025`, name: `${shortName} Scheme of Studies 2025`, effectiveFromBatchYear: 2025, totalCreditHours: credits, status: 'active',
    });
    const ensureCourse = async (courseCode, title, hours, options = {}) => {
      if (!courseIds[courseCode]) {
        courseIds[courseCode] = await insert(sequelize, 'courses', {
          code: courseCode, title, departmentId: departmentIds[courseCode.startsWith('MATH') ? 'MATH' : dept],
          creditHoursTheory: hours > 3 ? 3 : hours, creditHoursLab: hours > 3 ? hours - 3 : 0,
          courseType: options.type ?? (/project|thesis|dissertation/i.test(title) ? 'project' : options.category === 'interdisciplinary' ? 'elective' : 'core'), status: 'active',
        });
      }
      return courseIds[courseCode];
    };
    let order = 0;
    for (const [semesterIndex, courses] of scheme.entries()) {
      for (const course of courses) {
        if (typeof course === 'string') {
          await insert(sequelize, 'curriculum_courses', { curriculumId, courseId: courseIds[course], semesterNumber: semesterIndex + 1, courseCategory: 'gen_ed', sortOrder: order++ });
          continue;
        }
        const [courseCode, title, hours, options = {}] = course;
        const courseId = await ensureCourse(courseCode, title, hours, options);
        await insert(sequelize, 'curriculum_courses', { curriculumId, courseId, semesterNumber: semesterIndex + 1, courseCategory: options.category ?? 'core', sortOrder: order++ });
      }
    }
    for (const group of groups) {
      const groupId = await insert(sequelize, 'curriculum_elective_groups', { curriculumId, name: group.name, minCredits: group.minCredits, minCourses: group.minCourses });
      for (const [semester, courseCode, title, hours] of group.options) {
        const courseId = await ensureCourse(courseCode, title, hours, { type: 'elective' });
        await insert(sequelize, 'curriculum_courses', { curriculumId, courseId, semesterNumber: semester, courseCategory: 'major_elective', electiveGroupId: groupId, sortOrder: order++ });
      }
    }
  }

  const yearId = await insert(sequelize, 'academic_years', { code: '2026-27', startsOn: '2026-08-01', endsOn: '2027-07-31', status: 'current' });
  // Terms own their key dates (docs/13 §5.0 T8); their calendar entries are generated below with a `termMilestone` key.
  const fallDates = { classesStartOn: '2026-09-01', classesEndOn: '2026-12-31', midtermStart: '2026-10-26', midtermEnd: '2026-10-31', finalStart: '2027-01-04', finalEnd: '2027-01-14', resultPublishOn: '2027-01-29' };
  const springDates = { classesStartOn: '2027-02-08', classesEndOn: '2027-06-04', midtermStart: '2027-04-05', midtermEnd: '2027-04-10', finalStart: '2027-06-07', finalEnd: '2027-06-18', resultPublishOn: '2027-07-02' };
  const fallId = await insert(sequelize, 'terms', { academicYearId: yearId, code: 'FA26', name: 'Fall 2026', termType: 'fall', startsOn: '2026-09-01', endsOn: '2027-01-15', ...fallDates, status: 'exams' });
  const springId = await insert(sequelize, 'terms', { academicYearId: yearId, code: 'SP27', name: 'Spring 2027', termType: 'spring', startsOn: '2027-02-08', endsOn: '2027-06-25', ...springDates, status: 'planned' });
  for (const [termId, name, dates] of [[fallId, 'Fall 2026', fallDates], [springId, 'Spring 2027', springDates]]) {
    const milestones = [['classes_start', 'event', `${name} classes begin`, dates.classesStartOn, null], ['classes_end', 'deadline', `${name} last day of classes`, dates.classesEndOn, null],
      ['midterms', 'exam', `${name} midterm examinations`, dates.midtermStart, dates.midtermEnd], ['finals', 'exam', `${name} final examinations`, dates.finalStart, dates.finalEnd],
      ['results', 'deadline', `${name} results announced`, dates.resultPublishOn, null]];
    for (const [termMilestone, category, title, startsOn, endsOn] of milestones) {
      await insert(sequelize, 'calendar_events', { termId, termMilestone, title, category, startsOn, endsOn, isPublic: true, description: 'Set on the term (Years & terms).' });
    }
  }
  const events = [
    [fallId, 'Quaid-e-Azam Day (holiday)', 'holiday', '2026-12-25', null],
    [fallId, 'Winter break', 'holiday', '2027-01-15', '2027-02-05'],
    [springId, 'Spring 2027 course registration', 'registration', '2027-01-25', '2027-02-05'],
    [springId, 'Kashmir Solidarity Day (holiday)', 'holiday', '2027-02-05', null],
    [springId, 'Add/drop period ends', 'deadline', '2027-02-19', null],
    [springId, 'Pakistan Day (holiday)', 'holiday', '2027-03-23', null],
    [springId, 'Annual Sports Gala', 'event', '2027-03-01', '2027-03-06'],
    [springId, 'Labour Day (holiday)', 'holiday', '2027-05-01', null],
    [springId, 'Convocation 2027', 'event', '2027-06-26', null],
  ];
  for (const [termId, title, category, startsOn, endsOn] of events) {
    await insert(sequelize, 'calendar_events', { termId, title, category, startsOn, endsOn, isPublic: true });
  }
}
