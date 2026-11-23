import { DataTypes } from 'sequelize';
import { A, define, money, pct } from './define.js';

export const HrSettings = define('HrSettings', 'hr_settings', {
  id: { type: DataTypes.TINYINT.UNSIGNED, primaryKey: true }, allowSelfApproval: A.bool(false), documentExpiryWarningDays: A.uint(false, 30), contractExpiryWarningDays: A.uint(false, 60), probationWarningDays: A.uint(false, 30),
  retirementAge: A.uint(), defaultNoticePeriodDays: A.uint(), standardWeeklyHours: A.uint(), visitingFacultyFteWeight: A.dec('visitingFacultyFteWeight', 4, 2), staffPasswordMinLength: A.uint(false, 10), updatedBy: A.uint(),
});
export const OrgOffice = define('OrgOffice', 'org_offices', { id: A.id, code: A.str(40, false), name: A.str(180, false), parentOfficeId: A.uint(), officeType: A.en(['ADMINISTRATIVE', 'SERVICE', 'RESEARCH_CENTRE', 'OTHER'], false, 'ADMINISTRATIVE'), headUserId: A.uint(), isActive: A.bool(true) });
const categories = ['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT'] as const;
export const HrGrade = define('HrGrade', 'hr_grades', { id: A.id, code: A.str(40, false), name: A.str(120, false), category: A.en(categories), levelOrder: A.uint(false, 1), isActive: A.bool(true) });
export const HrDesignation = define('HrDesignation', 'hr_designations', {
  id: A.id, code: A.str(40, false), title: A.str(150, false), category: A.en(categories),
  academicRank: A.en(['LECTURER', 'ASSISTANT_PROFESSOR', 'ASSOCIATE_PROFESSOR', 'PROFESSOR', 'INSTRUCTOR', 'LAB_ENGINEER', 'RESEARCH_ASSOCIATE', 'TEACHING_ASSISTANT', 'VISITING_FACULTY', 'ADJUNCT_FACULTY'], true), defaultGradeId: A.uint(), isTeaching: A.bool(false), isActive: A.bool(true),
});
export const HrPosition = define('HrPosition', 'hr_positions', {
  id: A.id, code: A.str(40, false), designationId: A.uint(false), departmentId: A.uint(), academicUnitId: A.uint(), officeId: A.uint(), gradeId: A.uint(), sanctionedHeadcount: A.uint(false, 1),
  status: A.en(['PLANNED', 'APPROVED', 'FROZEN', 'ABOLISHED'], false, 'APPROVED'), enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'), reportsToPositionId: A.uint(), effectiveFrom: A.date(false), effectiveUntil: A.date(), notes: A.text(), createdBy: A.uint(),
});
export const EmployeeNumberFormat = define('EmployeeNumberFormat', 'hr_employee_number_formats', {
  id: A.id, code: A.str(40, false), name: A.str(150, false), template: A.str(160, false), sequenceScope: A.en(['GLOBAL', 'YEAR', 'CATEGORY', 'CATEGORY_YEAR'], false, 'YEAR'), sequenceStart: A.uint(false, 1), appliesToCategories: A.json('appliesToCategories'),
  effectiveFrom: A.date(false), effectiveUntil: A.date(), status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'), createdBy: A.uint(),
});
export const EmployeeNumberSequence = define('EmployeeNumberSequence', 'hr_employee_number_sequences', { id: A.id, formatId: A.uint(false), scopeKey: A.str(120, false), lastValue: A.uint(false, 0) });
export const EmployeeNumberRegistry = define('EmployeeNumberRegistry', 'hr_employee_number_registry', {
  id: A.id, employeeNumber: A.str(60, false), formatId: A.uint(), scopeKey: A.str(120), sequenceValue: A.uint(), employeeId: A.uint(), status: A.en(['ASSIGNED', 'VOID'], false, 'ASSIGNED'), voidReason: A.str(500), issuedBy: A.uint(), issuedAt: A.dt(false),
});
export const SensitiveAccessLog = define('SensitiveAccessLog', 'hr_sensitive_access_log', {
  id: A.id, actorUserId: A.uint(false), resourceType: A.str(60, false), resourceId: A.str(64), fieldGroup: A.en(['SALARY', 'BANK', 'IDENTITY', 'MEDICAL', 'DISCIPLINARY'], false, 'IDENTITY'), action: A.str(60, false), ip: A.str(64),
}, { updatedAt: false });
void money; void pct;
