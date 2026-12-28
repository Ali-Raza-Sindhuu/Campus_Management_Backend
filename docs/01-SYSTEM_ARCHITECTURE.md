# 01 — System Architecture (Single Source of Truth)

> Status: **FINAL v1.0** — 2026-12-13. Every agent and developer builds against this document.
> If code disagrees with this document, the code is wrong (or this document must be changed first through a reviewed edit — never silently).

Related documents (read in order):

| # | Document | Repo | Owns |
|---|---|---|---|
| 01 | `docs/01-SYSTEM_ARCHITECTURE.md` (this) | Backend | Portals, identity, modules, campus model, end-to-end flows |
| 02 | `docs/02-DATA_MODEL.md` | Backend | Every table, column conventions, relations |
| 03 | `docs/03-API_AND_ACCESS_CONTROL.md` | Backend | URL map, envelope, errors, RBAC, permission catalog |
| 04 | `docs/04-BACKEND_STRUCTURE_AND_CLEANUP.md` | Backend | Folder layout, coding rules, backend cleanup plan |
| 10 | `docs/10-DESIGN_SYSTEM.md` | Frontend | Tokens, typography, every UI component incl. buttons |
| 11 | `docs/11-FRONTEND_STRUCTURE_AND_CLEANUP.md` | Frontend | Folder layout, routing, state, frontend cleanup plan |
| 12 | `docs/12-PAGES_PUBLIC_AND_APPLICANT.md` | Frontend | Public website + applicant portal, page by page |
| 13 | `docs/13-PAGES_ADMIN.md` | Frontend | Admin portal, page by page (tables, forms, actions) |
| 14 | `docs/14-PAGES_STUDENT_AND_TEACHER.md` | Frontend | Student portal + teacher portal, page by page |

---

## 1. What we are building

A **single-campus university ERP** (Pakistan / HEC context, currency **PKR**, working name *Northbridge University*) delivered as **one backend (modular monolith)** and **one frontend app** that exposes **four panels**:

| Panel | Base URL (frontend) | Users | Purpose |
|---|---|---|---|
| **Public Website** (+ Applicant Portal) | `/` and `/apply/*` | Anyone; applicants after sign-up | Marketing, programmes, admissions, news, careers, library OPAC; applicants apply and track |
| **Admin Portal** | `/admin/*` | Staff with roles (registrar, finance, HR, IT…) | Run the university: all modules, gated by role-based access control |
| **Student Portal** | `/student/*` | Enrolled students | Self-service: registration, timetable, attendance, results, fees, requests |
| **Teacher Portal** | `/teacher/*` | Faculty (HR employees flagged `is_faculty`) | Teaching: sections, attendance, gradebook, advisees + HR self-service |

> Guardians (parents) get read-only access later through a **Guardian view inside the Student Portal domain** (phase 3). It is not a fifth panel.

### 1.1 Reference model (how real campus systems work)

The design follows the common shape of established systems (Ellucian Banner, Oracle PeopleSoft Campus Solutions, Workday Student, OpenEduCat/Odoo, and Pakistani HEC-compliant university ERPs):

1. **One person, one identity.** A human has one `users` row; roles decide what they can do. A faculty member who is also a PhD student has one account with two portal entitlements.
2. **Records are owned by exactly one module** (Admissions owns applications, SIS owns students, HR owns employees, Finance owns money). Other modules *reference* them; they never copy them.
3. **Student lifecycle is a pipeline:** Lead → Applicant → Admitted → Enrolled → Registered (per term) → Graduated → Alumni.
4. **Academic catalogue vs. academic operations are separate:** the *catalogue* (programmes, courses, curricula) changes rarely and is versioned; *operations* (terms, offerings, sections, timetables) happen every term.
5. **Money is a ledger.** Every fee, scholarship, fine, refund and payroll run posts balanced journal lines. Balances are computed, never typed in.
6. **Physical space is one registry.** Every bookable or occupiable space (classroom, lab, exam hall, office, hostel room) is a `rooms` row inside a `building`. Timetable, exams, hostel and events all book the same rooms.
7. **Maker–checker** for anything financial or grade-changing; **audit log** for every write.

