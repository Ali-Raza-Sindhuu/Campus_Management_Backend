/**
 * A-982 System Flow: how the modules connect. A node sits on a grid (column, row); `group` opens that module's line.
 * A story walks along the edges, so two neighbouring steps must be joined by an edge.
 */
const node = (id, group, title, note, column, row) => ({ id, group, title, note, column, row });
const edge = (from, to, label, dashed = false) => ({ from, to, label, dashed });
const step = (at, text) => ({ node: at, text });

export const systemMap = {
  nodes: [
    node('settings', 'Settings', 'Settings', 'Institution, numbers, rules', 0, 0),
    node('campus', 'Campus', 'Campus', 'Buildings, rooms, assets', 1, 0),
    node('hr', 'Human resources', 'Human resources', 'Staff, leave, payroll', 2, 0),
    node('access', 'Security & access', 'Security & access', 'Users, roles, audit log', 0, 1),
    node('academics', 'Academics', 'Academics', 'Programmes, courses, terms', 1, 1),
    node('registration', 'Registration', 'Registration', 'Courses and attendance', 2, 1),
    node('exams', 'Examinations', 'Examinations', 'Exams, results, degrees', 3, 1),
    node('website', 'Website', 'Website', 'Pages, news, messages', 0, 2),
    node('admissions', 'Admissions', 'Admissions', 'Applications to offers', 1, 2),
    node('students', 'Students', 'Students', 'The student record', 2, 2),
    node('finance', 'Finance', 'Finance', 'Fees, payments, ledger', 3, 2),
    node('reports', 'Reports', 'Reports', 'Figures from every module', 4, 2),
    node('services', 'Campus services', 'Campus services', 'Library, hostel, transport', 2, 3),
    node('comms', 'Communication', 'Communication', 'Announcements', 3, 3),
  ],
  edges: [
    edge('settings', 'academics', 'rules'),
    edge('access', 'academics', 'permissions', true),
    edge('campus', 'academics', 'rooms'),
    edge('hr', 'academics', 'teachers'),
    edge('website', 'admissions', 'enquiries'),
    edge('academics', 'admissions', 'programmes'),
    edge('academics', 'registration', 'sections'),
    edge('admissions', 'students', 'enrolment'),
    edge('students', 'registration', 'students'),
    edge('registration', 'exams', 'class lists'),
    edge('students', 'finance', 'fees'),
    edge('students', 'services', 'members'),
    edge('students', 'comms', 'audience'),
    edge('hr', 'finance', 'payroll'),
    edge('finance', 'reports', 'figures'),
  ],
  stories: [
    { id: 'student', title: 'A new student', steps: [
      step('website', 'Sends an enquiry from the website.'), step('admissions', 'Applies, sits the test and accepts the offer.'), step('students', 'Enrolment opens the student record and the login.'),
      step('registration', 'Registers for courses and attends classes.'), step('exams', 'Sits the papers and sees the results.'),
    ] },
    { id: 'class', title: 'A class', steps: [
      step('campus', 'A teaching room is free.'), step('academics', 'The section gets a teacher, a room and a time.'), step('registration', 'Students register. The teacher marks attendance.'), step('exams', 'Marks are approved and become results.'),
    ] },
    { id: 'fee', title: 'A fee', steps: [
      step('students', 'The student is active this term.'), step('finance', 'A voucher is issued, paid at the bank and verified.'), step('reports', 'The money shows in the daily collections.'),
    ] },
    { id: 'salary', title: 'A salary', steps: [
      step('hr', 'Attendance and leave make the payslip.'), step('finance', 'The approved payroll becomes a journal.'), step('reports', 'The cost shows by department.'),
    ] },
  ],
};
