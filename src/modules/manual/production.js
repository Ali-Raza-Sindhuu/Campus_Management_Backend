/**
 * A-984 Production Flow: the whole working process from first setup to degree, as one flow diagram.
 * A lane is an office. A step stands in a lane and a column; `kind` is start, step, check (a question) or end.
 * `short` is its name when the whole drawing is seen from far away, `screens` are feature ids, `writes` are database tables, `entry` is the line the step adds to the file of the example student.
 */
const step = (id, kind, phase, lane, column, title, text, extra = {}) => ({ id, kind, phase, lane, column, title, text, screens: [], writes: [], ...extra });
const go = (from, to, label = '', extra = {}) => ({ from, to, label, ...extra });
const photo = (name) => `/media/site/${name}.jpg`;

export const production = {
  student: { name: 'Ayesha Example', programme: 'BS Computer Science', intake: 'Fall 2027' },
  phases: [{ id: 'once', title: 'Set up once' }, { id: 'intake', title: 'Each intake' }, { id: 'term', title: 'Each term' }, { id: 'end', title: 'At the end' }],
  lanes: [
    { id: 'student', title: 'Student' }, { id: 'admissions', title: 'Admissions' }, { id: 'academics', title: 'Academics' },
    { id: 'staff', title: 'Teachers and HR' }, { id: 'exams', title: 'Examinations' }, { id: 'finance', title: 'Finance' },
  ],
  steps: [
    step('start', 'start', 'once', 'academics', 0, 'Start', 'A university starts with its degrees.', { short: 'Start' }),
    step('plan', 'step', 'once', 'academics', 1, 'Plan the degree', 'Faculties, programmes and the scheme of study are defined and approved.', { short: 'Plan', who: 'Academic Coordinator', photo: photo('library-hall'), screens: ['faculties', 'programmes', 'curricula'], writes: ['programs', 'curricula', 'curriculum_courses'], entry: ['Degree', '133 credits in 8 semesters'] }),
    step('staff', 'step', 'once', 'staff', 2, 'Hire the teachers', 'Teachers join and get their accounts. Rooms get their seats.', { short: 'Hire', who: 'HR Officer', photo: photo('coworking'), screens: ['recruitment', 'employees', 'rooms'], writes: ['employees', 'users', 'rooms'], entry: ['Teacher', 'Dr Sample'] }),
    step('fees', 'step', 'once', 'finance', 2, 'Set the fees', 'One person prepares the fee of each programme and another approves it.', { short: 'Fees', who: 'Finance Officer', photo: photo('calculator'), screens: ['fee-setup', 'scholarships'], writes: ['fee_structures', 'fee_structure_lines'], entry: ['Term fee', 'PKR 120,000'] }),

    step('open', 'step', 'intake', 'admissions', 3, 'Open admissions', 'Seats, quotas, the merit formula and the dates are set. Then the cycle opens.', { short: 'Open', who: 'Admissions Manager', photo: photo('dev-workspace'), screens: ['cycles-seats', 'admissions-setup'], writes: ['admission_cycles', 'admission_cycle_programs'], entry: ['Admission cycle', 'FA27, 420 seats'] }),
    step('apply', 'step', 'intake', 'student', 4, 'Apply', 'People apply online or at the counter, add their papers and pay the form fee.', { short: 'Apply', who: 'Applicant', photo: photo('expo-hall'), screens: ['leads', 'applications'], writes: ['admission_applications', 'admission_fee_challans'], entry: ['Application', 'APP-FA27-00012'] }),
    step('papers', 'check', 'intake', 'admissions', 5, 'Papers and fee correct?', 'An officer compares each paper with the form.', { short: 'Papers', who: 'Admissions Officer', photo: photo('counselling'), screens: ['scrutiny-queue'], writes: ['admission_application_documents', 'admission_application_events'], entry: ['Papers', 'Checked'] }),
    step('merit', 'step', 'intake', 'admissions', 6, 'Test and rank', 'Applicants sit the test. The merit list puts them in order.', { short: 'Merit', who: 'Admissions Officer', photo: photo('computer-lab'), screens: ['admission-tests', 'interviews', 'merit-lists'], writes: ['admission_test_candidates', 'merit_list_entries'], entry: ['Merit', '86.400, position 1'] }),
    step('seat', 'check', 'intake', 'admissions', 7, 'Seat on the list?', 'Seats are given in the order of the list. The others wait for the next list.', { short: 'Seat', who: 'Admissions Manager', photo: photo('meeting-room'), screens: ['merit-lists', 'offers-enrollment'], writes: ['admission_offers', 'admission_seat_ledger'], entry: ['Offer', 'Sent'] }),
    step('refused', 'end', 'intake', 'academics', 7, 'No seat', 'The applicant can ask for a review or apply again next year.', { short: 'No seat', who: 'Admissions Officer', screens: ['grievances'], writes: ['admission_grievances'] }),
    step('accept', 'step', 'intake', 'student', 8, 'Accept and pay', 'The applicant accepts the offer and pays the first fee at the bank.', { short: 'Accept', who: 'Applicant', photo: photo('career-fair'), screens: ['offers-enrollment'], writes: ['admission_offers', 'admission_fee_challans'], entry: ['First fee', 'Paid'] }),
    step('enrol', 'step', 'intake', 'admissions', 9, 'Enrol', 'Enrolment opens the student record, the registration number and the login.', { short: 'Enrol', who: 'Admissions Officer', photo: photo('graduate'), screens: ['offers-enrollment', 'all-students', 'id-cards'], writes: ['students', 'users', 'admission_enrollment_handoffs'], entry: ['Registration no.', 'NBU-FA27-000101'] }),

    step('timetable', 'step', 'term', 'academics', 10, 'Build the timetable', 'Courses get sections, teachers, rooms and times without a clash.', { short: 'Timetable', who: 'Academic Coordinator', photo: photo('seminar-room-modern'), screens: ['course-offerings', 'class-sections', 'timetable'], writes: ['course_offerings', 'class_sections', 'timetable_slots'], entry: ['First class', 'CS-101, Monday 09:00'] }),
    step('bill', 'step', 'term', 'finance', 11, 'Bill the term', 'The whole term is billed in one run. Every student gets a bank voucher.', { short: 'Bill', who: 'Finance Officer', photo: photo('ledger'), screens: ['term-activation', 'vouchers-invoices'], writes: ['invoices', 'invoice_lines', 'challans'], entry: ['Fee voucher', 'PKR 120,000'] }),
    step('paid', 'check', 'term', 'finance', 12, 'Paid?', 'One person records the payment and another verifies it.', { short: 'Paid', who: 'Finance Officer and Finance Manager', photo: photo('calculator'), screens: ['payments', 'reconciliation'], writes: ['payments', 'payment_allocations', 'journal_entries'], entry: ['Payment', 'Verified'] }),
    step('register', 'step', 'term', 'student', 13, 'Register courses', 'Students choose their classes while the window is open.', { short: 'Register', who: 'Student', photo: photo('campus-lawn'), screens: ['registration-windows', 'enrollments'], writes: ['student_enrollments'], entry: ['Courses', '5 registered'] }),
    step('teach', 'step', 'term', 'staff', 14, 'Teach', 'Teachers hold the classes and mark who is present.', { short: 'Teach', who: 'Teacher', photo: photo('lecture-chalkboards'), screens: ['timetable', 'attendance-eligibility'], writes: ['attendance_sessions', 'attendance_marks'], entry: ['Attendance', '88%'] }),
    step('allowed', 'check', 'term', 'exams', 15, 'Enough attendance?', 'Below the limit the student cannot sit the paper.', { short: 'Allowed', who: 'Controller of Examinations', photo: photo('reading-room'), screens: ['exam-eligibility', 'attendance-eligibility'], writes: ['attendance_leave_requests'], entry: ['Exam', 'Allowed'] }),
    step('exam', 'step', 'term', 'exams', 16, 'Hold the exam', 'Papers get dates, seats and invigilators.', { short: 'Exam', who: 'Controller of Examinations', photo: photo('exam-hall'), screens: ['date-sheet', 'seating-invigilation'], writes: ['exam_sessions', 'exam_seats', 'invigilation_duties'], entry: ['Seat', 'Hall A, 14'] }),
    step('marks', 'step', 'term', 'staff', 17, 'Enter the marks', 'Teachers enter the marks and submit the class.', { short: 'Marks', who: 'Teacher', photo: photo('chalkboard-equations'), screens: ['results'], writes: ['assessment_marks', 'section_results'], entry: ['Marks', '82 of 100'] }),
    step('approved', 'check', 'term', 'exams', 18, 'Results approved?', 'The Head of Department checks first, then the Controller publishes.', { short: 'Approved', who: 'Head of Department and Controller of Examinations', photo: photo('auditorium'), screens: ['results', 'grade-changes'], writes: ['student_course_results', 'term_results'], entry: ['Result', 'GPA 3.41'] }),
    step('finished', 'check', 'term', 'academics', 19, 'All courses passed?', 'If not, the next term starts with a new timetable.', { short: 'Passed', who: 'Registrar', photo: photo('lecture-theatre'), screens: ['degree-audit', 'years-terms'], writes: ['student_terms', 'academic_standing_history'], entry: ['Semesters', '8 of 8'] }),

    step('audit', 'step', 'end', 'exams', 20, 'Audit the degree', 'The audit checks every course and credit of the scheme.', { short: 'Audit', who: 'Controller of Examinations', photo: photo('archive-building'), screens: ['degree-audit', 'final-projects'], writes: ['degree_audits', 'thesis_supervisions'], entry: ['Audit', '133 of 133 credits'] }),
    step('clear', 'step', 'end', 'finance', 21, 'Clear all offices', 'Library, hostel, transport and Finance confirm that nothing is open.', { short: 'Clear', who: 'Registrar', photo: photo('open-office'), screens: ['clearance'], writes: ['clearance_requests', 'clearance_items'], entry: ['Clearance', '6 of 6 offices'] }),
    step('degree', 'step', 'end', 'exams', 22, 'Confer the degree', 'The degree is conferred at the convocation and the transcript is printed.', { short: 'Degree', who: 'Controller of Examinations', photo: photo('degree-ceremony'), screens: ['convocation', 'transcripts'], writes: ['degree_conferrals', 'transcripts'], entry: ['Degree', 'Conferred, CGPA 3.41'] }),
    step('graduate', 'end', 'end', 'student', 23, 'Graduate', 'The student record stays for letters and new transcripts.', { short: 'Graduate', who: 'Student', screens: ['all-students', 'letters'], writes: ['student_letters'] }),
  ],
  // `out` and `in` name the side of the shape; the main road is the first one that leaves a step.
  links: [
    go('start', 'plan'), go('plan', 'staff'), go('plan', 'fees'), go('staff', 'open'), go('fees', 'open'),
    go('open', 'apply'), go('apply', 'papers'), go('papers', 'merit', 'Yes'), go('papers', 'apply', 'No, correct it', { out: 'top', in: 'right' }), go('merit', 'seat'), go('seat', 'accept', 'Yes', { out: 'top', in: 'left' }), go('seat', 'refused', 'No', { out: 'bottom', in: 'top' }), go('accept', 'enrol'),
    go('enrol', 'timetable'), go('timetable', 'bill'), go('bill', 'paid'), go('paid', 'register', 'Yes'), go('paid', 'bill', 'No, fine and hold', { out: 'bottom', in: 'bottom' }), go('register', 'teach'), go('teach', 'allowed'), go('allowed', 'exam', 'Yes'), go('allowed', 'finished', 'No, repeat the course', { out: 'bottom', in: 'bottom' }),
    go('exam', 'marks'), go('marks', 'approved'), go('approved', 'finished', 'Yes'), go('approved', 'marks', 'No, correct them', { out: 'top', in: 'right' }), go('finished', 'audit', 'Yes'), go('finished', 'timetable', 'No, next term', { out: 'top', in: 'top' }),
    go('audit', 'clear'), go('clear', 'degree'), go('degree', 'graduate'),
  ],
};
