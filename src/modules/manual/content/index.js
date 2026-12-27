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

/** The 14 admin modules in sidebar order, after the dashboard and profile. */
export const MODULES = [
  { group: 'Overview', items: overview },
  { group: 'Academics', items: [...academicsStructure, ...academicsOperations] },
  { group: 'Registration', items: registration },
  { group: 'Examinations', items: examinations },
  { group: 'Admissions', items: admissions },
  { group: 'Students', items: students },
  { group: 'Campus', items: campus },
  { group: 'Finance', items: [...financeBilling, ...financeAccounting] },
  { group: 'Human resources', items: [...hrPeople, ...hrPay] },
  { group: 'Campus services', items: services },
  { group: 'Website', items: website },
  { group: 'Communication', items: communication },
  { group: 'Reports', items: reports },
  { group: 'Settings', items: settings },
  { group: 'Security & access', items: access },
];
