# 02 — Data Model (every table)

> Status: **FINAL v1.0** — 2026-12-13. Owner of all table/column names. Read `01-SYSTEM_ARCHITECTURE.md` first.
> Mapping from today's tables to these tables is in `04-BACKEND_STRUCTURE_AND_CLEANUP.md §5`.

## 0. Conventions (apply to every table)

| Rule | Value |
|---|---|
| Engine / charset | InnoDB, `utf8mb4_0900_ai_ci` |
| Table names | `snake_case`, plural, module prefix only where ambiguous (`hr_`, `lib_`, `fin_` not used unless needed) |
| Primary key | `id BIGINT UNSIGNED AUTO_INCREMENT` |
| Public id | `public_id CHAR(26)` (ULID) on tables exposed in URLs to students/applicants/public (applications, invoices, students, documents) — never expose sequential ids outside admin |
| Foreign keys | `<singular>_id`, always indexed, `ON DELETE RESTRICT` unless stated |
| Audit columns | `created_at`, `updated_at` (DATETIME(3) UTC), `created_by`, `updated_by` (FK users, nullable) |
| Soft delete | `deleted_at` only on master data (people, catalogue, buildings/rooms). Transactions are never deleted — they are cancelled/reversed |
| Optimistic lock | `version INT UNSIGNED DEFAULT 1` on editable aggregates (marked **[v]**) |
| Status | `status VARCHAR(30)` validated by Zod enum in code (not MySQL ENUM, so new states need no ALTER) |
| Money | `DECIMAL(14,2)`; currency implicit PKR (`currency CHAR(3)` only on finance tables) |
| Codes | Human codes (`code`) unique, uppercase, immutable after use |
| JSON | Only for truly schemaless data (form snapshots, audit before/after, settings values) |
| Files | Never store paths in domain tables: reference `files.id`. **Exception (P1a):** public website media use `*_image_url` columns holding a public path (`/images/…` = frontend static, `/media/…` = API-served `storage/public`) until the `files` module and admin media library exist. Demo photos: seed `0270-public-images.js` (see doc 04 rule 9a) |

**P1a public-website columns (migrations 0001–0009, 2026-12-13):** `institution_profile` holds tagline, about, vision, mission, motto and `social_links` JSON. `faculties` adds `dean_name`, `dean_title`, `summary`, `hero_image_url` and `sort_order`. `departments` adds `hod_name` and `summary`. `programs` adds `is_featured`, `summary` and `career_prospects` JSON. `admission_cycles` adds `test_date`, `merit_list_date` and `classes_start_on`. `fee_heads` adds `is_one_time`. `fee_structures` adds `academic_year_label`. `scholarship_schemes` adds `summary`, `eligibility`, `how_to_apply` and `renewal_min_cgpa`. `vacancies` adds `slug` and `requirements` JSON. `buildings` adds `photo_url`. New tables are `testimonials` and `admission_leads`, and `cms_pages.sections` is JSON blocks. The migration files are the exact column list. Later phases extend these tables and do not rename them.

Legend: **PK** primary key, **FK** foreign key, **U** unique, **[v]** has version column.

---

## M01 Identity & Access

| Table | Key columns |
|---|---|
| `users` [v] | id, public_id, username U, email U (official), personal_email, phone, full_name, avatar_file_id, password_hash, must_change_password, status (`active`,`locked`,`disabled`), last_login_at, failed_login_count, locked_until, mfa_enabled, mfa_secret (AES-256-GCM), mfa_last_step |
| `user_recovery_codes` | id, user_id FK, code_hash (keyed), used_at, U(user_id, code_hash) |
| `roles` [v] | id, code U (`REGISTRAR`), name, description, is_system (cannot delete), status |
| `schema_migrations` / `schema_seeds` | name PK, applied_at — which migration and seed files ran (written by `src/db/cli.js`) |
| `permissions` | id, code U (`finance.invoices.approve`), module, resource, action, description — **seeded from code**, not edited in UI |
| `role_permissions` | role_id FK, permission_id FK — PK(role_id, permission_id) |
| `user_roles` | id, user_id FK, role_id FK, scope_type (`global`,`faculty`,`department`,`program`,`building`), scope_id, valid_from, valid_to — U(user_id, role_id, scope_type, scope_id) |
| `auth_sessions` | id, realm (`member`,`applicant`), subject_id (users.id or applicant_accounts.id), token_hash U, portal (`admin`,`teacher`,`student`,`applicant`), ip, user_agent, created_at, last_seen_at, expires_at, revoked_at |
| `password_reset_tokens` | id, realm, subject_id, token_hash U, expires_at, used_at |
| `login_attempts` | id, identifier, realm, ip, success, created_at (rate limiting & lockout) |
| `audit_logs` | id, actor_user_id, actor_realm, action (`create`,`update`,`delete`,`approve`,`login`…), entity_type, entity_id, before JSON, after JSON, ip, user_agent, request_id, created_at — append-only |

## M02 Settings

| Table | Key columns |
|---|---|
| `institution_profile` (1 row) | name, short_name, motto, logo_file_id, address, city, phone, email, website, hec_code, established_year, timezone, currency |
| `settings` | key U (`registration.max_credit_hours`), value JSON, module, description, updated_by |
| `number_sequences` | id, code U (`STUDENT_REG_NO`, `EMPLOYEE_NO`, `INVOICE_NO`, `APPLICATION_NO`, `RECEIPT_NO`), pattern (`{YY}-{PROG}-{SEQ:4}`), scope_key, next_value — locked with `FOR UPDATE` |
| `email_templates` [v] | code U, subject, body_html, variables JSON, status |
| `document_templates` [v] | code U (`OFFER_LETTER`, `TRANSCRIPT`, `EXPERIENCE_LETTER`), body_html, page_size, status |
| `files` | id, public_id, disk (`private`,`public`), path, original_name, mime, size_bytes, sha256, uploaded_by, owner_type, owner_id |
| `outbox_events` | id, event_type, aggregate_type, aggregate_id, payload JSON, status (`pending`,`processed`,`failed`), attempts, available_at, processed_at, last_error |
| `idempotency_keys` | key U, realm, subject_id, request_hash, response JSON, created_at |

