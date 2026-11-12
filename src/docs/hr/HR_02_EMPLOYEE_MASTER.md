# SECTION 2 OF 12: EMPLOYEE MASTER (identity, contacts, bank, documents, foreign nationals, lifecycle, accounts)

Read `docs/hr/HR_00_CONVENTIONS.md` first. Migrations 102 and 103. Prerequisite: section 1 complete. Verify: `hr_settings`, `hr_employee_number_registry`, `requirePermission`, `scope.ts`, `models/hr/define.ts` and the e2e helpers exist, section 1 tests pass, and the academic end-to-end suite still passes.

## Goal
The employee record and everything attached to a person that does not depend on appointments: personal data, addresses, emergency contacts, dependants, bank accounts (encrypted), documents with expiry tracking, foreign national details and conditions, status lifecycle, change history, duplicate detection, and login account provisioning. Also migrate the unused `teachers_user` stub.

## Migration 102: `102-hr-employees-core.ts`
- `hr_employees`: `employee_number` unique; `user_id` fk users UNIQUE NULL; `category` enum(FACULTY, ADMINISTRATIVE, TECHNICAL, SUPPORT, MANAGEMENT); `employment_type` enum(PERMANENT, TENURE_TRACK, CONTRACT, VISITING, ADJUNCT, PART_TIME, PROBATION, INTERN); `status` enum(CANDIDATE, ONBOARDING, ACTIVE, ON_LEAVE, SUSPENDED, NOTICE, SEPARATED, RETIRED, ARCHIVED); `first_name`, `middle_name` NULL, `last_name`, `full_name` (maintained by the service for search); `father_or_husband_name` NULL; `gender` enum(MALE, FEMALE, OTHER); `date_of_birth`; `nationality` char(2); `is_foreign_national` bool; `cnic` char(13) NULL (digits only); `cnic_active_key` char(13) NULL with a UNIQUE index (the service sets it to the CNIC while the status is not SEPARATED, RETIRED or ARCHIVED, otherwise NULL, which gives a unique-among-active guarantee on MySQL); `passport_number` NULL; `marital_status` enum(SINGLE, MARRIED, DIVORCED, WIDOWED) NULL; `blood_group` NULL; `personal_email`, `personal_phone`, `official_email` NULL; `photo_path` NULL; `primary_department_id` fk NULL; `primary_office_id` fk NULL; `reporting_manager_employee_id` self fk NULL; `joining_date` date NULL; `confirmation_date` date NULL; `previous_employee_id` self fk NULL (rehire link); `created_by`, `updated_by`. Indexes on status, category, department, `full_name`, `cnic`.
- `hr_employee_status_history`: `employee_id`, `from_status`, `to_status`, `effective_date`, `reason`, `changed_by`, `created_at`.
- `hr_employee_change_log`: `employee_id`, `field_name`, `old_value`, `new_value` (masked for sensitive fields), `changed_by`, `source` enum(HR, SELF_SERVICE, IMPORT, SYSTEM), `created_at`.
- Add the foreign key from `hr_employee_number_registry.employee_id` to `hr_employees.id` (ON DELETE SET NULL). Add `hr_positions` filled count helper later (section 4).
- `teachers_user` migration: for each existing row create an employee (category FACULTY, employment type CONTRACT because the real type is unknown, status from `account_status` where it is clearly active, otherwise ONBOARDING; names from the linked user; date of birth and gender are required, so insert a clearly flagged placeholder only if the schema forces it, and prefer making those two columns nullable until HR completes the record, with a `profile_complete` bool default false). Register the existing `employee_number` in the registry as ASSIGNED with a NULL format. Do not drop `teachers_user`; add a comment in the migration and the docs about the decision.

