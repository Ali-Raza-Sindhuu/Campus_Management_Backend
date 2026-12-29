/**
 * A-985 Database relationships: which module owns a table and what it holds, in one plain sentence.
 * Columns and links are read from the database itself (schema.service.js); a test fails when a table is missing here.
 */
export const DATABASE = {
  'Security & access': {
    users: 'Everyone who can sign in: staff, teachers and students.', roles: 'Jobs in the system, such as Registrar.', permissions: 'Every single right, such as approving an invoice.', role_permissions: 'Which rights a role has.',
    user_roles: 'Who holds which role, where and until when.', user_recovery_codes: 'Spare codes for two-step sign-in, stored unreadable.', auth_sessions: 'Devices that are signed in now.', password_reset_tokens: 'Open password resets.',
    login_attempts: 'Every sign-in try, good or failed.', audit_logs: 'Who changed what, and when. Never edited.',
  },
  Settings: {
    institution_profile: 'Name, address and logo of the university.', settings: 'Rules and limits the offices can change.', files: 'Every uploaded document and picture.', schema_migrations: 'Which database updates have run.', schema_seeds: 'Which starting data was loaded.',
  },
  Campus: {
    buildings: 'The buildings of the campus.', floors: 'Floors of a building.', rooms: 'Rooms with their kind and seats.', features: 'Things a room can have, such as a projector.', room_features: 'What each room has.', room_bookings: 'Who uses a room, and when.',
    asset_categories: 'Kinds of furniture and equipment.', assets: 'Each item with its tag, cost and warranty.', asset_movements: 'Where an item has been.', maintenance_requests: 'Repairs that were asked for.', maintenance_photos: 'Photos of the problem and of the work.',
  },
  Academics: {
    faculties: 'Faculties of the university.', departments: 'Departments and who heads them.', degree_levels: 'Bachelor, Master, PhD.', programs: 'The degrees that are taught.', program_learning_outcomes: 'What a graduate can do.',
    courses: 'The catalogue of courses.', course_learning_outcomes: 'What a course teaches.', clo_plo_mappings: 'How course goals serve degree goals.', course_prerequisites: 'What must be passed before.', course_equivalencies: 'Courses that count as the same.',
    curricula: 'Schemes of study.', curriculum_courses: 'Courses of a scheme, by semester.', curriculum_elective_groups: 'Choices inside a scheme.', grading_schemes: 'Ways to give grades.', grading_scheme_bands: 'Marks and points of each grade.', academic_policies: 'Limits such as credit hours.',
    academic_years: 'Academic years.', terms: 'Semesters with all their dates.', calendar_events: 'Holidays and events.', teaching_periods: 'Lesson times of the day.', batches: 'Students who started together.', batch_sections: 'Groups inside a batch.',
    course_offerings: 'Courses taught in one term.', class_sections: 'One class with its teacher.', timetable_slots: 'Day, time and room of a class.', teaching_load_rules: 'How much a teacher may teach.',
  },
  Registration: {
    registration_windows: 'When students may register.', student_enrollments: 'Which student sits in which class.', add_drop_requests: 'Requests to add or drop a course.', attendance_sessions: 'One lesson that was held.', attendance_marks: 'Present or absent, per student.',
    attendance_leave_requests: 'Leave a student asked for.', section_posts: 'Notes a teacher posts to a class.',
  },
  Examinations: {
    assessment_schemes: 'How the marks of a class are split.', assessment_components: 'Quiz, midterm, final.', assessment_marks: 'Marks of each student.', section_results: 'Results of a class on their way to approval.', student_course_results: 'Final grade in one course.',
    term_results: 'GPA and CGPA of a term.', academic_standing_history: 'Good standing, probation and changes.', grade_change_requests: 'Corrections of a grade.', exam_sessions: 'The date sheet.', exam_room_allocations: 'Rooms of a paper.', exam_seats: 'Who sits where.',
    invigilation_duties: 'Who watches a paper.', transcripts: 'Issued transcripts.', degree_audits: 'Check of every course and credit.', degree_conferrals: 'Degrees that were given.', convocations: 'Degree ceremonies.',
  },
  Admissions: {
    admission_cycles: 'One intake with its dates.', admission_cycle_programs: 'Degrees open in an intake.', quota_types: 'Kinds of seats, such as open merit.', admission_seat_quotas: 'Seats per degree and quota.', admission_seat_ledger: 'Seats taken and given back.',
    eligibility_rule_sets: 'Entry rules of a degree.', eligibility_rules: 'One entry rule, such as 50% marks.', merit_formulas: 'How merit is worked out.', admission_document_types: 'Papers an applicant must bring.', admission_leads: 'People who asked about a degree.', admission_lead_events: 'Calls and notes on a lead.',
    applicant_accounts: 'Logins of applicants.', applicant_otps: 'One-time codes for applicants.', admission_applications: 'One application form.', admission_application_preferences: 'Degrees in order of choice.', admission_application_qualifications: 'Earlier marks and boards.',
    admission_application_documents: 'Scans of the papers.', admission_application_events: 'Everything that happened to it.', admission_fee_challans: 'Bank vouchers of applicants.', admission_test_sessions: 'Entry tests.', admission_test_session_rooms: 'Rooms of a test.', admission_test_candidates: 'Roll numbers and test marks.',
    admission_interviews: 'Interviews.', admission_interview_scores: 'Scores of each interviewer.', merit_runs: 'One merit list.', merit_list_entries: 'Position of each applicant.', admission_offers: 'Offers and answers.', admission_grievances: 'Complaints about a decision.', admission_enrollment_handoffs: 'Applicant becomes student.',
  },
  Students: {
    students: 'The student record. Most modules point here.', guardians: 'Parents and guardians.', student_guardians: 'Whose guardian they are.', student_terms: 'Active, frozen or on leave, per term.', student_status_history: 'Each change of status.', student_status_requests: 'Requests to freeze, resume or withdraw.',
    student_program_transfers: 'Moves to another degree.', student_holds: 'Blocks until something is settled.', disciplinary_cases: 'Discipline cases.', id_cards: 'Printed ID cards.', letter_types: 'Letters that can be asked for.', student_letters: 'Letters asked for and issued.',
    clearance_requests: 'Clearance before leaving.', clearance_items: 'The answer of each office.', thesis_supervisions: 'Final projects and supervisors.',
  },
  Finance: {
    fee_heads: 'Kinds of fees.', fee_structures: 'Fee of a degree and batch.', fee_structure_lines: 'Amount per fee kind.', student_finance_profiles: 'How a student is billed.', invoices: 'A bill to a student.', invoice_lines: 'What is on the bill.', challans: 'Bank vouchers.', payments: 'Money that came in.',
    payment_allocations: 'Which voucher a payment pays.', fines: 'Fines.', refunds: 'Money paid back.', scholarship_schemes: 'Scholarships on offer.', scholarship_applications: 'Students who applied.', scholarship_awards: 'Students who got one.', service_bills: 'Hostel and transport bills.',
    bank_accounts: 'Bank accounts of the university.', bank_statement_imports: 'Uploaded bank files.', bank_statement_lines: 'One line of a bank file.', vendors: 'Suppliers.', purchase_orders: 'What was ordered.', purchase_order_lines: 'Items of an order.', bills: 'Invoices from suppliers.', bill_lines: 'Items of a supplier invoice.', bill_payments: 'Payments to suppliers.',
    budgets: 'Money planned per account.', cost_centers: 'Who spends the money.', chart_of_accounts: 'The list of accounts.', fiscal_years: 'Financial years.', fiscal_periods: 'Months, open or closed.', journal_entries: 'One booking in the ledger.', journal_lines: 'Debit and credit of a booking.', finance_sequences: 'The next free numbers.',
  },
  'Human resources': {
    employees: 'The staff record.', designations: 'Job titles.', pay_scales: 'Pay grades.', employee_qualifications: 'Degrees of staff.', employee_experiences: 'Earlier jobs.', contracts: 'Contracts.', vacancies: 'Open jobs.', candidates: 'People who applied for a job.', candidate_applications: 'Their way through the stages.', job_offers: 'Offers and answers.',
    onboarding_checklists: 'First days of a new colleague.', onboarding_tasks: 'One task of that list.', leave_types: 'Kinds of leave.', leave_balances: 'Days left.', leave_requests: 'Leave asked for.', staff_attendance: 'In and out, per day.', salary_components: 'Parts of a salary.', employee_salary_structures: 'Salary of a person.',
    payroll_runs: 'Payroll of one month.', payslips: 'Pay of one person.', payslip_lines: 'What the pay is made of.', tax_slabs: 'Income tax steps.', employee_loans: 'Loans to staff.', loan_installments: 'Paying a loan back.', appraisal_cycles: 'Yearly review rounds.', appraisals: 'Review of a person.', appraisal_self_assessments: 'What they say themselves.',
    training_programs: 'Courses for staff.', training_nominations: 'Who joins a course.', separations: 'Staff who leave.', separation_clearances: 'What they still have to return.',
  },
  'Campus services': {
    library_items: 'Titles of the library.', library_copies: 'Each copy on the shelf.', library_loans: 'Books that are lent.', library_reservations: 'Readers who wait.', hostel_beds: 'Beds in hostel rooms.', hostel_charges: 'Price of a room.', hostel_applications: 'Students who want a bed.', hostel_allocations: 'Who lives where.', hostel_incidents: 'What happened in a hostel.',
    transport_routes: 'Bus routes.', transport_stops: 'Stops with time and place.', vehicles: 'Buses and drivers.', route_vehicles: 'Which bus drives a route.', transport_subscriptions: 'Who has a seat.',
  },
  Website: {
    cms_pages: 'Pages of the website.', cms_page_versions: 'Earlier versions of a page.', posts: 'News and events.', banners: 'Pictures at the top.', faqs: 'Questions and answers.', testimonials: 'What students say.', leadership_profiles: 'People who lead the university.', media_files: 'Photos of the website.', contact_messages: 'Messages from visitors.', site_content_log: 'Which content was placed first.',
  },
  Communication: {
    announcements: 'News to a chosen group.', announcement_reads: 'Who has read it.', notifications: 'Short messages at the bell.', support_tickets: 'Questions of students.', support_ticket_messages: 'The talk inside a ticket.',
  },
};

/** Links the services keep without a database key, because the target can differ or came later. */
export const SOFT_LINKS = [
  ['invoices', 'payer_id', 'students'], ['invoices', 'term_id', 'terms'], ['payments', 'payer_id', 'students'], ['refunds', 'payer_id', 'students'], ['budgets', 'department_id', 'departments'], ['cost_centers', 'department_id', 'departments'],
  ['audit_logs', 'actor_user_id', 'users'], ['attendance_leave_requests', 'file_id', 'files'], ['disciplinary_cases', 'fine_id', 'fines'], ['disciplinary_cases', 'hold_id', 'student_holds'], ['id_cards', 'fine_id', 'fines'], ['library_loans', 'fine_id', 'fines'], ['auth_sessions', 'subject_id', 'users'],
];