## M03 Campus & Facilities

| Table | Key columns |
|---|---|
| `buildings` [v] | id, code U, name, building_type, status, total_floors, basement_floors, gender_restriction, managed_by_department_id FK, year_built, covered_area_sqft, latitude, longitude, photo_file_id, description, is_public, deleted_at |
| `floors` | id, building_id FK, level (int, U with building), name ("Ground Floor"), floor_plan_file_id |
| `rooms` [v] | id, code U, building_id FK, floor_id FK, number, name, room_type, capacity, exam_capacity, area_sqft, owner_department_id FK, is_bookable, is_accessible, status, notes, deleted_at |
| `features` | id, code U (`PROJECTOR`,`AC`,`SMART_BOARD`,`LAB_PC`,`SOUND`), name, icon |
| `room_features` | room_id FK, feature_id FK, quantity — PK(room_id, feature_id) |
| `room_bookings` | id, room_id FK, starts_at, ends_at, booking_type, source_type (`timetable_slot`,`exam_session`,`admission_test_session`,`event`,`maintenance`), source_id, title, booked_by, status (`requested`,`confirmed`,`cancelled`), INDEX(room_id, starts_at, ends_at) |
| `maintenance_requests` [v] | id, ticket_no U, building_id FK, room_id FK null, asset_id FK null, category (`electrical`,`plumbing`,`it`,`furniture`,`civil`,`hvac`,`cleaning`,`other`), priority, title, description, blocks_room, assigned_employee_id, status (`open`,`in_progress`,`on_hold`,`resolved`), resolution, reported_by, resolved_at |
| `maintenance_photos` (migration 0063) | id, request_id FK, kind (`problem`,`done`), file_id FK `files`, created_by (CA12) |
| `asset_categories` | id, code U, name |
| `assets` [v] | id, asset_tag U, category_id FK, name, make_model, serial_no, room_id FK (current location), custodian_employee_id, purchase_date, purchase_cost, warranty_until, status (`in_use`,`in_store`,`under_repair`,`disposed`) |
| `asset_movements` | id, asset_id FK, from_room_id, to_room_id, status_after, moved_by, moved_at, reason |

## M04 Academic Catalogue

| Table | Key columns |
|---|---|
| `faculties` [v] | id, code U, name, dean_employee_id FK, description, office_room_id FK, is_public, status |
| `departments` [v] | id, code U, name, faculty_id FK, hod_employee_id FK, office_room_id FK, email, phone, is_public, status |

> **P1a (migration 0011, 2026-12-13):** `faculties.office_room_id` and `departments.office_room_id` (FK `rooms`, nullable) are live. Until HR employees exist (P3), the dean and HOD are stored as text — `faculties.dean_name`, `dean_title`, `departments.hod_name`; P3 adds `dean_employee_id` / `hod_employee_id` and backfills by name. Both tables are soft-deleted (`deleted_at`); a deleted row keeps its code (codes are never reused). `status`: `active`, `inactive` (inactive hides it from the public site and new programmes).
| `degree_levels` | id, code U (`BS`,`MS`,`MPHIL`,`PHD`,`ASSOC`,`DIPLOMA`,`CERT`), name, hec_level, min_years, max_years, min_credit_hours |
| `programs` [v] | id, code U, name, short_name, department_id FK, degree_level_id FK, duration_years, total_semesters, total_credit_hours, min_cgpa_graduation, mode (`morning`,`evening`,`weekend`), shift, is_public, admission_open, description, career_prospects, hero_file_id, status (`draft`,`active`,`suspended`,`discontinued`) |
| `program_learning_outcomes` | id, program_id FK, code (`PLO1`), statement, sort_order |
| `courses` [v] | id, code U (`CS-101`), title, department_id FK, credit_hours_theory, credit_hours_lab, contact_hours, course_type (`core`,`elective`,`general`,`thesis`,`project`,`internship`), level, description, status. P1a migration 0012 adds `contact_hours`, `level`, CLO/prerequisite/equivalency tables to the initial catalogue migration. |
| `course_prerequisites` | course_id FK, prerequisite_course_id FK, min_grade, rule_group (OR groups) |
| `course_equivalencies` | course_id FK, equivalent_course_id FK |
| `course_learning_outcomes` | id, course_id FK, code (`CLO1`), statement, bloom_level |
| `clo_plo_mappings` | clo_id FK, plo_id FK, weight |
| `curricula` [v] | id, program_id FK, code U, name ("BSCS 2025 Scheme"), effective_from_batch_year, total_credit_hours, status (`draft`,`submitted`,`approved`,`active`,`retired`), approved_by, approved_at. P1a migration 0013 adds approval metadata and elective groups/links. Migration 0039 (2026-12-17) adds `submitted_by`, `submitted_at` (maker–checker: the approver must differ), `review_note` (why it was returned to draft) and `cloned_from_id` (the version it was copied from). |
| `curriculum_courses` | id, curriculum_id FK, course_id FK, semester_number, course_category (`core`,`major_elective`,`gen_ed`,`interdisciplinary`), elective_group_id FK null, sort_order |
| `curriculum_elective_groups` | id, curriculum_id FK, name, min_credits, min_courses |
| `grading_schemes` [v] | id, code U, name, is_default |
| `grading_scheme_bands` | id, grading_scheme_id FK, letter, min_percent, max_percent, grade_point, is_passing |
| `academic_policies` | id, code U (`PROBATION_CGPA`,`DISMISSAL_CGPA`,`MAX_CREDITS_PER_TERM`,`MIN_CREDITS_PER_TERM`,`MIN_ATTENDANCE_PERCENT`,`REPEAT_RULES`), value JSON, effective_from. P1a migration 0014 creates policy and grading tables. |

## M05 Academic Operations