---

## 2. High-level architecture

```
                ┌──────────────────────────── Frontend (one React app, Vite) ───────────────────────────┐
                │  /            /apply/*          /admin/*             /student/*        /teacher/*      │
                │  Public       Applicant         Admin Portal         Student Portal    Teacher Portal  │
                └──────┬──────────────┬──────────────────┬───────────────────┬─────────────────┬─────────┘
                       │ HTTPS + JSON, httpOnly cookie sessions, CSRF origin check                 │
                ┌──────▼──────────────▼──────────────────▼───────────────────▼─────────────────▼─────────┐
                │                    Backend API  (Express 5 + TypeScript, /api/v1)                       │
                │  /public   /applicant   /admin   /student   /teacher   /auth                            │
                │ ┌──────────────────────── Modules (modular monolith) ──────────────────────────────┐   │
                │ │ identity · campus · academic · admissions · students(SIS) · registration ·      │   │
                │ │ examination · finance · hr · library · hostel · transport · content · comms ·   │   │
                │ │ reports · settings                                                              │   │
                │ └──────────────────────────────────────────────────────────────────────────────────┘   │
                │  shared: auth, rbac, audit, sequences, files, outbox/events, mail, pdf, errors         │
                └──────┬────────────────────────────┬────────────────────────────┬──────────────────────┘
                       │                            │                            │
                  MySQL 8.4 (one schema)     Private file storage        SMTP / bank / payment gateway
                                              (storage/private)
```

**Rules**

- One database schema, one Sequelize connection (`src/db/connection.ts`). No second connection objects.
- Modules talk to each other **only** through (a) the other module's exported service functions (`modules/<x>/index.ts`) or (b) domain events written to the `outbox_events` table. Never import another module's models directly.
- The frontend never calls a URL outside its portal namespace (e.g. the student portal never calls `/admin/*`).

---

## 3. Identity, sessions and portal entitlement

### 3.1 Realms

| Realm | Table | Cookie | Who | Notes |
|---|---|---|---|---|
| **member** | `users` | `cms_session` | Staff, faculty, students | One login table for all university members |
| **applicant** | `applicant_accounts` | `cms_applicant_session` | People applying | Not yet members; becomes `users` row at enrollment |

All sessions are stored in **one** table `auth_sessions` with a `realm` column (`member` | `applicant`). Token is random 32 bytes, stored as SHA-256 hash, cookie is `httpOnly; Secure; SameSite=Lax`, idle timeout 30 min (admin) / 2 h (student, teacher, applicant), absolute 8 h.

> Replaces today's `auth_sessions`, `admission_auth_sessions`, `applicant_auth_sessions`, `sis_guardian_portal_sessions` (4 systems → 1).

### 3.2 Portal entitlement

A member's `users.portal_access` is derived, not typed:

| Portal | Granted when |
|---|---|
| Admin | User has ≥1 active role with any `admin.*` permission |
| Teacher | User is linked to `hr_employees` with `is_faculty = true` and employment status `active` |
| Student | User is linked to `students` with status in (`active`, `on_leave`, `graduated` → read-only). Academic standing (`good`, `probation`, `dismissal_recommended`, `deans_list`) is kept apart from status (docs/13 ST4, ST5) |

Login pages per portal (`/admin/login`, `/teacher/login`, `/student/login`) all call `POST /api/v1/auth/login` with `{ identifier, password, portal }`. The backend rejects with `403 PORTAL_NOT_ALLOWED` if the user lacks that entitlement. A user with several entitlements sees a **portal switcher** in the top bar.

Identifiers: staff log in with **username or official email**; students with **registration number or university email**; teachers with **employee number or official email**.

### 3.3 Accounts are created by workflows, never by hand (except staff/admin)

