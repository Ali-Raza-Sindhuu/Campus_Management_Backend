/**
 * A-982 System Flow: how the modules connect. A node sits on a grid (column, row) and `group` opens its flows.
 * `support` modules have no place on the grid: they serve every other module and stand below the map.
 * A story walks along the edges, so two neighbouring steps must be joined by an edge. The website draws an edge between
 * neighbours as a straight line; the two longer ones (staff to academics, students to communication) go around.
 */
const node = (id, group, title, note, column, row) => ({ id, group, title, note, column, row });
const support = (id, group, title, note) => ({ id, group, title, note, support: true });
const edge = (from, to, label) => ({ from, to, label });
const step = (at, text) => ({ node: at, text });

export const systemMap = {
  nodes: [
    node('campus', 'Campus', 'Campus', 'Buildings, rooms, assets', 0, 0),
    node('academics', 'Academics', 'Academics', 'Courses, plans, terms', 1, 0),
    node('registration', 'Registration', 'Registration', 'Enrolment and attendance', 2, 0),
    node('exams', 'Examinations', 'Examinations', 'Exams, results, degrees', 3, 0),
    node('website', 'Website', 'Website', 'Pages, news, messages', 0, 1),
    node('admissions', 'Admissions', 'Admissions', 'Applications to offers', 1, 1),
    node('students', 'Students', 'Students', 'The student record', 2, 1),
    node('services', 'Campus services', 'Campus services', 'Books, beds, buses', 3, 1),
    node('comms', 'Communication', 'Communication', 'Announcements, tickets', 0, 2),
    node('hr', 'Human resources', 'Human resources', 'Staff, leave, payroll', 1, 2),
    node('finance', 'Finance', 'Finance', 'Fees, payments, ledger', 2, 2),
    node('reports', 'Reports', 'Reports', 'Figures of all modules', 3, 2),
    support('settings', 'Settings', 'Settings', 'Names, numbers and academic rules that every module follows.'),
    support('access', 'Security & access', 'Security & access', 'Users, roles and permissions decide what each person can open. The audit log keeps every change.'),
  ],
  edges: [
    edge('campus', 'academics', 'Teaching rooms'),
    edge('hr', 'academics', 'Teachers'),
    edge('website', 'admissions', 'Enquiries'),
    edge('academics', 'admissions', 'Programmes'),
    edge('academics', 'registration', 'Class sections'),
    edge('admissions', 'students', 'Enrolment'),
    edge('students', 'registration', 'Active students'),
    edge('registration', 'exams', 'Class lists'),
    edge('students', 'finance', 'Fees'),
    edge('students', 'services', 'Members'),
    edge('students', 'comms', 'Audience'),
    edge('hr', 'finance', 'Payroll'),
    edge('finance', 'reports', 'Figures'),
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