| Table | Key columns |
|---|---|
| `academic_years` | id, code U (`2026-27`), starts_on, ends_on, status (`planned`,`current`,`closed`) |
| `terms` [v] | id, academic_year_id FK, code U (`FA26`), name ("Fall 2026"), term_type (`fall`,`spring`,`summer`), starts_on, ends_on, classes_start_on, classes_end_on, midterm_start, midterm_end, final_start, final_end, result_publish_on, timetable_published, status (`planned`,`registration`,`in_progress`,`exams`,`result_pending`,`closed`). P1a migrations 0015 and 0019 add the schedule dates and publication flag. |
| `calendar_events` | id, term_id FK null, term_milestone null (`classes_start`,`classes_end`,`midterms`,`finals`,`results` — generated from the term, read-only on the calendar; U(term_id, term_milestone), migration 0040), title, category (`holiday`,`exam`,`registration`,`event`,`deadline`), starts_on, ends_on, is_public, description |
| `batches` [v] | id, program_id FK, curriculum_id FK, intake_term_id FK, code U (`BSCS-F26`), name, expected_graduation_term_id, status. P1a migration 0016 creates batches and batch sections. |
| `batch_sections` | id, batch_id FK, code (`A`,`B`), capacity, advisor_employee_id (nullable employee reference; HR employee records are not available yet), shift |
| `course_offerings` [v] | id, term_id FK, course_id FK, department_id FK, offered_for_batch_id FK null, status (`planned`,`open`,`closed`,`cancelled`) — U(term, course, batch). P1a migration 0017 creates this table. |
| `class_sections` [v] | id, course_offering_id FK, code U per offering (`A`), batch_section_id FK null, max_seats, enrolled_count, instructor_employee_id (nullable employee reference; HR employee records are not available yet), co_instructor_employee_id FK null, grading_scheme_id FK, delivery (`onsite`,`online`,`hybrid`), status. P1a migration 0018 creates class sections and timetable tables. |
| `timetable_slots` | id, class_section_id FK, day_of_week (1–7), start_time, end_time, room_id FK, slot_type (`lecture`,`lab`,`tutorial`) — conflict-checked against room, instructor, batch_section |
| `teaching_periods` | id, code (`P1`), start_time, end_time, sort_order (university bell schedule) |

## M06 Admissions

| Table | Key columns |
|---|---|
| `applicant_accounts` | id, public_id, email U, phone, password_hash, email_verified_at (unused: no mail service), full_name, status, must_change_password, failed_login_count, locked_until, last_login_at (migration 0060) |
| `applicant_otps` (unused: no mail service) | id, applicant_account_id/email, purpose, code_hash, expires_at, attempts, consumed_at |
| `admission_cycles` [v] | id, code U (`FA26`), name, intake_term_id FK, opens_at, closes_at, application_fee, status (`draft`,`open`,`closed`,`archived`) |
| `admission_cycle_programs` | id, cycle_id FK, program_id FK, total_seats, requires_test, requires_interview, eligibility_rule_set_id FK, merit_formula_id FK, status — U(cycle, program) |
| `quota_types` | id, code U (`OPEN`,`SPORTS`,`DISABLED`,`HAFIZ`,`EMPLOYEE_WARD`,`FATA`,`OVERSEAS`), name |
| `admission_seat_quotas` | id, cycle_program_id FK, quota_type_id FK, seats |
| `eligibility_rule_sets` / `eligibility_rules` | rule set: id, name; rule: id, rule_set_id, qualification_level (`matric`,`intermediate`,`bachelor`), min_percent, required_subjects JSON, min_test_score |
| `merit_formulas` | id, name, weights JSON (`{matric:10, inter:40, test:50, interview:0}`), tie_breakers JSON |
| `admission_applications` [v] | id, public_id, application_no U, applicant_account_id FK, cycle_id FK, personal JSON snapshot (name, cnic, dob, gender, father name, domicile, address), is_international, **channel** (`online` \| `walk_in`, migration 0038), **recorded_by** FK users (walk-in officer), fee_status, fee_reference, status, submitted_at, decision_at |
| `admission_application_preferences` | id, application_id FK, cycle_program_id FK, preference_order, quota_type_id FK, status |
| `admission_application_qualifications` | id, application_id FK, level, board_university, institution, passing_year, roll_no, total_marks, obtained_marks, percent, subjects JSON |
| `admission_document_types` | id, code U (`CNIC`,`MATRIC_DMC`,`INTER_DMC`,`PHOTO`,`DOMICILE`), name, is_mandatory, accepted_mime |
| `admission_application_documents` | id, application_id FK, document_type_id FK, file_id FK, status (`pending`,`verified`,`rejected`), reviewer_id, remarks, version |
| `admission_application_events` | id, application_id FK, from_status, to_status, actor, note (internal/public flag), created_at |
| `admission_test_sessions` | id, cycle_id FK, test_name, starts_at, duration_min, room_booking via `room_bookings`, capacity, status |
| `admission_test_candidates` | id, session_id FK, application_id FK, roll_no U, seat_room_id FK, seat_no, attendance, marks, verified_by, status |
| `admission_interviews` | id, application_id FK, cycle_program_id FK, scheduled_at, room_id FK/online_link, panel JSON (employee ids), score, remarks, status |
| `merit_runs` | id, cycle_program_id FK, quota_type_id FK, run_no, formula snapshot JSON, status (`draft`,`published`), published_at |
| `merit_list_entries` | id, merit_run_id FK, application_id FK, aggregate, position, decision (`offer`,`waitlist`,`none`) |
| `admission_offers` [v] | id, public_id, offer_no U, application_id FK, cycle_program_id FK, quota_type_id FK, offer_letter_file_id, expires_at, status (`issued`,`accepted`,`declined`,`expired`,`fee_paid`,`enrolled`,`revoked`) |
| `admission_seat_ledger` | id, cycle_program_id FK, quota_type_id FK, offer_id FK, movement (`hold`,`release`,`confirm`), created_at |
| `admission_leads` | id, name, email, phone, program_interest_id, source (`website`,`walk_in`,`fair`,`referral`), status, assigned_to, notes |
| `admission_grievances` | id, application_id FK, category, description, status, response, resolved_by |
| `room_bookings` | id, room_id FK, starts_at, ends_at, booking_type, source_type/id, title, booked_by, status — shared room conflict calendar for admissions tests and interviews |
| `admission_interview_scores` | id, interview_id FK, criterion, score, remarks, scored_by — one score per panel criterion |
| `admission_lead_events` | id, lead_id FK, actor_user_id, action, note, created_at |
| `admission_enrollment_handoffs` | id, application_id U, applicant_account_id FK, program_id FK, admission_term_id FK, batch_id FK nullable, applicant snapshot, status, provisioned_student_id FK nullable — durable bridge from a confirmed offer to Academic/SIS |
| `admission_fee_challans` (migration 0041, v2.9) | id, challan_no U (`PF-<cycle>-00001` processing, `AF-<cycle>-00001` admission), application_id FK, offer_id FK nullable, kind (`processing`,`admission`), amount, due_on, status (`unpaid`,`paid`,`void`), paid_on, paid_via (bank name or `counter`), payment_reference, recorded_by FK users — **stand-in** for Finance invoices (payer_type `applicant`) until Finance is signed off (docs/13 §7.0 AD4–AD5, AD11). `admission_cycles` adds `admission_fee` DECIMAL(14,2). |