| Account | Created by | Trigger |
|---|---|---|
| Applicant account | Self sign-up on public site (email + OTP) | `/apply/register` |
| Student user | **Enrollment workflow** (Admissions → SIS) | Offer accepted + admission fee paid + documents verified |
| Faculty / staff user | **HR onboarding** | Employee record activated |
| Admin-only users (IT, auditors) | Access Control → Users | Super Admin creates |

First login forces password change (`users.must_change_password`).

**The first Super Admin is created by `npm run migrate`.** After the migrations run, the identity bootstrap (`modules/identity/bootstrap.js`) syncs the permission catalogue and the 22 system roles (§6.2 of doc 03) into the DB, then — only if no active Super Admin exists — creates one from `.env` `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`. Without `ADMIN_PASSWORD`, development generates a random one and prints it once (and forces a change); production refuses to start the bootstrap. In production the seeded admin must change the password at first sign-in. Sign-in: `/admin/login`.

**`npm run migrate` also loads the website content.** After the bootstrap it applies the content pack (doc 04 rule 9a): banners, news, events, FAQs, leadership, testimonials, CMS pages and their photos, copied to `PUBLIC_STORAGE_DIR`. Deploying to cPanel therefore needs only `npm install`, `npm run migrate` and the app start; demo academics, admissions and HR data come only from `npm run seed` in development. Each content item is placed once, so later admin edits and deletions survive redeploys.

---

## 4. Module map and ownership

Each module **owns** its tables (see doc 02). "Uses" means read through the owner's service.

| # | Module | Owns | Uses | Admin nav group |
|---|---|---|---|---|
| M01 | **Identity & Access** | users, roles, permissions, user_roles, auth_sessions, audit_logs | — | Access Control |
| M02 | **Settings** | institution_profile, settings, number_sequences, email_templates, document_templates | — | Settings |
| M03 | **Campus & Facilities** | buildings, floors, rooms, room_features, room_bookings, maintenance_requests, assets | academic (departments) | Campus |
| M04 | **Academic Catalogue** | faculties, departments, degree_levels, programs, courses, curricula, PLO/CLO | campus | Academics |
| M05 | **Academic Operations** | academic_years, terms, calendar_events, batches, sections, course_offerings, class_sections, timetable_slots | catalogue, campus, hr | Academics |
| M06 | **Admissions** | admission_cycles, seats, applications, tests, interviews, merit, offers, grievances and applicant leads | academic catalogue/terms/batches, finance fee status, campus room bookings | Admissions |
| M07 | **Students (SIS)** | students, guardians, documents, status history, holds, transfers, standing, clearance, ID cards, discipline | admissions, catalogue | Students |
| M08 | **Registration & Attendance** | registration_windows, enrollments (student↔class section), add_drop_requests, attendance_sessions, attendance_marks | ops, SIS, finance holds | Academics → Registration |
| M09 | **Examination & Results** | exam_schedules, exam_seating, assessment_schemes, marks, results, grade_changes, transcripts, degrees, convocation | registration, campus | Examinations |
| M10 | **Finance** | fee_structures, invoices, payments, scholarships, fines, refunds, chart_of_accounts, journals, budgets, vendors, payables | SIS, admissions, hr | Finance |
| M11 | **HR** | employees, designations, recruitment, contracts, leave, staff attendance, payroll, appraisal, training, separation | catalogue, finance | Human Resources |
| M12 | **Library** | library_items, copies, loans, reservations, library_fines | SIS, hr, finance | Library |
| M13 | **Hostel** | hostel_blocks (view of buildings), beds, allocations, hostel_fees, incidents | campus, SIS, finance | Hostel |
| M14 | **Transport** | routes, stops, vehicles, subscriptions | SIS, hr, finance | Transport |
| M15 | **Content (CMS)** | pages, posts (news/events/notices), media, banners, faqs | all (read) | Website |
| M16 | **Communications** | notifications, outbox_emails, announcements, support tickets | all | Communications |
| M17 | **Reports & Analytics** | report_definitions, saved exports (read-only queries over all modules) | all | Reports |
| M18 | **User Manual** | no tables: written content in `src/modules/manual/content/` (one file per admin module), pictures of the screens in `screens/` | — | User manual |