## Migration 103: `103-hr-employee-details.ts`
- `hr_employee_addresses` (`employee_id`, `address_type` enum(CURRENT, PERMANENT), `line1`, `line2`, `city`, `district`, `province`, `postal_code`, `country` char(2)); unique (employee_id, address_type).
- `hr_emergency_contacts` (`employee_id`, `name`, `relationship`, `phone`, `alternate_phone`, `address`, `priority`).
- `hr_dependants` (`employee_id`, `name`, `relationship` enum(SPOUSE, CHILD, PARENT, SIBLING, OTHER), `date_of_birth`, `cnic_or_bform`, `is_nominee` bool, `nomination_share_percent` decimal(5,2) NULL).
- `hr_bank_accounts` (`employee_id`, `bank_name`, `branch_name`, `account_title`, `account_number_encrypted` text, `account_last4` char(4), `iban_encrypted` text NULL, `is_primary`, `status` enum(ACTIVE, CLOSED), `verified_at`, `verified_by`). One primary active account per employee (enforce in the service and with a generated unique key).
- `hr_employee_documents` (`employee_id`, `document_type` varchar(40), `document_number` NULL, `issue_date`, `expiry_date`, `file_path`, `original_name`, `mime_type`, `size_bytes`, `verification_status` enum(PENDING, VERIFIED, REJECTED, EXPIRED), `verified_by`, `verified_at`, `rejection_reason`, `notes`, `uploaded_by`). Index on (expiry_date, verification_status).
- `hr_foreign_details` (`employee_id` unique, `passport_number`, `passport_issue_date`, `passport_expiry_date`, `visa_type`, `visa_number`, `visa_expiry_date`, `work_permit_number`, `work_permit_expiry_date`, `sponsor_name`, `noc_status` enum(NOT_REQUIRED, PENDING, SUBMITTED, ISSUED, REJECTED), `police_clearance_status` enum(NOT_REQUIRED, PENDING, SUBMITTED, VERIFIED), `hec_equivalence_status` enum(NOT_REQUIRED, PENDING, SUBMITTED, VERIFIED, REJECTED), `arrival_date`, `residence_permit_expiry`, `notes`).
- `hr_employee_conditions` (same shape as `admission_conditions`): `employee_id`, `condition_type` enum(WORK_VISA, WORK_PERMIT, NOC, POLICE_CLEARANCE, HEC_EQUIVALENCE, DOCUMENT_VERIFICATION, MEDICAL_CLEARANCE, OTHER), `title`, `required_before` enum(ACTIVATION, TEACHING_ASSIGNMENT, PAYROLL), `deadline`, `status` enum(PENDING, SUBMITTED, VERIFIED, WAIVED, FAILED, EXPIRED), `auto_generated`, `resolved_by`, `resolved_at`, `resolution_notes`. Unique (employee_id, condition_type, title).
Permissions: add via `seedPermissions` only if you need a code that does not exist in section 1.

## Services (`src/services/hr/`)
- `cnic.ts` (pure): `normalizeCnic`, `isValidCnic` (13 digits, formatting accepted: `35202-1234567-1`), `maskCnic`. Mask passports and bank numbers with similar pure helpers in `privacy.ts`.
- `cryptoService.ts`: AES-256-GCM `encryptField` / `decryptField` using env `HR_DATA_KEY` (32 bytes base64); random IV per value; versioned ciphertext format so the key can rotate; unit tests for round trip, tamper detection and missing key behaviour.
- `employeeStatusEngine.ts` (pure): allowed transitions. CANDIDATE to ONBOARDING; ONBOARDING to ACTIVE or ARCHIVED; ACTIVE to ON_LEAVE, SUSPENDED, NOTICE, SEPARATED, RETIRED; ON_LEAVE to ACTIVE, NOTICE, SEPARATED; SUSPENDED to ACTIVE, NOTICE, SEPARATED; NOTICE to ACTIVE (rescinded), SEPARATED, RETIRED; SEPARATED and RETIRED to ARCHIVED (and to ONBOARDING only through the rehire function). Section 10 will call this engine; never duplicate the table.
- `employeeService.ts`: create (generates the employee number inside the transaction, sets `cnic_active_key`, writes status history and change log), update with field-level change logging and masking, change status (engine, effective date, reason, side effects: when the status becomes SEPARATED, RETIRED or ARCHIVED clear `cnic_active_key` and deactivate the user; when it returns to ACTIVE from SUSPENDED restore), duplicate detection (same CNIC or passport among employees; advisory warning if the CNIC matches an admission applicant profile or a student; return `warnings`, block only on an active employee with the same CNIC), rehire (creates a new employee linked through `previous_employee_id`).
- `documentService.ts`: upload (reuse the existing multer pattern, allowed types, size limit, safe file names), verify and reject, expiry classification (`EXPIRED`, `EXPIRING_SOON` using `hr_settings.document_expiry_warning_days`, `VALID`), list expiring documents.
- `foreignNationalService.ts` and pure `foreignConditionsEngine.ts`: auto-generate conditions for foreign nationals (work visa or permit, NOC, police clearance, HEC equivalence of degrees, document verification) with deadlines relative to the joining date; auto-verify a condition when the related field becomes ISSUED or VERIFIED; evaluate whether an employee can be activated or assigned to teach (`blockersFor(employeeId, stage)`), the same idea as `admission_conditions`; passport and visa expiry before a configurable horizon become blockers.
- `accountService.ts`: provision a login account for an employee (role FACULTY or STAFF by category, or an explicit allowed role), temporary password shown once, `must_change_password` true; reset password (same); deactivate and reactivate; link and unlink; never e-mail anything. Audit every action. Creating an account for a status below ONBOARDING returns 409.
- `employeeQuery.ts`: list with filters (search by name, number, CNIC prefix, category, type, status, department, office, `expiringWithinDays`), always applying `applyScopeFilter` from section 1. Lists return masked CNIC.

