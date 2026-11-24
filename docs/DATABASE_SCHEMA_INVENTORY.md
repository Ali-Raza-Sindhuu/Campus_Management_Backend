# Database schema inventory

Inventory date: 2026-11-04. This document records the schema currently defined by the Sequelize models/migrations and verified against the configured MySQL database. No tables are listed here that were not observed in the live database.

## Architecture and consolidation decision

The project uses one MySQL database and one shared authentication identity table, `users`. The three domain account tables are intentional one-to-one extensions of that identity:

- `students_user` identifies a student portal account.
- `teachers_user` identifies a teacher account.
- `administration_user` identifies an administration account.

`student_profiles` stores profile attributes and is not a duplicate account table. Admission records currently use the existing `users.id` as `student_user_id` for backward compatibility with the active API; this is the main relationship that should be migrated to `students_user.id` in a future versioned migration after all application services are updated.

No obsolete or duplicate tables were found in the inspected live database. No table was dropped. The previous implicit `sequelize.sync()` schema creation was removed from the migration runner; migration `004-admission-schema` now makes admission tables available on fresh installations.

## Live table inventory

Column notation: `name type [NULL|NOT NULL] [default]`. `PK` and `UQ` identify primary and unique constraints. `IDX` identifies an indexed column. Foreign keys are listed separately.

### Shared authentication and administration

| Table | Purpose | Columns | Foreign keys / indexes |
|---|---|---|---|
| `users` | Shared credential identity | `id` int unsigned PK; `name` varchar(150) NOT NULL; `email` varchar(190) NULL UQ; `phone` varchar(30) NULL UQ; `password_hash` varchar(255) NOT NULL; `role_id` int unsigned NOT NULL IDX; `is_active` tinyint NOT NULL default 1; `email_verified_at` datetime NULL; `phone_verified_at` datetime NULL; `last_login_at` datetime NULL; `created_at`, `updated_at` datetime NOT NULL | `role_id → roles.id` |
| `roles` | Configurable top-level roles currently used by the API | `id` int unsigned PK; `name` enum(`SUPER_ADMIN`,`ADMIN`,`STUDENT`) NOT NULL UQ; `created_at`, `updated_at` datetime NOT NULL | — |
| `administration_user` | Administration account domain link | `id` int unsigned PK; `user_id` int unsigned NOT NULL UQ; `staff_number` varchar(40) NULL UQ; `account_status` varchar(30) NOT NULL default `ACTIVE` IDX; `created_at`, `updated_at` datetime NOT NULL | `user_id → users.id` |
| `system_permissions` | Permission catalog foundation | `id` int unsigned PK; `code` varchar(100) NOT NULL UQ; `name` varchar(150) NOT NULL; `description` text NULL; `created_at`, `updated_at` datetime NOT NULL | — |
| `role_permissions` | Role/permission junction | `role_id` int unsigned PK; `permission_id` int unsigned PK; `created_at`, `updated_at` datetime NOT NULL | `role_id → roles.id`; `permission_id → system_permissions.id` |
| `user_role_assignments` | User-specific role assignments | `user_id` int unsigned PK; `role_id` int unsigned PK; `assigned_by` int unsigned NULL IDX; `assigned_at`, `created_at`, `updated_at` datetime NOT NULL | `user_id → users.id`; `role_id → roles.id`; `assigned_by → users.id` |
| `audit_logs` | Sensitive-action audit trail foundation | `id` bigint unsigned PK; `actor_user_id` int unsigned NULL IDX; `action` varchar(100) NOT NULL; `entity_type` varchar(100) NOT NULL IDX; `entity_id` varchar(64) NULL; `metadata` JSON NULL; `created_at` datetime NOT NULL | `actor_user_id → users.id`; composite index `entity_type, entity_id` |
| `auth_sessions` | Persistent login sessions | `id` varchar(64) PK; `user_id` int unsigned NOT NULL IDX; `expires_at` datetime NOT NULL IDX; `created_at`, `updated_at` datetime NOT NULL | `user_id → users.id` |
| `schema_migrations` | Migration execution ledger | `name` varchar(120) PK; `applied_at` datetime NOT NULL | — |

### Student domain

| Table | Purpose | Columns | Foreign keys / indexes |
|---|---|---|---|
| `students_user` | Student portal account domain | `id` int unsigned PK; `user_id` int unsigned NOT NULL UQ; `student_number` varchar(40) NULL UQ; `account_status` varchar(30) NOT NULL default `ACTIVE` IDX; `created_at`, `updated_at` datetime NOT NULL | `user_id → users.id` |
| `student_profiles` | Student personal profile | `id` int unsigned PK; `user_id` int unsigned NOT NULL UQ; `date_of_birth` date NULL; `gender` varchar(30) NULL; `cnic` varchar(30) NULL UQ; `nationality` varchar(80) NULL; `address` text NULL; `created_at`, `updated_at` datetime NOT NULL | `user_id → users.id` |
| `student_guardians` | Guardian information used by applications | `id` int unsigned PK; `student_user_id` int unsigned NOT NULL IDX; `guardian_name` varchar(150) NOT NULL; `relationship` varchar(60) NOT NULL; `phone` varchar(30) NOT NULL; `occupation` varchar(100) NULL; `address` text NULL; `created_at`, `updated_at` datetime NOT NULL | `student_user_id → users.id` |