Cross-module integration happens through these **domain events** (table `outbox_events`, processed by an in-process worker, idempotent consumers):

| Event | Producer | Consumers → effect |
|---|---|---|
| `admission.offer_accepted` | Admissions | Finance → raise admission invoice |
| `finance.admission_fee_paid` | Finance | Admissions → mark offer `fee_paid` |
| `admission.enrollment_confirmed` | Admissions | SIS provisions the student and member identity from the durable handoff, linked to Academic programme, intake term and matching batch; future Ops work can assign a section |
| `sis.student_status_changed` | SIS | Registration → block/unblock; Library, Hostel, Transport → suspend services |
| `finance.invoice_overdue` | Finance | SIS → place `FINANCE` hold (blocks registration & result view) |
| `finance.invoice_cleared` | Finance | SIS → release `FINANCE` hold |
| `registration.enrolled` | Registration | Finance → term tuition invoice line (credit-hour based programs) |
| `exam.results_published` | Examination | SIS → recompute standing; Comms → notify students |
| `hr.employee_activated` | HR | Identity → create user; Teacher portal entitlement if faculty |
| `hr.employee_separated` | HR | Identity → deactivate; Ops → flag sections needing reassignment |
| `hr.payroll_approved` | HR | Finance → post payroll journal |
| `campus.room_status_changed` | Campus | Ops/Exams/Hostel → flag future bookings in a now-unavailable room |
| `library.fine_created` | Library | Finance → student ledger charge |

---

## 5. Campus model: one campus → buildings → floors → rooms

There is exactly **one campus** (row in `institution_profile`). Expansion happens by **adding buildings**.

```
institution_profile (1)
 └── buildings (N)            e.g. "Engineering Block" (ENG), "Admin Block" (ADM), "Girls Hostel A" (GHA)
      └── floors (N)          Ground, 1st, 2nd … (level: -1, 0, 1, 2 …)
           └── rooms (N)      ENG-1-104 "Computer Lab 3"
                ├── room_features (projector, AC, smart board, lab PCs …)
                ├── room_bookings (timetable / exam / event / maintenance / admission test)
                ├── hostel_beds (only when room_type = hostel_room)
                └── assets (furniture, PCs, equipment located here)
```

### 5.1 Building

| Field | Type | Rules |
|---|---|---|
| code | `VARCHAR(10)` | Unique, uppercase, e.g. `ENG` — used in room codes |
| name | `VARCHAR(150)` | "Engineering Block" |
| building_type | enum | `academic`, `administrative`, `library`, `hostel`, `sports`, `medical`, `cafeteria`, `mosque`, `auditorium`, `mixed`, `utility` |
| status | enum | `planned` → `under_construction` → `active` → `under_renovation` ↔ `active` → `closed` |
| total_floors / basement_floors | int | Floors are auto-created on save, editable later |
| gender_restriction | enum | `none`, `male`, `female` (hostels) |
| managed_by_department_id | FK departments | Nullable |
| year_built, covered_area_sqft, latitude, longitude, photo_file_id, description | — | Public site "Campus Facilities" uses these |
| is_public | bool | Shown on the public website |

### 5.2 Room

| Field | Type | Rules |
|---|---|---|
| code | `VARCHAR(20)` | Auto: `{building.code}-{floor.level}-{number}` e.g. `ENG-1-104`; unique |
| name | `VARCHAR(120)` | "Computer Lab 3" |
| room_type | enum | `classroom`, `lecture_hall`, `lab`, `computer_lab`, `seminar_room`, `exam_hall`, `auditorium`, `faculty_office`, `admin_office`, `meeting_room`, `library_space`, `hostel_room`, `store`, `washroom`, `prayer_room`, `cafeteria`, `sports`, `server_room`, `other` |
| capacity | int | Seated teaching capacity |
| exam_capacity | int | Seats with exam spacing (≤ capacity) |
| area_sqft | decimal | Optional |
| owner_department_id | FK | Labs/offices belonging to a department |
| is_bookable | bool | false for washrooms, stores |
| is_accessible | bool | Wheelchair access |
| status | enum | `active`, `under_maintenance`, `closed` |

