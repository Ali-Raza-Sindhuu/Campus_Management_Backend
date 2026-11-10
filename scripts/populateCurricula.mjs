import { connectDatabase, disconnectDatabase } from '../dist/db/connection.js';
import { Program, Curriculum, CurriculumVersion, CurriculumSemester, CurriculumCourse, Course, CourseCategory } from '../dist/models/index.js';

const actor = null;
const shared = ['Academic Writing', 'Pakistan Studies', 'Islamic Studies / Ethics', 'Communication Skills', 'Entrepreneurship', 'Research Methods'];
const disciplines = {
  BSCS: ['Programming Fundamentals', 'Object Oriented Programming', 'Data Structures', 'Discrete Structures', 'Database Systems', 'Operating Systems', 'Computer Networks', 'Software Engineering', 'Web Engineering', 'Algorithms', 'Theory of Computation', 'Artificial Intelligence', 'Compiler Construction', 'Information Security', 'Cloud Computing', 'Distributed Systems', 'Data Mining', 'Mobile Application Development', 'Human Computer Interaction', 'Final Year Project I', 'Final Year Project II'],
  BSSE: ['Programming Fundamentals', 'Object Oriented Programming', 'Data Structures', 'Software Requirements Engineering', 'Software Design and Architecture', 'Database Systems', 'Operating Systems', 'Computer Networks', 'Software Quality Assurance', 'Web Engineering', 'Agile Software Development', 'DevOps Engineering', 'Software Project Management', 'Information Security', 'Mobile Application Development', 'Enterprise Application Development', 'Software Metrics', 'Professional Practices', 'Final Year Project I', 'Final Year Project II'],
  BSAI: ['Programming Fundamentals', 'Object Oriented Programming', 'Data Structures', 'Linear Algebra', 'Probability and Statistics', 'Database Systems', 'Artificial Intelligence', 'Machine Learning', 'Deep Learning', 'Computer Vision', 'Natural Language Processing', 'Data Mining', 'Knowledge Representation', 'Robotics', 'Reinforcement Learning', 'Big Data Analytics', 'Responsible AI', 'AI Project I', 'AI Project II'],
  BSIT: ['Programming Fundamentals', 'Object Oriented Programming', 'Data Structures', 'Database Systems', 'Web Technologies', 'Computer Networks', 'Operating Systems', 'Systems Analysis and Design', 'IT Infrastructure', 'Information Security', 'Cloud Computing', 'IT Project Management', 'Human Computer Interaction', 'Enterprise Systems', 'Data Analytics', 'Mobile Technologies', 'IT Governance', 'IT Project I', 'IT Project II'],
  BBA01: ['Principles of Management', 'Financial Accounting', 'Business Mathematics', 'Microeconomics', 'Macroeconomics', 'Marketing Management', 'Organizational Behaviour', 'Business Finance', 'Human Resource Management', 'Operations Management', 'Business Law', 'Management Information Systems', 'Consumer Behaviour', 'Entrepreneurship', 'Business Research Methods', 'Strategic Management', 'Supply Chain Management', 'Financial Management', 'Business Analytics', 'Internship', 'Business Project'],
  BSEE: ['Circuit Analysis I', 'Circuit Analysis II', 'Digital Logic Design', 'Engineering Drawing', 'Electronic Devices', 'Signals and Systems', 'Electromagnetic Fields', 'Microprocessor Systems', 'Control Systems', 'Power Systems I', 'Power Systems II', 'Electrical Machines', 'Communication Systems', 'Power Electronics', 'Digital Signal Processing', 'Instrumentation', 'High Voltage Engineering', 'Renewable Energy Systems', 'Electrical Design Project I', 'Electrical Design Project II'],
  MSCS: ['Advanced Algorithms', 'Advanced Database Systems', 'Research Methodology', 'Advanced Operating Systems', 'Machine Learning', 'Distributed Computing', 'Information Security', 'Advanced Artificial Intelligence', 'Graduate Seminar', 'MS Thesis'],
  MSAI: ['Advanced Machine Learning', 'Deep Learning Theory', 'Research Methodology', 'Computer Vision', 'Natural Language Processing', 'Probabilistic Graphical Models', 'Responsible AI', 'Graduate Seminar', 'AI Thesis'],
  MBA01: ['Advanced Financial Management', 'Strategic Marketing', 'Organizational Leadership', 'Business Research Methods', 'Operations and Supply Chain', 'Corporate Strategy', 'Business Analytics', 'Managerial Economics', 'MBA Project', 'MBA Thesis'],
};