## Controllers and routes (`src/routes/hr/employeeRoutes.ts`)
```
GET   /admin/hr/employees                         hr.employee.read   (scoped, masked)
POST  /admin/hr/employees                         hr.employee.create (returns warnings)
GET   /admin/hr/employees/:id                      hr.employee.read   (scoped; unmasked identity only with hr.employee.identity.read and then logSensitiveAccess)
PATCH /admin/hr/employees/:id                      hr.employee.update
POST  /admin/hr/employees/:id/status               hr.employee.status (body: status, effectiveDate, reason)
GET   /admin/hr/employees/:id/status-history       hr.employee.read
GET   /admin/hr/employees/:id/change-log           hr.employee.read
PUT   /admin/hr/employees/:id/addresses            hr.employee.update
GET/POST/PATCH/DELETE /admin/hr/employees/:id/emergency-contacts[/:contactId]   hr.employee.read / hr.employee.update
GET/POST/PATCH/DELETE /admin/hr/employees/:id/dependants[/:dependantId]         hr.employee.read / hr.employee.update
GET   /admin/hr/employees/:id/bank-accounts       hr.employee.bank.read (masked; unmasked requires the same permission plus ?reveal=true and logs access)
POST/PATCH/DELETE /admin/hr/employees/:id/bank-accounts[/:accountId]            hr.employee.bank.update
GET   /admin/hr/employees/:id/documents           hr.document.read
POST  /admin/hr/employees/:id/documents           hr.document.manage (multipart)
GET   /admin/hr/documents/:documentId/file        hr.document.read   (streams the file; logs access for identity documents)
POST  /admin/hr/documents/:documentId/verify      hr.document.verify (body: VERIFY or REJECT with reason)
GET   /admin/hr/documents/expiring                hr.document.read   (query: withinDays)
GET/PUT /admin/hr/employees/:id/foreign-details   hr.employee.read / hr.employee.update
GET   /admin/hr/employees/:id/conditions          hr.employee.read
POST  /admin/hr/employees/:id/conditions          hr.employee.update (manual condition)
POST  /admin/hr/employees/:id/conditions/sync     hr.employee.update
PATCH /admin/hr/employee-conditions/:conditionId  hr.document.verify (actions SUBMIT, VERIFY, WAIVE with reason, FAIL with reason, EXTEND with later deadline and reason)
GET   /admin/hr/employees/:id/blockers?stage=ACTIVATION|TEACHING_ASSIGNMENT|PAYROLL   hr.employee.read
POST  /admin/hr/employees/:id/account             hr.access.manage   (provision; returns the temporary password once)
POST  /admin/hr/employees/:id/account/reset-password   hr.access.manage
POST  /admin/hr/employees/:id/account/deactivate  hr.access.manage
POST  /admin/hr/employees/:id/rehire              hr.employee.create
```
Uploaded files go to a dedicated HR directory outside the public static path; the file route checks permission and scope.

## Edge cases to handle
Employee without an account; two active employees with the same CNIC (409) versus a separated employee being rehired; CNIC formatting variants; name changes (keep history in the change log); an employee whose `user_id` points to a deactivated user; foreign national who becomes Pakistani (clear conditions, keep history); document expiring on the day it is checked; replacing a document keeps the old one as history; bank account change requires re-verification; lifecycle transitions that are illegal; missing `HR_DATA_KEY` in production; large file uploads and wrong MIME types; department head requesting an employee outside their scope (404, not 403, to avoid leaking existence).

## Tests
- Unit (`tests/hr/employee.test.ts`): CNIC normalise, validate, mask; crypto round trip and tamper; status engine matrix (every allowed and disallowed pair); foreign conditions generation and blockers; document expiry classification; employee number integration with the section 1 template.
- E2E (`tests/hr/employee-e2e.py`): create faculty with number issued; duplicate CNIC active rejected; separated then rehire works and links; change log shows who changed what with masked values; status transitions legal and illegal; account provisioning with forced password change and login through `/staff/login`; bank account encrypted in the database (query the table directly and confirm the plaintext is absent), masked in list, reveal logged in `hr_sensitive_access_log`; document upload, verify, reject, expiring list; foreign national conditions generated, blocked activation until verified or waived; scope tests (department head cannot read an outside employee; employee without permission gets 403); 20 concurrent creates produce 20 distinct numbers; `teachers_user` migration round trip with sample rows.
- Migration round trip and regression as in the conventions.

## Definition of done
All endpoints work with correct permissions, scope, masking and logging; sensitive fields are encrypted at rest; migrations apply on fresh and legacy databases (including `teachers_user` rows) and roll back; every test passes; docs updated; report written.