## M07 Students (SIS)

**Students v3.2 (migration 0045, 2026-12-22 — rules docs/13 §8.0 ST1–ST18):** `students.application_id` is nullable and `admission_source` (`admissions`,`import`,`manual`) says where the record came from; CNIC / B-form is stored as `cnic_ciphertext` + keyed `cnic_hash` (U) + `cnic_masked`; `academic_standing` (`good`,`probation`,`dismissal_recommended`,`deans_list`) is separate from `status` (`active`,`on_leave`,`suspended`,`withdrawn`,`dismissed`,`graduated` — `probation` is no longer a status); `legacy_summary` JSON holds the semesters, CGPA and credits brought in by import. Migration 0046 adds `photo_file_id` → `files` (private disk, folder `student-photos`). New `student_terms` (student_id, term_id U-pair, semester_no, status `activated`/`frozen`/`withdrawn`/`completed`, activated_by, note) is the per-term activation that Registration checks; the current semester is the highest non-frozen `semester_no`. `academic_standing_history` gains `source` (`results`,`registrar`), `note`, `decided_by`. `student_status_requests` gains `term_id`, `review_note`; `student_program_transfers` gains `to_batch_id`, `review_note`; `disciplinary_cases` gains `opened_by`, `decided_by`, `decided_on`, `penalty_type` (`warning`,`fine`,`suspension`,`expulsion`), `fine_amount`, `suspension_until`, `fine_id` (→ Finance `fines`), `hold_id`; `id_cards` gains `issued_by`, `fine_id` (reissue fee); `clearance_requests` gains `completed_at`; clearance offices add `examinations`. Setting `academic.regulations` (module `academic`) holds probation, freeze, duration, credit-load, attendance and repeat rules shared by Students, Registration and Exams.

| Table | Key columns |
|---|---|
| `students` [v] | id, public_id, user_id FK U, registration_no U, roll_no, application_id FK, program_id FK, batch_id FK, batch_section_id FK, curriculum_id FK, admission_term_id FK, full_name, father_name, cnic (encrypted), dob, gender, nationality, domicile, blood_group, religion, phone, personal_email, address JSON, photo_file_id, status (`active`,`on_leave`,`probation`,`suspended`,`withdrawn`,`dismissed`,`graduated`), cgpa (cached), earned_credits (cached) |
| `guardians` / `student_guardians` | guardian contact identity; student relation, primary and emergency flags |
| `student_status_history` | student_id FK, from_status, to_status, reason, effective_on, approved_by |
| `student_holds` | student_id FK, hold_type, blocks JSON, reason, placed/released by and timestamps |
| `student_status_requests` | public_id, student_id FK, request_type, reason, status, approvals JSON, reviewer and version |
| `student_program_transfers` | public_id, student_id FK, from/to program, credits_transferred, reason, status, reviewer and version |
| `disciplinary_cases` | case_no U, student_id FK, incident, committee JSON, decision, penalty, status |
| `id_cards` | card_no U, student_id FK, issue/expiry dates, status |
| `clearance_requests` / `clearance_items` | student request and office-level clearance state for library, finance, hostel, department and transport |
| `guardians` | id, full_name, relation, cnic, phone, email, occupation, monthly_income, address |
| `student_guardians` | student_id FK, guardian_id FK, is_primary, is_emergency_contact |
| `student_education_records` | id, student_id FK, level, board_university, passing_year, obtained, total, percent |
| `student_documents` | id, student_id FK, document_type_id FK, file_id FK, status, verified_by |
| `student_status_history` | id, student_id FK, from_status, to_status, reason, effective_on, approved_by |
| `student_status_requests` [v] | id, student_id FK, request_type (`freeze_semester`,`withdraw`,`readmit`,`rusticate`), reason, status, approvals JSON |
| `student_program_transfers` [v] | id, student_id FK, from_program_id, to_program_id, credits_transferred, reason, status, reviewer, version |
| `student_holds` | id, student_id FK, hold_type (`FINANCE`,`ACADEMIC`,`LIBRARY`,`DISCIPLINE`,`DOCUMENTS`,`HOSTEL`), blocks JSON (`["registration","results","transcript"]`), reason, placed_by, placed_at, released_by, released_at |
| `academic_standing_history` | id, student_id FK, term_id FK, sgpa, cgpa, standing (`good`,`probation`,`dismissal_recommended`,`dismissed`,`deans_list`), source, note, decided_by |
| `disciplinary_cases` [v] | id, case_no U, student_id FK, incident_date, description, committee JSON, decision, penalty, status |
| `student_medical_records` | id, student_id FK, conditions (encrypted), allergies, emergency_notes |
| `id_cards` | id, student_id/employee_id, card_no U, issued_on, expires_on, status (`issued`,`lost`,`reissued`,`returned`) |
| `clearance_requests` / `clearance_items` | request: id, student_id, purpose (`graduation`,`withdrawal`), status; item: id, request_id, office (`library`,`finance`,`hostel`,`department`,`transport`), status, cleared_by, remarks |
| `letter_types` [v] | id, code U, name, body (text with `{{words}}`), fee_amount, statuses JSON (who may ask), hold_block null, clean_record, status (`active`,`inactive`) — migration 0061, docs/13 ST21 |
| `student_letters` [v] | id, public_id, letter_no U (`LTR-26-00001`), student_id FK, letter_type_id FK, purpose, addressed_to, status (`requested`,`issued`,`rejected`,`cancelled`), body (frozen at issue), verify_code CHAR(8), invoice_id FK null, created_by, decided_by, decided_at, note — ST22–ST25 |