### 5.3 Booking engine (shared by everyone)

`room_bookings(room_id, starts_at, ends_at, booking_type, source_type, source_id, status)` where `booking_type ∈ {class, exam, admission_test, event, meeting, maintenance}`.

- **Recurring class slots** are stored as `timetable_slots` (day + period) and expanded into bookings per term for conflict checking.
- A DB-level check prevents overlapping `confirmed` bookings on the same room (enforced in the service with `SELECT … FOR UPDATE`, plus a nightly integrity report).
- Capacity check: class section `max_seats` ≤ `rooms.capacity`; exam seating ≤ `rooms.exam_capacity`.
- Setting a room to `under_maintenance`/`closed` emits `campus.room_status_changed`; affected future bookings appear in a **Conflicts** inbox in Admin → Campus.

### 5.4 Expansion workflow

1. Admin → Campus → Buildings → **Add building** (status `planned`) with floors.
2. Add rooms per floor (single form or **bulk add**: "Floor 1, rooms 101–120, type classroom, capacity 40").
3. Upload photos / features; mark `is_public` to show on the website.
4. Change status to `active` → rooms become selectable in Timetable, Exams, Hostel, Events.
5. Closing a building requires zero future bookings (or the conflicts are resolved first).

---

## 6. End-to-end flows

### 6.1 Admission → Student (the main pipeline)

```
[Public site]                [Applicant portal]                       [Admin: Admissions]                           [Finance]       [SIS/Identity]
Programme page ──► Register (email+OTP) ──► Application wizard ──► Submitted ──► Document scrutiny ──► Eligible
   (lead form ─► admission_leads)          (personal, academics,                       │                       │
                                           programme preferences,                      ▼                       ▼
                                           documents, fee challan)               Entry test (roll slip,   Interview (if
                                                                                  room booking, marks)    programme requires)
                                                                                         │
                                                                                         ▼
                                                                         Merit run (formula) ─► Merit list published
                                                                                         │
                                                                                         ▼
                                                     Offer letter in applicant portal ◄─ Offer issued (seat locked)
                                                                │
                                         Accept offer ──────────┴──► Admission invoice/challan ──► Paid & reconciled
                                                                                                          │
                                                                              Enrollment confirmed ◄──────┘
                                                                                     │
                                                    students row + reg. no. ◄────────┤
                                                    users row + university email ◄───┤
                                                    batch & section allocation ◄─────┘
                                                    Welcome email with Student Portal login
```

Application statuses (single enum, used everywhere): `draft → submitted → under_scrutiny → (correction_requested ↔ submitted) → eligible | ineligible → test_scheduled → test_taken → interview_scheduled → interviewed → in_merit → offered → offer_accepted | offer_declined | offer_expired → fee_paid → enrolled | withdrawn | rejected`.

Unfilled seats: waitlist auto-promotes on `offer_declined`/`offer_expired` (seat ledger in `admission_seat_ledger`).

### 6.2 Term cycle (every semester)

```
Academic year ─► Term created (dates, registration window, add/drop window, exam weeks)
   ─► Course offerings generated from curricula (program × batch × semester-number)
   ─► Class sections created (capacity, instructor from HR, room + timetable slots from Campus)
   ─► Fee invoices generated per student (fee structure × batch) ─► challans
   ─► Registration window opens (holds checked: FINANCE, ACADEMIC, DISCIPLINE, LIBRARY)
   ─► Students register (prereqs, credit limits, clashes, seats) ─► Add/Drop window ─► Registration frozen
   ─► Teaching: attendance per session (teacher portal), assessments (quiz/assignment/mid/final)
   ─► Exams: schedule ─► seating plan in exam halls ─► invigilation duty roster
   ─► Marks submitted (teacher) ─► HOD approval ─► Exam Controller approval ─► Results published
   ─► GPA/CGPA computed ─► Academic standing (good / probation / dismissal recommended / Dean's list — Registrar decides dismissal) ─► Transcript updated
   ─► Term closed (locks marks & attendance)
```

