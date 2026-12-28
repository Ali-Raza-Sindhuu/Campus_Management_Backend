import overview from './overview.js';
import academicsStructure from './academics-structure.js';
import academicsOperations from './academics-operations.js';
import registration from './registration.js';
import examinations from './examinations.js';
import admissions from './admissions.js';
import students from './students.js';
import campus from './campus.js';
import financeBilling from './finance-billing.js';
import financeAccounting from './finance-accounting.js';
import hrPeople from './hr-people.js';
import hrPay from './hr-pay.js';
import services from './services.js';
import website from './website.js';
import communication from './communication.js';
import reports from './reports.js';
import settings from './settings.js';
import access from './access.js';

/** The 14 admin modules in sidebar order, after the dashboard and profile. `photo` is the cover (db/content/assets/site). */
export const MODULES = [
  { group: 'Overview', photo: 'campus-courtyard', items: overview },
  { group: 'Academics', photo: 'lecture-theatre', items: [...academicsStructure, ...academicsOperations] },
  { group: 'Registration', photo: 'counselling', items: registration },
  { group: 'Examinations', photo: 'exam-hall', items: examinations },
  { group: 'Admissions', photo: 'graduate', items: admissions },
  { group: 'Students', photo: 'team-meeting', items: students },
  { group: 'Campus', photo: 'glass-building', items: campus },
  { group: 'Finance', photo: 'ledger', items: [...financeBilling, ...financeAccounting] },
  { group: 'Human resources', photo: 'coworking', items: [...hrPeople, ...hrPay] },
  { group: 'Campus services', photo: 'library-hall', items: services },
  { group: 'Website', photo: 'dev-workspace', items: website },
  { group: 'Communication', photo: 'symposium', items: communication },
  { group: 'Reports', photo: 'chalkboard-equations', items: reports },
  { group: 'Settings', photo: 'technology-park', items: settings },
  { group: 'Security & access', photo: 'server-aisle', items: access },
];