## M08 Registration & Attendance

| Table | Key columns |
|---|---|
| `registration_windows` | id, term_id FK, window_type (`regular`,`add_drop`,`late`), opens_at, closes_at, applies_to JSON (programs/batches), status (`scheduled`,`open`,`closed`) |
| `student_enrollments` [v] | id, student_id FK, class_section_id FK, term_id FK, enrollment_type (`regular`,`repeat`,`improvement`,`audit`), status (`registered`,`dropped`,`withdrawn`,`completed`), registered_at — U(student, class_section) |
| `add_drop_requests` [v] | id, student_id FK, term_id FK, action (`add`,`drop`,`swap`,`withdraw` — v3.3), class_section_id, to_class_section_id, reason, advisor_status, status |
| `attendance_sessions` | id, class_section_id FK, session_date, start_time, end_time, room_id, topic, marked_by, status (`open`,`submitted`,`locked`) |
| `attendance_marks` | attendance_session_id FK, student_enrollment_id FK, status (`present`,`absent`,`late`,`leave`), remarks — PK(session, enrollment) |
| `attendance_leave_requests` | id, student_id, class_section_id, from_date, to_date, reason, file_id, status |

Registration windows and all M08 tables are created by migration 0027; student/course references bind to M07 SIS and Academic class sections. Enrollment capacity is maintained on `class_sections.enrolled_count` in the same transaction as registration and drops.

**Registration v3.3 (migration 0047, 2026-12-22, docs/13 §6.0 RG1–RG17).** `student_enrollments` gains `override_reason`, `override_by` (Registrar override of prerequisites / credit load, RG16), `provisional_prerequisite` (prerequisite still in progress, RG4), `status_changed_at`, `status_reason` (drop / withdraw trail), and `condoned_by`, `condoned_at`, `condone_note` (attendance condonation, RG14). `academic.regulations` gains `probationMaxCredits` 15, `minCreditsWarning` 12, `withdrawWeeks` 10, `lateRegistrationFee` 1000. The late fee is a Finance fine with `fine_type` `late_registration`.

**Exams v3.4 (migration 0048, 2026-12-22, docs/13 §9.0 EX1–EX15).** `student_course_results` gains `remark` (`SA` short attendance, `W` withdrawn) and `in_gpa` (0 for W and for attempts superseded by a better attempt of the same course, EX9). `section_results` gains `published_at` (grade-change window, EX12). `transcripts` gains `snapshot` JSON (what was issued, EX13). `academic.regulations` gains `minGraduationCgpa` 2.0, `gradeChangeDays` 30, `maxPapersPerDay` 2. Hold blocks gain `exams` (EX2); active Finance holds get it.

## M09 Examination & Results

| Table | Key columns |
|---|---|
| `assessment_schemes` [v] | id, class_section_id FK U, status (`draft`,`locked`), version; locked weights total 100 |
| `assessment_components` | id, scheme_id FK, name, component_type, total_marks, weight_percent, clo_id FK null, due_on, is_published |
| `assessment_marks` | component_id FK, student_enrollment_id FK, obtained_marks, is_absent, remarks — PK(component, enrollment) |
| `exam_sessions` | id, term_id FK, exam_type (`midterm`,`final`,`supplementary`), class_section_id FK, starts_at, duration_min, status (`scheduled`,`published`,`cancelled`) |
| `exam_room_allocations` | id, exam_session_id FK, room_id FK, room_booking_id FK, seats_allocated — U(session, room) |
| `exam_seats` | id, exam_room_allocation_id FK, student_enrollment_id FK, seat_no — U(allocation, enrollment), U(allocation, seat_no) |
| `invigilation_duties` | id, exam_room_allocation_id FK, user_id FK, role (`chief`,`invigilator`) — U(allocation,user) (uses member identity until HR employee mapping exists) |
| `section_results` [v] | id, class_section_id FK U, status (`draft`,`submitted`,`hod_approved`,`controller_approved`,`published`,`locked`), submitted_by, return_note, approvals JSON, version |
| `student_course_results` | id, student_enrollment_id FK U, total_percent, letter_grade, grade_point, quality_points, credit_hours, is_passed, result_status |
| `grade_change_requests` [v] | id, student_course_result_id FK, old_grade, new_grade, reason, requested_by, status, approvals JSON, version |
| `term_results` | id, student_id FK, term_id FK, attempted_credits, earned_credits, sgpa, cgpa — U(student, term) |
| `transcripts` | id, student_id FK, transcript_no U, transcript_type (`provisional`,`final`), file_id, issued_on, issued_by |
| `degree_audits` | id, student_id FK, curriculum_id FK, result JSON, eligible, run_at |
| `convocations` / `degree_conferrals` | convocation: id, title, held_on, venue_room_id; conferral: id, student_id U, convocation_id, degree_no U, conferred_on |

Migration 0028 creates M09. Result publication requires a locked assessment scheme and submitted section result; published course results update the SIS cumulative credits and CGPA. Exam-room reservations use the shared `room_bookings` table. Invigilators use user IDs until M11 HR provides employee-to-account linking.

## M10 Finance