const programmeConfig = { ADPCS: 4, BSCS: 8, BSSE: 8, BSAI: 8, BSIT: 8, BBA01: 8, BSEE: 8, MSCS: 4, MSAI: 4, MBA01: 4 };
const categoryFor = (code) => code.includes('LAB') ? ['LAB', 'Laboratory Courses'] : code.includes('GEN') ? ['GEN', 'General Education'] : code.includes('ELEC') ? ['ELECTIVE', 'Elective Courses'] : ['CORE', 'Core Courses'];
const slug = (value) => value.toUpperCase().replace('PROJECT I', 'PROJ1').replace('PROJECT II', 'PROJ2').replace(/PROJECT/g, 'PROJ').replace('ELECTRICAL-DESIGN-PROJ', 'ELEC-DESIGN-PROJ').replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24);

async function one(Model, where, defaults) { const [row, created] = await Model.findOrCreate({ where, defaults }); return { row, created }; }
function planFor(programCode, semesters, targetCredits) {
  const source = [...(disciplines[programCode] ?? ['Computing Fundamentals', 'Academic Inquiry', 'Professional Practice', 'Applied Research']), ...shared];
  const requiredCourses = Math.floor(targetCredits / 3);
  while (source.length < requiredCourses) source.push(`${programCode} Applied Studies ${source.length + 1}`);
  const names = source.slice(0, requiredCourses);
  const counts = Array.from({ length: semesters }, () => Math.floor(requiredCourses / semesters));
  for (let i = 0; i < requiredCourses % semesters; i += 1) counts[i] += 1;
  const plans = []; let cursor = 0;
  for (let s = 0; s < semesters; s += 1) { const courses = names.slice(cursor, cursor + counts[s]); cursor += counts[s]; plans.push(courses); }
  return plans;
}
function courseCredits(targetCredits, index, position) { return targetCredits % 3 === 1 && index === 0 && position === 0 ? 4 : 3; }