### Teacher domain

| Table | Purpose | Columns | Foreign keys / indexes |
|---|---|---|---|
| `teachers_user` | Teacher account domain foundation | `id` int unsigned PK; `user_id` int unsigned NOT NULL UQ; `employee_number` varchar(40) NULL UQ; `account_status` varchar(30) NOT NULL default `ACTIVE` IDX; `created_at`, `updated_at` datetime NOT NULL | `user_id → users.id` |

No teacher profile, appointment, assignment, or course tables are currently defined or present in the database.

### Shared academic master data

| Table | Purpose | Columns | Foreign keys / indexes |
|---|---|---|---|
| `departments` | Department master data | `id` int unsigned PK; `name` varchar(150) NOT NULL UQ; `code` varchar(30) NOT NULL UQ; `description` text NULL; `is_active` tinyint NULL default 1; `created_at`, `updated_at` datetime NOT NULL | — |
| `degrees` | Degree master data | `id` int unsigned PK; `name` varchar(150) NOT NULL; `abbreviation` varchar(20) NOT NULL UQ; `description` text NULL; `typical_duration` varchar(50) NULL; `is_active` tinyint NULL default 1; `created_at`, `updated_at` datetime NOT NULL | — |
| `programs` | Programme master data | `id` int unsigned PK; `department_id` int unsigned NOT NULL IDX; `degree_id` int unsigned NOT NULL IDX; `name` varchar(180) NOT NULL; `code` varchar(40) NOT NULL UQ; `description` text NULL; `duration` varchar(50) NULL; `credit_hours` int unsigned NULL; `is_active` tinyint NULL default 1; `created_at`, `updated_at` datetime NOT NULL | `department_id → departments.id`; `degree_id → degrees.id` |

### Admission module

