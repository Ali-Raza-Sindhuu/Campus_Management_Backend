import { demoTools, staffUser } from './demo.js';

/** One demo user for every role that had none, so each office can be shown with its own menu and rights (docs/03 §6.2). */
export const productionSafe = false;

export const STAFF = [
  ['admissions.manager', 'Farhan Aziz', 'ADMISSIONS_MANAGER'], ['admissions.officer', 'Mahnoor Sajid', 'ADMISSIONS_OFFICER'],
  ['academic.coordinator', 'Shazia Parveen', 'ACADEMIC_COORDINATOR'], ['librarian', 'Naveed Anjum', 'LIBRARIAN'],
  ['hostel.warden', 'Asma Rafiq', 'HOSTEL_WARDEN'], ['transport.manager', 'Khurram Shahzad', 'TRANSPORT_MANAGER'],
  ['facilities.manager', 'Waseem Akram', 'FACILITIES_MANAGER'], ['content.editor', 'Hania Yousaf', 'CONTENT_EDITOR'],
  ['hr.officer', 'Bushra Jamil', 'HR_OFFICER'], ['payroll.officer', 'Junaid Mirza', 'PAYROLL_OFFICER'],
  ['accountant', 'Rizwan Haider', 'ACCOUNTANT'], ['auditor', 'Samina Butt', 'AUDITOR'], ['it.admin', 'Zeeshan Malik', 'IT_ADMIN'],
];

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'staff users');
  for (const [username, fullName, role] of STAFF) await staffUser(tools, { username, fullName, role });
  console.log(`  staff users: one for each of ${STAFF.length} more roles`);
}
