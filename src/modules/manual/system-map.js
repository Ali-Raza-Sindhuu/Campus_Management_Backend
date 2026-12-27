/** A-982 System Flow: how the modules connect. Positions are on a 1200 × 720 drawing; `group` opens that module's flows. */
const node = (id, group, title, note, x, y) => ({ id, group, title, note, x, y });
const edge = (from, to, label, dashed = false) => ({ from, to, label, dashed });

export const systemMap = {
  description: 'Academics defines what is taught, Admissions brings students in, Registration and Examinations run each term, and Finance records the money.',
  width: 1200,
  height: 720,
  nodes: [
    node('settings', 'Settings', 'Settings', 'Institution, numbers, rules', 40, 40),
    node('access', 'Security & access', 'Security & access', 'Users, roles, audit log', 40, 190),
    node('website', 'Website', 'Website', 'Pages, news, messages', 40, 440),
    node('admissions', 'Admissions', 'Admissions', 'Applications to offers', 330, 440),
    node('academics', 'Academics', 'Academics', 'Programmes, courses, terms', 330, 115),
    node('campus', 'Campus', 'Campus', 'Buildings, rooms, assets', 620, 40),
    node('students', 'Students', 'Students', 'The student record', 620, 440),
    node('registration', 'Registration', 'Registration', 'Courses and attendance', 620, 240),
    node('exams', 'Examinations', 'Examinations', 'Exams, results, degrees', 910, 240),
    node('finance', 'Finance', 'Finance', 'Fees, payments, ledger', 910, 440),
    node('hr', 'Human resources', 'Human resources', 'Staff, leave, payroll', 910, 40),
    node('services', 'Campus services', 'Campus services', 'Library, hostel, transport', 620, 600),
    node('comms', 'Communication', 'Communication', 'Announcements', 330, 600),
    node('reports', 'Reports', 'Reports', 'Figures from every module', 910, 600),
  ],
  edges: [
    edge('settings', 'academics', 'rules'),
    edge('access', 'academics', 'permissions', true),
    edge('website', 'admissions', 'enquiries'),
    edge('academics', 'admissions', 'programmes and seats'),
    edge('campus', 'registration', 'rooms'),
    edge('academics', 'registration', 'sections'),
    edge('admissions', 'students', 'enrolment'),
    edge('students', 'registration', 'students'),
    edge('registration', 'exams', 'class lists'),
    edge('hr', 'exams', 'teachers'),
    edge('students', 'finance', 'fees'),
    edge('students', 'services', 'members'),
    edge('students', 'comms', 'audience'),
    edge('hr', 'finance', 'payroll'),
    edge('finance', 'reports', 'figures'),
  ],
};