| Table | Purpose | Columns | Foreign keys / indexes |
|---|---|---|---|
| `admission_sessions` | Admission-cycle configuration | `id` int unsigned PK; `name` varchar(100) NOT NULL; `academic_year` varchar(20) NOT NULL; `session_type` enum(`SPRING`,`FALL`,`SUMMER`,`OTHER`) NOT NULL; `application_start_date`, `application_end_date` date NOT NULL; `description` text NULL; `status` enum(`DRAFT`,`UPCOMING`,`OPEN`,`CLOSED`,`ARCHIVED`) NULL default `DRAFT` IDX; `is_active` tinyint NULL default 1; `created_at`, `updated_at` datetime NOT NULL | — |
| `program_admission_sessions` | Programme availability and fee per admission cycle | `id` int unsigned PK; `program_id` int unsigned NOT NULL IDX; `admission_session_id` int unsigned NOT NULL IDX; `application_fee` decimal(12,2) NOT NULL; `available_seats` int unsigned NOT NULL; `minimum_percentage` decimal(5,2) NULL; `eligibility_description` text NULL; `is_available` tinyint NULL default 1; `created_at`, `updated_at` datetime NOT NULL | `program_id → programs.id`; `admission_session_id → admission_sessions.id`; unique `(program_id, admission_session_id)` |
| `admission_applications` | Student admission application/draft | `id` int unsigned PK; `application_number` varchar(40) NULL UQ; `student_user_id` int unsigned NOT NULL IDX; `admission_session_id` int unsigned NOT NULL IDX; `program_admission_session_id` int unsigned NOT NULL IDX; `application_source` enum(`ONLINE`) NULL default `ONLINE`; `application_status` enum(`DRAFT`,`SUBMITTED`,`UNDER_REVIEW`,`NEEDS_CORRECTION`,`VERIFIED`,`ELIGIBLE`,`INELIGIBLE`,`ACCEPTED`,`REJECTED`,`WAITLISTED`,`WITHDRAWN`,`ENROLLED`) NULL default `DRAFT` IDX; `payment_status` enum(`UNPAID`,`PENDING_VERIFICATION`,`PAID`,`FAILED`,`REFUNDED`,`WAIVED`) NULL default `UNPAID`; `submitted_at` datetime NULL; `created_at`, `updated_at` datetime NOT NULL | `student_user_id → users.id`; `admission_session_id → admission_sessions.id`; `program_admission_session_id → program_admission_sessions.id`; unique `(student_user_id, admission_session_id, program_admission_session_id)` |
| `academic_records` | Academic records attached to an application | `id` int unsigned PK; `application_id` int unsigned NOT NULL IDX; `qualification_level` varchar(40) NOT NULL; `institution_name` varchar(180) NOT NULL; `board` varchar(120) NULL; `passing_year` int NULL; `obtained_marks` int NULL; `total_marks` int NULL; `percentage` decimal(5,2) NULL; `subject_group` varchar(100) NULL; `created_at`, `updated_at` datetime NOT NULL | `application_id → admission_applications.id` |
| `application_documents` | Private uploaded application documents | `id` int unsigned PK; `application_id` int unsigned NOT NULL IDX; `document_type` varchar(80) NOT NULL; `file_path` varchar(500) NOT NULL; `original_filename` varchar(255) NOT NULL; `mime_type` varchar(100) NOT NULL; `file_size` int unsigned NOT NULL; `verification_status` enum(`PENDING`,`VERIFIED`,`REJECTED`,`CORRECTION_REQUIRED`) NULL default `PENDING`; `verification_remarks` text NULL; `uploaded_at` datetime NULL; `verified_by` int unsigned NULL IDX; `verified_at` datetime NULL; `created_at`, `updated_at` datetime NOT NULL | `application_id → admission_applications.id`; `verified_by → users.id` |
| `admission_fee_vouchers` | Admission processing-fee voucher | `id` int unsigned PK; `application_id` int unsigned NOT NULL UQ; `voucher_number` varchar(50) NOT NULL UQ; `amount` decimal(12,2) NOT NULL; `issue_date`, `due_date` date NOT NULL; `status` enum(`UNPAID`,`PENDING_VERIFICATION`,`PAID`,`EXPIRED`,`WAIVED`) NULL default `UNPAID`; `created_at`, `updated_at` datetime NOT NULL | `application_id → admission_applications.id` |
| `payments` | Admission payment claims and verification | `id` int unsigned PK; `application_id` int unsigned NOT NULL IDX; `voucher_id` int unsigned NOT NULL IDX; `amount` decimal(12,2) NOT NULL; `payment_method` varchar(40) NOT NULL; `transaction_reference` varchar(120) NULL UQ; `payment_status` enum(`PENDING_VERIFICATION`,`PAID`,`FAILED`,`REFUNDED`) NULL default `PENDING_VERIFICATION`; `payment_date` datetime NULL; `verified_by` int unsigned NULL; `verified_at` datetime NULL; `created_at`, `updated_at` datetime NOT NULL | `application_id → admission_applications.id`; `voucher_id → admission_fee_vouchers.id`; `verified_by → users.id` |
| `admission_status_history` | Immutable application status history | `id` int unsigned PK; `application_id` int unsigned NOT NULL IDX; `previous_status` varchar(40) NULL; `new_status` varchar(40) NOT NULL; `remarks` text NULL; `changed_by` int unsigned NULL; `changed_at` datetime NULL | `application_id → admission_applications.id`; `changed_by → users.id` |

## Implemented modules not present in the database

No tables were found for LMS, examinations, attendance, finance beyond admission payments, library, hostel, transport, internships, quality assurance, helpdesk, mobile devices, integrations, CMS, AI/analytics, faculties, academic semesters, courses, classrooms, or organizational units. They are not included in this inventory because the task requires actual source/live structures, not speculative tables.

## Migration authority

The authoritative migration sequence is:

1. `001-phase2`: shared identity and academic/admission master data.
2. `002-auth-sessions`: persistent sessions.
3. `003-domain-account-foundation`: student, teacher, administration account domains, permissions, assignments, and audit foundation.
4. `004-admission-schema`: admission transactions and document/payment tables.
5. `005-document-reviewer`: document reviewer attribution.

`npm.cmd run migrate` is idempotent through `schema_migrations`. It no longer calls `sequelize.sync()`, so schema changes must be introduced through ordered migrations.

## Verification addendum (2026-11-05)

The inventory above predates the manual-admission and database-testing migrations. The current migration authority also includes:

6. `006-admission-wizard-fields`.
7. `007-admission-requirements-and-payment-review`.
8. `008-manual-admissions`: makes `admission_applications.student_user_id` nullable, extends `application_source` to `ONLINE|MANUAL`, and adds `applicant_profile`, `applicant_guardian`, `created_by`, and `updated_by`.
9. `009-manual-document-audit`: adds nullable `application_documents.uploaded_by`.
10. `010-database-test-registry`: adds `db_test_runs` and `db_test_records` for registry-scoped test data cleanup.

The database-testing console uses the configured CMS database connection and is disabled by default and in production. It exposes schema metadata and registered test records, not arbitrary SQL. Do not create a separate `_test` database or apply migrations as part of routine verification; inspect the configured database read-only and apply schema changes only with explicit authorization.