| Table | Key columns |
|---|---|
| `fee_heads` | id, code U (`TUITION`,`ADMISSION`,`REGISTRATION`,`EXAM`,`LIBRARY`,`STUDENT_ACTIVITY`,`PROCESSING`,`SECURITY`,`HOSTEL`,`TRANSPORT`,`LATE_FEE`,`FINE`,`CONCESSION`,`TAX_236I`), name, revenue_account_id FK (income, or liability for `SECURITY`/`TAX_236I`, contra-income for `CONCESSION`), is_refundable |
| `fee_structures` [v] | id, program_id FK, batch_id FK null, term_number null, name, basis (`per_term`,`per_credit_hour`,`one_time`), status (`draft`,`approved`) |
| `fee_structure_lines` | id, fee_structure_id FK, fee_head_id FK, amount, per_credit_amount |
| `invoices` [v] | id, public_id, invoice_no U (`INV-YY-000001`), payer_type (`student`,`applicant`), payer_id, term_id FK null, source_type (`term_billing`,`admission_processing`,`admission_offer`,`fine`,`adhoc`), fee_structure_id FK null, issue_date, due_date, total, paid, balance, status (`issued`,`partially_paid`,`paid`,`cancelled`; overdue is derived from due_date), notes, cancel_reason, created_by |
| `invoice_lines` | id, invoice_id FK, fee_head_id FK, description, amount (negative for concession) , source_type, source_id |
| `challans` (fee vouchers) | id, invoice_id FK, challan_no U = **consumer number** (biller prefix + YY + 6-digit sequence, 12 digits, used by banks/1Bill/Kuickpay), sequence, installments, amount, paid, issue_date, due_date, valid_until, bank_account_id FK null, replaced_by_id FK null (reissue), status (`unpaid`,`partially_paid`,`paid`,`void`) |
| `payments` [v] | id, receipt_no U (`RCP-YY-000001`), payer_type, payer_id, amount (incl. late_fee), late_fee, method (`bank_challan`,`online_gateway`,`cash`,`cheque`,`bank_transfer`), bank_reference, bank_account_id FK, paid_on, status (`pending_verification`,`verified`,`rejected`,`reversed`), idempotency_key U, created_by, verified_by/at, reversed_by/at, reversal_reason |
| `payment_allocations` | payment_id FK, invoice_id FK, challan_id FK, amount |
| `scholarship_schemes` [v] | id, code U, name, scheme_type (`merit`,`need_based`,`sports`,`employee_ward`,`hafiz`,`external`), funding_source, value_type (`percent`,`fixed`), value, applies_to_fee_heads JSON, renewal_criteria JSON (min CGPA), is_public, status |
| `scholarship_applications` / `scholarship_awards` | application: id, scheme_id, student_id/application_id, documents, status; award: id, scheme_id, student_id, term_from, term_to, value, status (`active`,`suspended`,`ended`), approved_by |
| `fines` | id, student_id FK, fine_type (`late_fee`,`library`,`discipline`,`hostel`), amount, reason, source_type, source_id, invoice_line_id FK, status (`pending`,`invoiced`,`waived`) |
| `refunds` [v] | id, refund_no U, payer_type, payer_id, invoice_id FK, amount, refund_percent, schedule_note (HEC schedule step applied), reason, status (`requested`,`approved`,`paid`,`rejected`), requested_by, approved_by, paid_by, paid_on, payment_reference — three different people |
| `bank_accounts` | id, bank_name, account_title, account_no, iban, gl_account_id FK, is_collection |
| `bank_statement_imports` / `bank_statement_lines` | statement lines matched to payments for reconciliation |
| `chart_of_accounts` | id, code U (`1101`), name, account_type (`asset`,`liability`,`equity`,`revenue`,`expense`), parent_id, is_postable |
| `fiscal_years` / `fiscal_periods` | id, code, starts_on, ends_on, status (`open`,`closed`) |
| `journal_entries` [v] | id, entry_no U, entry_date, fiscal_period_id FK, source_type, source_id, narration, status (`draft`,`posted`,`reversed`), posted_by |
| `journal_lines` | id, journal_entry_id FK, account_id FK, debit, credit, cost_center_id FK (department), memo — Σdebit = Σcredit enforced in service |
| `cost_centers` | id, code U, name, department_id FK null, status (F28) |
| `budgets` [v] | id, fiscal_year_id FK, expense_account_id FK (one budget per account and year), name, amount, status (`draft`,`approved`), created_by. Spent is never stored: it is read from posted journals (F26) |
| `vendors` [v] | id, code U, name, ntn, strn, contact, bank details, status |
| `bills` / `bill_lines` | bill: id, vendor_id FK, bill_no (U per vendor), bill_date, due_date, subtotal, tax, total, paid, status (`draft`,`approved`,`partially_paid`,`paid`,`cancelled`), created_by, approved_by; line: description, amount, expense_account_id FK |
| `bill_payments` | id, bill_id FK, bank_account_id FK, amount, paid_on, method (`bank_transfer`,`cheque`,`cash`), reference, paid_by FK (F25) |
| `purchase_orders` [v] / `purchase_order_lines` (migration 0064) | order: order_no U, vendor_id, cost_center_id null, order_date, needed_by, description, subtotal, tax, total, status (`draft`,`approved`,`partly_received`,`received`,`cancelled`), created_by, approved_by, approved_at; line: description, quantity, unit_price, amount, expense_account_id null, received_qty. `bills` has purchase_order_id and cost_center_id (F27, F28) |

| `student_finance_profiles` | id, student_id FK U, guardian_atl (on FBR Active Taxpayers List — decides 236I), guardian_ntn, notes, updated_by |
| `finance_sequences` | name PK (`invoice-YY`, `receipt-YY`, `consumer-YY`, …), next_value — gap-free numbering under row lock |

**Finance v3 (migration 0044, 2026-12-22)** replaces the starter chart with the standard university chart (1110 cash in hand, 1120 bank — fee collection, 1130 student receivables (applicants too), 1140 staff loans and advances, 2110 salaries payable, 2120 security deposits, 2130 236I advance tax payable, 2140 final settlements payable, 2150 accounts payable — vendors, 2160 refunds payable, 2170 payroll deductions payable, 3100 general fund, 4110 tuition, 4120 admission fee, 4130 registration and examination fees, 4140 library, activity and other fees, 4150 late fee and fines, 4160 admission processing fee, 5110 salaries, 5120 scholarships and concessions, 5130 refunds and adjustments, 5140 operating expenses), maps every fee head to it, adds the voucher/instalment/reissue columns above, `student_finance_profiles`, `finance_sequences` and the `finance.policies` setting (voucher template and notes, biller prefix, validity days, late fee grace/per-day/cap, HEC refund schedule, 236I threshold and rate). Admissions challans (`admission_fee_challans.invoice_id`) are mirrored as applicant invoices; HR payroll and separations post journals; employee-ward awards end with the employee. Rules F1–F24 are in frontend doc 13 §10.0; test `tests/finance-rules.test.js`.