### 6.3 Staff lifecycle

`Requisition (dept) → approval → Vacancy (published to public Careers) → Candidates apply → Shortlist → Interviews → Selection board → Offer → Onboarding checklist → Employee activated (user created) → Contract → Payroll → Leave/attendance → Appraisal → Separation → Clearance → Final settlement`.

Faculty activation additionally: teaching load limit, eligible courses, Teacher Portal entitlement.

### 6.4 Money flow

```
fee_structures (program × batch × term)  ──► invoices (per student per term) ──► invoice_lines
scholarships / concessions ──► negative invoice_lines (approved via maker-checker)
fines (library, late fee, discipline) ──► invoice_lines on next/adhoc invoice
challan (1-bill / bank voucher) ──► payment (bank upload / gateway callback / cash counter)
payment ──► reconciliation ──► journal_entries (Dr Bank, Cr Student Receivable) 
invoice ──► journal_entries (Dr Student Receivable, Cr Tuition Revenue)
payroll_run approved ──► journal_entries (Dr Salary Expense, Cr Salary Payable / Tax Payable)
vendor bill ──► payable ──► payment voucher
```

Student balance = Σ invoice lines − Σ allocated payments (computed). Overdue → `FINANCE` hold.

### 6.5 Results & graduation

`Results published → standing → when all curriculum requirements met + min CGPA → graduation audit (degree audit) → clearance (library, finance, hostel, department) → degree conferred at convocation → status graduated → transcript & degree number issued → alumni flag`.

---

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | httpOnly cookie sessions, bcrypt (cost 12), rate limits on auth/OTP/public forms, origin check on unsafe methods, Helmet, private files served only through authorized endpoints, PII masked in lists (CNIC shows last 4) |
| Audit | Every create/update/delete writes `audit_logs(actor, action, entity, entity_id, before, after, ip, user_agent)` |
| Concurrency | `version` column on editable aggregates; updates send `If-Match`/`version`; conflict → `409 VERSION_CONFLICT` |
| Idempotency | All POSTs that create money or accounts accept `Idempotency-Key` header |
| Performance | List endpoints paginated (default 25, max 100), indexes on every FK and filter column, p95 < 300 ms for list APIs |
| Availability | Health `/api/v1/health` and readiness `/api/v1/health/ready` |
| Backup | Daily MySQL dump + storage folder, 30-day retention |
| Accessibility | WCAG 2.2 AA on all portals (see doc 10) |
| i18n | English UI; dates `DD MMM YYYY`; time `hh:mm A`; currency `PKR 125,000`; timezone `Asia/Karachi` stored as UTC |

---

## 8. Phasing (what to build first)

| Phase | Scope | Exit criteria |
|---|---|---|
| **P0 — Stabilise** | Cleanup plans (docs 04, 11), one auth system, one RBAC, design system | Both repos build, lint and test green; one admin shell |
| **P1a — Public website (current)** | Backend `settings`, `academic` (catalogue read), `campus` (buildings/rooms), `content`, `admissions` (cycles, leads), `finance` (fee structures, scholarship schemes), `hr` (vacancies, career applications), `library` (catalogue search) — tables + seeds + `/public/*` API; frontend public shell + every page in doc 12 | Visitor can browse the whole site from real API data |
| **P1 — Core spine** | Identity, Settings, Campus (buildings/rooms), Academic Catalogue, Academic Operations, Public website | Admin can model the whole university and timetable a term |
| **P2 — Student lifecycle** | Admissions + Applicant portal, SIS, Registration, Student portal, Teacher portal (teaching) | A real applicant becomes a registered student taught by a teacher |
| **P3 — Money & people** | Finance (fees → ledger), HR (employees → payroll), Teacher self-service | Fees collected and payroll posted to ledger |
| **P4 — Results** | Examination, results, transcripts, graduation | A term closes with published results |
| **P5 — Services** | Library, Hostel, Transport, Communications, Reports, Guardian view | All campus services online |