const result = { programmes: {}, created: { courses: 0, curricula: 0, versions: 0, semesters: 0, allocations: 0, electiveGroups: 0 }, reused: { courses: 0, curricula: 0, versions: 0, semesters: 0, allocations: 0, electiveGroups: 0 } };
await connectDatabase();
try {
  const programmes = await Program.findAll({ where: { isActive: true } });
  for (const programme of programmes) {
    const code = programme.code.endsWith('-QA') ? programme.code.slice(0, -3) : programme.code;
    const semesters = programme.totalSemesters ?? programmeConfig[code] ?? (programme.name.startsWith('MS') || programme.name.startsWith('MBA') ? 4 : 8);
    const targetCredits = Number(programme.creditHours ?? 0);
    if (!targetCredits || !semesters) continue;
    if (!programme.totalSemesters) await programme.update({ totalSemesters: semesters, minimumSemesters: semesters, maximumSemesters: semesters + 2, durationValue: semesters / 2, durationUnit: 'YEARS', updatedBy: actor });
    const curriculumResult = await one(Curriculum, { programId: programme.id, code: `${programme.code}-CURR-REAL` }, { programId: programme.id, code: `${programme.code}-CURR-REAL`, name: `${programme.name} Curriculum`, description: 'Complete synthetic university curriculum for QA verification', isActive: true, createdBy: actor, updatedBy: actor });
    const curriculum = curriculumResult.row;
    result[curriculumResult.created ? 'created' : 'reused'].curricula += 1;
    const existingVersions = await CurriculumVersion.findAll({ where: { curriculumId: curriculum.id }, order: [['versionNumber', 'DESC']] });
    let version = existingVersions[0];
    if (!version || version.status !== 'DRAFT') { version = (await one(CurriculumVersion, { curriculumId: curriculum.id, versionNumber: (version?.versionNumber ?? 0) + 1 }, { curriculumId: curriculum.id, versionNumber: (version?.versionNumber ?? 0) + 1, name: `${programme.name} Full Curriculum`, description: 'Eight-semester or programme-duration synthetic curriculum', effectiveFrom: '2027-01-01', status: 'DRAFT', changeSummary: 'Complete curriculum population', createdBy: actor, updatedBy: actor })).row; result.created.versions += 1; }
    const plan = planFor(code, semesters, targetCredits);
    const semesterRows = [];
    for (let index = 0; index < plan.length; index += 1) {
      const number = index + 1;
      const semesterCredits = plan[index].reduce((sum, _course, position) => sum + courseCredits(targetCredits, index, position), 0);
      const { row: semester, created } = await one(CurriculumSemester, { curriculumVersionId: version.id, semesterNumber: number }, { curriculumVersionId: version.id, semesterNumber: number, name: `Semester ${number}`, minimumCredits: Math.min(12, semesterCredits), maximumCredits: Math.max(21, semesterCredits), recommendedCredits: semesterCredits, typicalSeason: number % 2 ? 'FALL' : 'SPRING', description: `${programme.name} semester ${number}` });
      await semester.update({ minimumCredits: Math.min(12, semesterCredits), maximumCredits: Math.max(21, semesterCredits), recommendedCredits: semesterCredits });
      result[created ? 'created' : 'reused'].semesters += 1; semesterRows.push(semester);
    }
    for (let index = 0; index < plan.length; index += 1) {
      const semester = semesterRows[index];
      for (let position = 0; position < plan[index].length; position += 1) {
        const name = plan[index][position]; const courseCode = `${programme.code}-${slug(name)}`;
        const [courseCategoryCode, courseCategoryName] = categoryFor(courseCode);
        const courseCategory = (await one(CourseCategory, { code: `${courseCategoryCode}-CURR` }, { code: `${courseCategoryCode}-CURR`, name: courseCategoryName, description: 'Curriculum population category', isActive: true, createdBy: actor, updatedBy: actor })).row;
        const credits = courseCredits(targetCredits, index, position);
        const course = (await one(Course, { code: courseCode }, { categoryId: courseCategory.id, departmentId: programme.departmentId, code: courseCode, name, description: `${name} for ${programme.name}`, creditHours: credits, theoryCreditHours: credits, practicalCreditHours: 0, contactHoursPerWeek: credits, courseType: name.includes('Project') || name.includes('Thesis') ? 'PROJECT' : 'THEORY', courseNumberLevel: (index + 1) * 100, gradingMode: 'LETTER', isCreditBearing: true, isSummerEligible: true, status: 'ACTIVE', isActive: true, createdBy: actor, updatedBy: actor })).row;
        const classification = name.includes('Project') || name.includes('Thesis') ? 'CAPSTONE' : shared.includes(name) ? 'GENERAL_EDUCATION' : 'CORE';
        const allocation = await one(CurriculumCourse, { curriculumSemesterId: semester.id, courseId: course.id }, { curriculumSemesterId: semester.id, courseId: course.id, classification, isMandatory: true, creditsOverride: null, displayOrder: position + 1, electiveGroupId: null });
        result[allocation.created ? 'created' : 'reused'].allocations += 1;
      }
    }
    result.programmes[programme.code] = { durationSemesters: semesters, targetCredits, curriculumVersionId: version.id, status: version.status, semesterCounts: plan.map((courses) => courses.length), plannedCredits: targetCredits };
  }
  console.log(JSON.stringify(result, null, 2));
} finally { await disconnectDatabase(); }