Migration 0035 adds invoice, challan, payment-allocation, chart-of-accounts, fiscal-period, cost-center and journal tables. Migration 0036 materializes the documented scholarship application/award, fine, refund, bank account and statement reconciliation tables. Fee setup, invoice issue, payment verification and the student account read view are connected; Finance posting and other finance workflows remain in progress.

## M11 HR

| Table | Key columns |
|---|---|
| `designations` | id, code U, title, category (`teaching`,`non_teaching`), bps_grade, min_qualification |
| `employees` [v] | id, public_id, employee_no U, user_id FK U null, full_name, father_name, cnic (encrypted), dob, gender, phone, personal_email, address JSON, photo_file_id, department_id FK, designation_id FK, employment_type (`permanent`,`contract`,`visiting`,`tenure_track`,`daily_wage`), is_faculty, joining_date, reporting_to_employee_id, office_room_id FK, status (`onboarding`,`active`,`on_leave`,`suspended`,`resigned`,`terminated`,`retired`). Migration 0029 adds employee identity, qualifications/experience, leave balances/requests, staff attendance and thesis supervision; class instructor and batch advisor IDs now reference employees. Activating a faculty employee creates a linked member account with a one-time initial password and first-login password change. |
| `employee_qualifications` / `employee_experiences` / `employee_publications` / `employee_dependants` / `employee_documents` | profile sub-records |
| `job_requisitions` [v] | id, department_id, designation_id, positions, justification, status (approval chain) |
| `vacancies` [v] | id, requisition_id, title, description, requirements, closes_on, is_public, status (`draft`,`published`,`closed`) |
| `candidates` / `candidate_applications` | candidate: id, name, email, cnic, cv_file_id; application: vacancy_id, candidate_id, stage (`applied`,`shortlisted`,`interview`,`selected`,`offered`,`hired`,`rejected`) |
| `recruitment_interviews` / `interview_scores` | scheduled_at, room_id, panel employee ids, scores per criterion |
| `job_offers` (migration 0062) | id, candidate_application_id FK, token_hash CHAR(64) U (the token itself is never stored), salary, joining_date, reply_by, status (`open`,`accepted`,`declined`,`withdrawn`), decline_reason, decided_at, created_by. Rule HR22 |
| `onboarding_checklists` / `onboarding_tasks` | per new employee. Migration 0030 seeds the IT account, staff ID, office, documents and orientation tasks when HR creates an employee; activation marks the IT account task complete. |
| `contracts` [v] | id, employee_id, contract_type, starts_on, ends_on, salary_package_id, file_id, status (`draft`,`active`,`expired`,`terminated`). Migration 0031 creates the employee contract register and expiry index. |
| `leave_types` / `leave_policies` / `leave_balances` / `leave_requests` [v] | type: code (`CASUAL`,`SICK`,`EARNED`,`MATERNITY`,`STUDY`); request: employee_id, leave_type_id, from, to, days, reason, status, approver chain |
| `staff_attendance` | employee_id, date, check_in, check_out, source (`biometric`,`manual`), status |
| `pay_scales` / `salary_components` / `employee_salary_structures` | BPS/pay scale, allowances & deductions, per-employee assignment |
| `tax_slabs` | fiscal_year, min, max, fixed, rate |
| `employee_loans` / `loan_installments` | advances and recovery |
| `payroll_runs` [v] / `payslips` / `payslip_lines` | run: month, status (`draft`,`calculated`,`approved`,`posted`); payslip per employee. Migration 0032 adds pay scales, salary components/assignments, tax slabs, employee loans and monthly payroll calculation snapshots. |
| `appraisal_cycles` / `appraisals` | yearly performance evaluation; scores use a documented 1–5 rating per criterion. Migration 0033 creates the cycle/review workflow. |
| `appraisal_self_assessments` | id, cycle_id FK, employee_id FK (one for each cycle and employee), achievements, plans, support_needed, submitted_at (HR18) |
| `training_programs` / `training_nominations` | staff development programmes, capacity and employee nomination workflow; migration 0033 creates these tables. |
| `teaching_load_rules` | designation_id, max_credit_hours |
| `thesis_supervisions` | id, student_id FK, supervisor_employee_id FK, co_supervisor_employee_id FK null, title, status (`proposed`,`active`,`completed`,`cancelled`); managed by Students (ST19) |
| **HR v3 additions (migration 0042, 2026-12-21; docs/13 §11.0)** | `employees`: `cnic_ciphertext` (AES-256-GCM, key `DATA_ENCRYPTION_KEY`), `cnic_hash` U (HMAC, duplicate check HR2), `cnic_masked` (`35202-*******-1`, the only form ever returned), `marital_status`, `bank_name`, `bank_iban`, `pay_scale_id` FK, `pay_stage`. `pay_scales.annual_increment`. `departments.hod_employee_id` FK and `faculties.dean_employee_id` FK (HR15; `hod_name`/dean text kept in step for the public site). `candidate_applications`: `interview_at`, `panel_score`, `panel_remarks`, `offered_salary`, `offered_joining_date`, `rejection_reason`, `employee_id` FK (set by Hire), `version`. `payroll_runs`: `calculated_by` FK users (HR12) and UNIQUE(`month`). `payslips`: `paid_days`, `absent_days`, `previous_net` (variance check HR13). Holidays are read from Academic `calendar_events` (category `holiday`); no HR holiday table. Separation clearances add the `LIBRARY` office. |
| `separations` [v] / `separation_clearances` / `final_settlements` | Migration 0034 creates requests and office clearances; finalization blocks while current academic sections or employee loans remain unresolved. |

Current M11 implementation: employee records and linked faculty accounts, vacancy publishing and application stages, onboarding checklists, contracts, leave request/approval, attendance capture, payroll setup, payslip calculation/review/approval, appraisal cycles, training programmes, separation clearances, designation/leave-type setup, teacher academic access, and Finance draft journal creation/posting for approved payroll runs.

## M12 Library

