import { A, define } from '../../people/models/define.js';

export const HrSavedReport = define('HrSavedReport', 'hr_saved_reports', {
  id: A.id,
  code: A.str(64, false),
  name: A.str(200, false),
  queryType: A.en(['HEADCOUNT', 'STAFFING', 'PAYROLL_SUMMARY', 'LEAVE', 'WORKLOAD'], false),
  params: A.json('params'),
  lastRunAt: A.dt(),
  createdBy: A.uint(),
});

export const HrNotificationRule = define('HrNotificationRule', 'hr_notification_rules', {
  id: A.id,
  code: A.str(64, false),
  triggerType: A.en([
    'DOCUMENT_EXPIRY',
    'CONTRACT_EXPIRY',
    'PROBATION_DEADLINE',
    'RETIREMENT_APPROACHING',
    'TENURE_REVIEW_DUE',
  ], false),
  threshold: A.json('threshold'),
  recipients: A.json('recipients'),
  isActive: A.bool(false),
});

export const HrNotification = define('HrNotification', 'hr_notifications', {
  id: A.id,
  userId: A.uint(),
  employeeId: { ...A.uint(), field: 'employeeId' },
  ruleId: { ...A.uint(), field: 'ruleId' },
  title: A.str(180),
  message: A.text(false),
  notificationType: A.str(60, false, 'GENERAL'),
  entityType: A.str(60),
  entityId: A.uint(),
  link: A.str(500),
  metadata: A.json('metadata'),
  severity: A.en(['INFO', 'WARNING', 'CRITICAL'], false),
  readAt: { ...A.dt(), field: 'readAt' },
  createdAt: { ...A.dt(false), field: 'createdAt' },
}, { updatedAt: false });