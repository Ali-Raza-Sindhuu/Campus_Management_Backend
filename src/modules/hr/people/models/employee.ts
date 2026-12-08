import { A, define } from './define.js';

export const HrEmployee = define('HrEmployee', 'hr_employees', {
  id: A.id,
  employeeNumber: A.str(60, false),
  userId: A.uint(),
  category: A.en(['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT']),
  employeeTypeId: A.uint(),
  designationId: A.uint(),
  orgUnitId: A.uint(),
  employmentType: A.en(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
  status: A.en(['CANDIDATE', 'ONBOARDING', 'ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'NOTICE', 'SEPARATED', 'RETIRED', 'ARCHIVED']),
  firstName: A.str(80, false),
  middleName: A.str(80),
  lastName: A.str(80, false),
  fullName: A.str(240, false),
  fatherOrHusbandName: A.str(150),
  gender: A.en(['MALE', 'FEMALE', 'OTHER'], true),
  dateOfBirth: A.date(),
  nationality: A.char(2),
  isForeignNational: A.bool(false),
  cnic: A.char(13),
  cnicActiveKey: A.char(13),
  passportNumber: A.str(40),
  maritalStatus: A.en(['SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED'], true),
  bloodGroup: A.str(10),
  personalEmail: A.str(150),
  personalPhone: A.str(40),
  officialEmail: A.str(150),
  photoPath: A.str(255),
  primaryDepartmentId: A.uint(),
  primaryOfficeId: A.uint(),
  reportingManagerEmployeeId: A.uint(),
  joiningDate: A.date(),
  canTeach: A.bool(false),
  canAdvise: A.bool(false),
  canSupervise: A.bool(false),
  canServeOnCommittees: A.bool(false),
  subjectAreas: A.json('subjectAreas'),
  notes: A.text(),
  confirmationDate: A.date(),
  previousEmployeeId: A.uint(),
  createdBy: A.uint(),
  updatedBy: A.uint(),
});

export const HrEmployeeStatusHistory = define('HrEmployeeStatusHistory', 'hr_employee_status_history', {
  id: A.id,
  employeeId: A.uint(false),
  fromStatus: A.en(['CANDIDATE', 'ONBOARDING', 'ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'NOTICE', 'SEPARATED', 'RETIRED', 'ARCHIVED']),
  toStatus: A.en(['CANDIDATE', 'ONBOARDING', 'ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'NOTICE', 'SEPARATED', 'RETIRED', 'ARCHIVED']),
  effectiveDate: A.date(false),
  reason: A.text(),
  changedBy: A.uint(),
}, { updatedAt: false });

export const HrEmployeeChangeLog = define('HrEmployeeChangeLog', 'hr_employee_change_log', {
  id: A.id,
  employeeId: A.uint(false),
  fieldName: A.str(80, false),
  oldValue: A.text(),
  newValue: A.text(),
  changedBy: A.uint(),
  source: A.en(['HR', 'SELF_SERVICE', 'IMPORT', 'SYSTEM'], false, 'HR'),
}, { updatedAt: false });

export const HrEmployeeAddress = define('HrEmployeeAddress', 'hr_employee_addresses', {
  id: A.id,
  employeeId: A.uint(false),
  addressType: A.en(['CURRENT', 'PERMANENT']),
  line1: A.str(200, false),
  line2: A.str(200),
  city: A.str(100, false),
  district: A.str(100),
  province: A.str(100),
  postalCode: A.str(20),
  country: A.char(2),
});

export const HrEmergencyContact = define('HrEmergencyContact', 'hr_emergency_contacts', {
  id: A.id,
  employeeId: A.uint(false),
  name: A.str(150, false),
  relationship: A.str(60, false),
  phone: A.str(40, false),
  alternatePhone: A.str(40),
  address: A.text(),
  priority: A.uint(false, 1),
});

export const HrDependant = define('HrDependant', 'hr_dependants', {
  id: A.id,
  employeeId: A.uint(false),
  name: A.str(150, false),
  relationship: A.en(['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']),
  dateOfBirth: A.date(),
  cnicOrBform: A.str(40),
  isNominee: A.bool(false),
  nominationSharePercent: A.dec('nominationSharePercent', 5, 2),
  linkedStudentUserId: A.uint(),
});

export const HrEmployeeType = define('HrEmployeeType', 'hr_employee_types', {
  id: A.id, code: A.str(60, false), name: A.str(150, false), category: A.str(40, false), isActive: A.bool(true),
});


export const HrBankAccount = define('HrBankAccount', 'hr_bank_accounts', {
  id: A.id,
  employeeId: A.uint(false),
  bankName: A.str(120, false),
  branchName: A.str(120),
  accountTitle: A.str(150, false),
  accountNumberEncrypted: A.text(false),
  accountLast4: A.char(4, false),
  ibanEncrypted: A.text(),
  isPrimary: A.bool(true),
  status: A.en(['ACTIVE', 'CLOSED'], false, 'ACTIVE'),
  verifiedAt: A.dt(),
  verifiedBy: A.uint(),
});

export const HrEmployeeDocument = define('HrEmployeeDocument', 'hr_employee_documents', {
  id: A.id,
  employeeId: A.uint(false),
  documentType: A.str(40, false),
  documentNumber: A.str(80),
  issueDate: A.date(),
  expiryDate: A.date(),
  filePath: A.str(255, false),
  originalName: A.str(255, false),
  mimeType: A.str(100, false),
  sizeBytes: A.uint(false, 0),
  verificationStatus: A.en(['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED'], false, 'PENDING'),
  verifiedBy: A.uint(),
  verifiedAt: A.dt(),
  rejectionReason: A.text(),
  notes: A.text(),
  uploadedBy: A.uint(),
});

export const HrForeignDetails = define('HrForeignDetails', 'hr_foreign_details', {
  id: A.id,
  employeeId: A.uint(false),
  passportNumber: A.str(60),
  passportIssueDate: A.date(),
  passportExpiryDate: A.date(),
  visaType: A.str(60),
  visaNumber: A.str(60),
  visaExpiryDate: A.date(),
  workPermitNumber: A.str(60),
  workPermitExpiryDate: A.date(),
  sponsorName: A.str(150),
  nocStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED'], false, 'NOT_REQUIRED'),
  policeClearanceStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED'], false, 'NOT_REQUIRED'),
  hecEquivalenceStatus: A.en(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED'], false, 'NOT_REQUIRED'),
  arrivalDate: A.date(),
  residencePermitExpiry: A.date(),
  notes: A.text(),
});

export const HrEmployeeCondition = define('HrEmployeeCondition', 'hr_employee_conditions', {
  id: A.id,
  employeeId: A.uint(false),
  conditionType: A.en([
    'WORK_VISA',
    'WORK_PERMIT',
    'NOC',
    'POLICE_CLEARANCE',
    'HEC_EQUIVALENCE',
    'DOCUMENT_VERIFICATION',
    'MEDICAL_CLEARANCE',
    'OTHER',
  ]),
  title: A.str(150, false),
  requiredBefore: A.en(['ACTIVATION', 'TEACHING_ASSIGNMENT', 'PAYROLL']),
  deadline: A.date(),
  status: A.en(['PENDING', 'SUBMITTED', 'VERIFIED', 'WAIVED', 'FAILED', 'EXPIRED'], false, 'PENDING'),
  autoGenerated: A.bool(false),
  resolvedBy: A.uint(),
  resolvedAt: A.dt(),
  resolutionNotes: A.text(),
});