| Table | Key columns |
|---|---|
| `library_items` [v] | id, item_type (`book`,`journal`,`thesis`,`ebook`,`dvd`), isbn, title, authors, publisher, edition, year, subjects, call_number, language, cover_file_id, is_public |
| `library_copies` | id, item_id FK, accession_no U, barcode U, location_room_id FK, shelf, status (`available`,`on_loan`,`reserved`,`lost`,`damaged`,`withdrawn`) |
| `library_members` | id, member_type (`student`,`employee`), member_id, max_loans, status |
| `library_loans` | id, copy_id FK, member_id FK, issued_on, due_on, returned_on, renew_count, issued_by |
| `library_reservations` | id, item_id FK, member_id FK, status, expires_at |
| `library_fines` | id, loan_id FK, amount, status → creates `fines` row via event |

## M13 Hostel

| Table | Key columns |
|---|---|
| (hostels are `buildings` with `building_type='hostel'`; rooms are `rooms` with `room_type='hostel_room'`) | Migration 0054; rules frontend docs/13 §12.2 |
| `hostel_beds` | id, room_id FK, bed_no, status (`available`,`out_of_service`); U(room_id, bed_no). Taken = has an open allocation |
| `hostel_charges` | building_id FK, sharing (beds in the room), amount for one term |
| `hostel_applications` | id, student_id FK, term_id FK, building_id null, sharing null, note, status (`submitted`,`accepted`,`refused`,`withdrawn`), decision_note |
| `hostel_allocations` | id, student_id FK, bed_id FK, from_date, to_date null; generated `open_student_id` / open bed key U (HS2) |
| `hostel_incidents` | id, building_id FK, student_id null, category, happened_at, description, action_taken, status |
| `service_bills` | service (`hostel`,`transport`), term_id, student_id, invoice_id FK; one for each service, term and student (HS6, TP6) |

## M14 Transport

| Table | Key columns |
|---|---|
| `transport_routes` [v] | id, code U, name, fare (a term), status (`active`,`stopped`) |
| `transport_stops` | id, route_id FK, name, sequence, pickup_time, latitude, longitude (both or none) |
| `vehicles` | id, registration_no U, vehicle_type (`bus`,`coaster`,`van`), seats, driver_name, driver_phone, fitness_until, status (`active`,`in_repair`,`retired`) |
| `route_vehicles` | route_id, vehicle_id U (TP2) |
| `transport_subscriptions` | id, student_id FK, term_id FK, route_id FK, stop_id FK, status (`requested`,`active`,`refused`,`ended`,`cancelled`), change_count, decision_note |

## M15 Content (CMS)

| Table | Key columns |
|---|---|
| `cms_pages` [v] | id, slug U, title, subtitle, hero_image_url, sections JSON (block list: text, feature, cards, gallery, list, table, stats, timeline — frontend doc 12), seo_title, seo_description, status (`draft`,`published`), published_at |
| `cms_page_versions` | id, page_id FK, content JSON, published_by, published_at (migration 0051; `cms_pages` also has `draft`, `draft_at`, `draft_by`; `posts.body_source`; `contact_messages.note/handled_by/handled_at`) |
| `media_files` | id, url U, title, credit, size_bytes, sha256 U, uploaded_by, created_at |
| `site_content_log` | item_key PK (`banner:…`, `post:…`, `faq:…`, `leader:…`, `testimonial:…`, `page:…`, `image:<table>:<key>`), applied_at — migration 0043; one row per website-content item placed by `npm run migrate` (doc 04 rule 9a), so deleted or edited items are not restored |
| `posts` [v] | id, slug U, post_type (`news`,`event`,`notice`,`tender`), title, excerpt, body_html, cover_file_id, event_starts_at, event_ends_at, venue_room_id, audience (`public`,`students`,`staff`), status, published_at |
| `banners` | id, placement (`home_hero`,`admissions`), title, subtitle, cta_label, cta_url, image_file_id, starts_at, ends_at, sort_order |
| `faqs` | id, category, question, answer, sort_order, is_public |
| `leadership_profiles` | id, employee_id null, name, title, message, photo_file_id, sort_order |
| `contact_messages` | id, name, email, phone, subject, message, status, handled_by |

## M16 Communications

| Table | Key columns |
|---|---|
| `notifications` | id, user_id FK, portal (`admin`,`student`,`teacher`), category, title, body, link, read_at, created_at — migration 0061, docs/13 §13.3 |
| `announcements` [v] | id, title, body (plain text), important, audience (`everyone`,`students`,`teachers`,`employees`), department_id / program_id / batch_id null, status (`draft`,`published`,`withdrawn`), publish_at, expires_at, corrected_at, withdrawn_reason, created_by, published_by — migration 0055, docs/13 §13.1 |
| `announcement_reads` | announcement_id, user_id PK, read_at |
| `email_outbox` (not built: no mail service) | id, to_email, template_code, variables JSON, status, attempts, sent_at, last_error |
| `support_tickets` [v] | id, public_id, ticket_no U (`TKT-26-00001`), requester_id FK users, category (`fees`,`records`,`exams`,`library`,`hostel`,`transport`,`it`), subject, status (`open`,`answered`,`closed`), assigned_to, last_message_at, closed_by, closed_at — docs/13 §13.2 |
| `support_ticket_messages` | id, ticket_id FK, author_id, kind (`question`,`answer`,`note`), body, file_id FK null (private file) |

## M17 Reports

| Table | Key columns |
|---|---|
| `report_definitions` | id, code U, module, name, required_permission, parameters JSON |
| `report_exports` | id, report_code, requested_by, params JSON, file_id, status, created_at |

---

## Key relationships (summary ERD)

```
users 1─0..1 students        users 1─0..1 employees        users N─N roles (user_roles, scoped)
faculties 1─N departments 1─N programs 1─N curricula 1─N curriculum_courses N─1 courses
programs 1─N batches 1─N batch_sections
terms 1─N course_offerings 1─N class_sections 1─N timetable_slots N─1 rooms N─1 floors N─1 buildings
class_sections 1─N student_enrollments N─1 students
student_enrollments 1─N attendance_marks / assessment_marks, 1─1 student_course_results
applicant_accounts 1─N admission_applications 1─N preferences / offers ─► students (application_id)
students 1─N invoices 1─N invoice_lines ; payments N─N invoices (payment_allocations)
employees 1─N class_sections (instructor) ; employees 1─N payslips ─► journal_entries
rooms 1─N room_bookings ◄─ timetable_slots / exam_room_allocations / admission_test_sessions / posts(events)
```
