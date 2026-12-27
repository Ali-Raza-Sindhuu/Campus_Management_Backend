import { TEACHING } from '../campus/index.js';

/**
 * A-921 report definitions (docs/13 RP1–RP4). Each one is a single read-only query.
 * columns: [key, heading, type, total?] with type text | number | money | percent | date. chart: which columns to draw.
 */
const ATTENDED = `SELECT e.id, e.student_id, e.class_section_id, e.term_id, COUNT(a.id) AS sessions,
    100 * SUM(m.status IN ('present', 'late')) / NULLIF(COUNT(a.id) - SUM(m.status = 'leave'), 0) AS percent
  FROM student_enrollments e
  LEFT JOIN attendance_sessions a ON a.class_section_id = e.class_section_id AND a.status IN ('submitted', 'locked')
  LEFT JOIN attendance_marks m ON m.attendance_session_id = a.id AND m.student_enrollment_id = e.id
  WHERE e.term_id = :termId AND e.status IN ('registered', 'completed') GROUP BY e.id`;
const STUDYING = "s.status IN ('active', 'on_leave', 'suspended')";
const report = (key, module, title, permission, filters, columns, chart, sql) => ({ key, module, title, permission, filters, chart, sql, columns: columns.map(([id, label, type = 'text', total = false]) => ({ key: id, label, type, total })) });

export const REPORTS = [
  report('programme-strength', 'Students', 'Programme strength', 'students.students.view', [],
    [['code', 'Code'], ['programme', 'Programme'], ['male', 'Men', 'number', true], ['female', 'Women', 'number', true], ['onLeave', 'On leave', 'number', true], ['students', 'Students', 'number', true]],
    { label: 'code', value: 'students', title: 'Students in each programme' },
    `SELECT p.code, p.name AS programme, SUM(s.gender = 'male') AS male, SUM(s.gender = 'female') AS female, SUM(s.status = 'on_leave') AS on_leave, COUNT(*) AS students
     FROM students s JOIN programs p ON p.id = s.program_id WHERE ${STUDYING} GROUP BY p.id ORDER BY students DESC, p.code`),
  report('student-register', 'Students', 'Student register', 'students.students.view', ['program'],
    [['registrationNo', 'Registration no.'], ['name', 'Name'], ['fatherName', 'Father’s name'], ['programme', 'Programme'], ['batch', 'Batch'], ['credits', 'Credits earned', 'number'], ['cgpa', 'CGPA', 'number'], ['status', 'Status', 'status']],
    null,
    `SELECT s.registration_no, s.full_name AS name, s.father_name, p.code AS programme, b.code AS batch, s.earned_credits AS credits, s.cgpa, s.status
     FROM students s JOIN programs p ON p.id = s.program_id LEFT JOIN batches b ON b.id = s.batch_id
     WHERE (:programId IS NULL OR s.program_id = :programId) ORDER BY s.registration_no`),

  report('teaching-load', 'Academics', 'Teaching load', 'academic.class-sections.view', ['term', 'department'],
    [['teacher', 'Teacher'], ['designation', 'Designation'], ['department', 'Department'], ['sections', 'Sections', 'number', true], ['students', 'Students', 'number', true], ['credits', 'Credit hours', 'number', true]],
    { label: 'teacher', value: 'credits', title: 'Credit hours of each teacher' },
    `SELECT e.full_name AS teacher, g.title AS designation, d.code AS department, COUNT(cs.id) AS sections, SUM(cs.enrolled_count) AS students, SUM(c.credit_hours_theory + c.credit_hours_lab) AS credits
     FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id JOIN employees e ON e.id = cs.instructor_employee_id
     LEFT JOIN designations g ON g.id = e.designation_id LEFT JOIN departments d ON d.id = e.department_id
     WHERE o.term_id = :termId AND cs.status <> 'cancelled' AND (:departmentId IS NULL OR e.department_id = :departmentId) GROUP BY e.id ORDER BY credits DESC, teacher`),
  report('section-seats', 'Academics', 'Seats in sections', 'academic.class-sections.view', ['term', 'department'],
    [['course', 'Course'], ['title', 'Title'], ['section', 'Section'], ['batch', 'Batch'], ['teacher', 'Teacher'], ['seats', 'Seats', 'number', true], ['taken', 'Taken', 'number', true], ['filled', 'Filled', 'percent']],
    { label: 'course', value: 'taken', title: 'Seats taken in each section' },
    `SELECT c.code AS course, c.title, cs.code AS section, b.code AS batch, e.full_name AS teacher, cs.max_seats AS seats, cs.enrolled_count AS taken, 100 * cs.enrolled_count / NULLIF(cs.max_seats, 0) AS filled
     FROM class_sections cs JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
     LEFT JOIN batches b ON b.id = o.offered_for_batch_id LEFT JOIN employees e ON e.id = cs.instructor_employee_id
     WHERE o.term_id = :termId AND cs.status <> 'cancelled' AND (:departmentId IS NULL OR o.department_id = :departmentId) ORDER BY c.code, cs.code`),

  report('attendance-by-course', 'Registration', 'Attendance by course', 'registration.attendance.view', ['term', 'department'],
    [['course', 'Course'], ['title', 'Title'], ['section', 'Section'], ['teacher', 'Teacher'], ['classes', 'Classes held', 'number', true], ['students', 'Students', 'number', true], ['attendance', 'Attendance', 'percent']],
    { label: 'course', value: 'attendance', title: 'Average attendance of each course' },
    `SELECT c.code AS course, c.title, cs.code AS section, t.full_name AS teacher, MAX(x.sessions) AS classes, COUNT(x.id) AS students, AVG(x.percent) AS attendance
     FROM (${ATTENDED}) x JOIN class_sections cs ON cs.id = x.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
     LEFT JOIN employees t ON t.id = cs.instructor_employee_id WHERE (:departmentId IS NULL OR o.department_id = :departmentId) GROUP BY cs.id ORDER BY c.code, cs.code`),
  report('short-attendance', 'Registration', 'Students short of attendance', 'registration.attendance.view', ['term', 'program'],
    [['registrationNo', 'Registration no.'], ['name', 'Name'], ['programme', 'Programme'], ['course', 'Course'], ['classes', 'Classes held', 'number'], ['attendance', 'Attendance', 'percent'], ['condoned', 'Condoned']],
    null,
    `SELECT s.registration_no, s.full_name AS name, p.code AS programme, c.code AS course, x.sessions AS classes, x.percent AS attendance, IF(e.condoned_at IS NULL, 'No', 'Yes') AS condoned
     FROM (${ATTENDED}) x JOIN student_enrollments e ON e.id = x.id JOIN students s ON s.id = x.student_id JOIN programs p ON p.id = s.program_id
     JOIN class_sections cs ON cs.id = x.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id JOIN courses c ON c.id = o.course_id
     WHERE x.percent < :attendanceMinPercent AND (:programId IS NULL OR s.program_id = :programId) ORDER BY x.percent, s.registration_no`),

  report('student-cgpa', 'Examinations', 'CGPA of students', 'exams.section-results.view', [],
    [['programme', 'Programme'], ['students', 'Students with results', 'number', true], ['top', '3.50 and above', 'number', true], ['good', '3.00 to 3.49', 'number', true], ['fair', '2.00 to 2.99', 'number', true], ['low', 'Below 2.00', 'number', true], ['average', 'Average CGPA', 'number']],
    { label: 'programme', value: 'average', title: 'Average CGPA of each programme' },
    `SELECT p.code AS programme, COUNT(*) AS students, SUM(s.cgpa >= 3.5) AS top, SUM(s.cgpa >= 3 AND s.cgpa < 3.5) AS good, SUM(s.cgpa >= 2 AND s.cgpa < 3) AS fair, SUM(s.cgpa < 2) AS low, ROUND(AVG(s.cgpa), 2) AS average
     FROM students s JOIN programs p ON p.id = s.program_id WHERE ${STUDYING} AND s.cgpa IS NOT NULL AND s.earned_credits > 0 GROUP BY p.id ORDER BY average DESC`),
  report('grades-given', 'Examinations', 'Grades given', 'exams.section-results.view', ['term', 'department'],
    [['grade', 'Grade'], ['points', 'Grade points', 'number'], ['results', 'Results', 'number', true], ['share', 'Share', 'percent']],
    { label: 'grade', value: 'results', title: 'Published results by grade' },
    `SELECT r.letter_grade AS grade, MAX(r.grade_point) AS points, COUNT(*) AS results, 100 * COUNT(*) / SUM(COUNT(*)) OVER () AS share
     FROM student_course_results r JOIN student_enrollments e ON e.id = r.student_enrollment_id JOIN class_sections cs ON cs.id = e.class_section_id JOIN course_offerings o ON o.id = cs.course_offering_id
     WHERE e.term_id = :termId AND (:departmentId IS NULL OR o.department_id = :departmentId) GROUP BY r.letter_grade ORDER BY points DESC, grade`),

  report('applications', 'Admissions', 'Applications by programme', 'admissions.applications.view', ['cycle'],
    [['code', 'Code'], ['programme', 'Programme'], ['seats', 'Seats', 'number', true], ['applications', 'First choice', 'number', true], ['eligible', 'Eligible', 'number', true], ['offers', 'Offers', 'number', true], ['perSeat', 'Applicants per seat', 'number']],
    { label: 'code', value: 'applications', title: 'First-choice applications' },
    `SELECT p.code, p.name AS programme, cp.total_seats AS seats, COUNT(a.id) AS applications, SUM(COALESCE(a.status, '') IN ('eligible', 'offered', 'offer_accepted', 'enrolled')) AS eligible,
       (SELECT COUNT(*) FROM admission_offers f WHERE f.cycle_program_id = cp.id) AS offers, ROUND(COUNT(a.id) / NULLIF(cp.total_seats, 0), 2) AS per_seat
     FROM admission_cycle_programs cp JOIN programs p ON p.id = cp.program_id
     LEFT JOIN admission_application_preferences f1 ON f1.cycle_program_id = cp.id AND f1.preference_order = 1 LEFT JOIN admission_applications a ON a.id = f1.application_id AND a.status <> 'draft'
     WHERE cp.cycle_id = :cycleId GROUP BY cp.id ORDER BY applications DESC, p.code`),
  report('inquiries', 'Admissions', 'Inquiries by source', 'admissions.leads.view', ['dates'],
    [['source', 'Source', 'words'], ['inquiries', 'Inquiries', 'number', true], ['open', 'To follow up', 'number', true], ['applied', 'Applied', 'number', true], ['lost', 'Lost', 'number', true]],
    { label: 'source', value: 'inquiries', title: 'Where inquiries come from' },
    `SELECT source, COUNT(*) AS inquiries, SUM(status IN ('new', 'contacted', 'interested')) AS open, SUM(status = 'applied') AS applied, SUM(status = 'lost') AS lost
     FROM admission_leads WHERE created_at >= :fromTime AND created_at < :toTime GROUP BY source ORDER BY inquiries DESC`),

  report('fees-by-programme', 'Finance', 'Fees by programme', 'finance.reports.view', ['term'],
    [['code', 'Code'], ['programme', 'Programme'], ['invoices', 'Invoices', 'number', true], ['billed', 'Billed', 'money', true], ['collected', 'Collected', 'money', true], ['outstanding', 'Outstanding', 'money', true]],
    { label: 'code', value: 'collected', title: 'Fees collected' },
    `SELECT p.code, p.name AS programme, COUNT(i.id) AS invoices, SUM(i.total) AS billed, SUM(i.paid) AS collected, SUM(i.balance) AS outstanding
     FROM invoices i JOIN students s ON i.payer_type = 'student' AND s.id = i.payer_id JOIN programs p ON p.id = s.program_id
     WHERE i.status <> 'cancelled' AND i.term_id = :termId GROUP BY p.id ORDER BY billed DESC`),
  report('daily-collections', 'Finance', 'Daily collections', 'finance.reports.view', ['dates'],
    [['date', 'Date', 'date'], ['payments', 'Payments', 'number', true], ['cash', 'Cash', 'money', true], ['bank', 'Bank and online', 'money', true], ['amount', 'Received', 'money', true]],
    { label: 'date', value: 'amount', title: 'Received each day' },
    `SELECT DATE_FORMAT(paid_on, '%Y-%m-%d') AS date, COUNT(*) AS payments, SUM(IF(method = 'cash', amount, 0)) AS cash, SUM(IF(method = 'cash', 0, amount)) AS bank, SUM(amount) AS amount
     FROM payments WHERE status = 'verified' AND DATE(paid_on) BETWEEN :from AND :to GROUP BY DATE_FORMAT(paid_on, '%Y-%m-%d') ORDER BY date`),

  report('employees', 'Human resources', 'Employees by department', 'hr.employees.view', [],
    [['code', 'Code'], ['department', 'Department'], ['faculty', 'Faculty', 'number', true], ['staff', 'Other staff', 'number', true], ['permanent', 'Permanent', 'number', true], ['employees', 'Employees', 'number', true]],
    { label: 'code', value: 'employees', title: 'Employees in each department' },
    `SELECT d.code, d.name AS department, SUM(e.is_faculty) AS faculty, SUM(NOT e.is_faculty) AS staff, SUM(e.employment_type = 'permanent') AS permanent, COUNT(*) AS employees
     FROM employees e JOIN departments d ON d.id = e.department_id WHERE e.status IN ('active', 'on_leave') GROUP BY d.id ORDER BY employees DESC, d.name`),
  report('leave-taken', 'Human resources', 'Leave taken', 'hr.leave-requests.view', ['dates', 'department'],
    [['employeeNo', 'Employee no.'], ['name', 'Name'], ['department', 'Department'], ['type', 'Leave'], ['from', 'From', 'date'], ['to', 'To', 'date'], ['days', 'Days', 'number', true]],
    null,
    `SELECT e.employee_no, e.full_name AS name, d.code AS department, t.name AS type, DATE_FORMAT(r.from_date, '%Y-%m-%d') AS \`from\`, DATE_FORMAT(r.to_date, '%Y-%m-%d') AS \`to\`, r.days
     FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types t ON t.id = r.leave_type_id LEFT JOIN departments d ON d.id = e.department_id
     WHERE r.status = 'approved' AND r.from_date <= :to AND r.to_date >= :from AND (:departmentId IS NULL OR e.department_id = :departmentId) ORDER BY r.from_date, e.full_name`),
  report('payroll', 'Human resources', 'Payroll by department', 'hr.payroll-runs.view', ['month'],
    [['code', 'Code'], ['department', 'Department'], ['employees', 'Employees', 'number', true], ['gross', 'Gross', 'money', true], ['tax', 'Tax', 'money', true], ['deductions', 'Other deductions', 'money', true], ['net', 'Net pay', 'money', true]],
    { label: 'code', value: 'net', title: 'Net pay of each department' },
    `SELECT d.code, d.name AS department, COUNT(*) AS employees, SUM(p.gross) AS gross, SUM(p.tax) AS tax, SUM(p.gross - p.tax - p.net) AS deductions, SUM(p.net) AS net
     FROM payslips p JOIN payroll_runs r ON r.id = p.payroll_run_id JOIN employees e ON e.id = p.employee_id JOIN departments d ON d.id = e.department_id WHERE r.id = :runId GROUP BY d.id ORDER BY net DESC`),

  report('room-use', 'Campus', 'Use of teaching rooms', 'campus.rooms.view', ['term'],
    [['code', 'Code'], ['building', 'Building'], ['rooms', 'Teaching rooms', 'number', true], ['seats', 'Seats', 'number', true], ['classes', 'Classes a week', 'number', true], ['hours', 'Hours a week', 'number', true]],
    { label: 'code', value: 'hours', title: 'Class hours a week' },
    `SELECT b.code, b.name AS building, COUNT(r.id) AS rooms, SUM(r.capacity) AS seats, COALESCE(SUM(u.classes), 0) AS classes, ROUND(COALESCE(SUM(u.hours), 0), 1) AS hours
     FROM rooms r JOIN buildings b ON b.id = r.building_id
     LEFT JOIN (SELECT ts.room_id, COUNT(*) AS classes, SUM(TIME_TO_SEC(TIMEDIFF(ts.end_time, ts.start_time))) / 3600 AS hours FROM timetable_slots ts JOIN class_sections cs ON cs.id = ts.class_section_id
       JOIN course_offerings o ON o.id = cs.course_offering_id WHERE o.term_id = :termId AND cs.status <> 'cancelled' GROUP BY ts.room_id) u ON u.room_id = r.id
     WHERE r.deleted_at IS NULL AND b.deleted_at IS NULL AND r.status = 'active' AND r.room_type IN ${TEACHING} GROUP BY b.id ORDER BY hours DESC, b.name`),
  report('maintenance', 'Campus', 'Maintenance by building', 'campus.maintenance.view', ['dates'],
    [['code', 'Code'], ['building', 'Building'], ['requests', 'Requests', 'number', true], ['open', 'Not finished', 'number', true], ['urgent', 'Urgent', 'number', true], ['days', 'Days to repair', 'number']],
    { label: 'code', value: 'requests', title: 'Requests of each building' },
    `SELECT b.code, b.name AS building, COUNT(*) AS requests, SUM(m.status NOT IN ('resolved', 'cancelled')) AS open, SUM(m.priority = 'urgent') AS urgent, ROUND(AVG(TIMESTAMPDIFF(HOUR, m.created_at, m.resolved_at)) / 24, 1) AS days
     FROM maintenance_requests m JOIN buildings b ON b.id = m.building_id WHERE m.created_at >= :fromTime AND m.created_at < :toTime GROUP BY b.id ORDER BY requests DESC, b.name`),

  report('borrowed-books', 'Campus services', 'Borrowed books', 'library.circulation.view', ['dates'],
    [['title', 'Title'], ['authors', 'Author'], ['copies', 'Copies', 'number', true], ['loans', 'Times lent', 'number', true], ['out', 'On loan now', 'number', true], ['overdue', 'Overdue', 'number', true]],
    { label: 'title', value: 'loans', title: 'Most borrowed titles' },
    `SELECT i.title, i.authors, (SELECT COUNT(*) FROM library_copies k WHERE k.item_id = i.id) AS copies, COUNT(l.id) AS loans, SUM(l.returned_on IS NULL) AS \`out\`, SUM(l.returned_on IS NULL AND l.due_on < CURDATE()) AS overdue
     FROM library_loans l JOIN library_copies c ON c.id = l.copy_id JOIN library_items i ON i.id = c.item_id WHERE l.issued_on BETWEEN :from AND :to GROUP BY i.id ORDER BY loans DESC, i.title`),
  report('hostel-beds', 'Campus services', 'Hostel beds', 'hostel.hostels.view', [],
    [['hostel', 'Hostel'], ['rooms', 'Rooms', 'number', true], ['beds', 'Beds', 'number', true], ['taken', 'Taken', 'number', true], ['free', 'Free', 'number', true], ['filled', 'Filled', 'percent']],
    { label: 'hostel', value: 'taken', title: 'Beds taken' },
    `SELECT b.name AS hostel, COUNT(DISTINCT r.id) AS rooms, COUNT(d.id) AS beds, COUNT(a.id) AS taken, SUM(d.status = 'available' AND a.id IS NULL) AS free, 100 * COUNT(a.id) / NULLIF(COUNT(d.id), 0) AS filled
     FROM hostel_beds d JOIN rooms r ON r.id = d.room_id JOIN buildings b ON b.id = r.building_id LEFT JOIN hostel_allocations a ON a.bed_id = d.id AND a.to_date IS NULL GROUP BY b.id ORDER BY b.name`),
  report('transport-seats', 'Campus services', 'Transport seats', 'transport.routes.view', ['term'],
    [['code', 'Route'], ['route', 'Name'], ['stops', 'Stops', 'number'], ['fare', 'Fare a term', 'money'], ['riders', 'Riders', 'number', true], ['waiting', 'Waiting', 'number', true]],
    { label: 'code', value: 'riders', title: 'Riders of each route' },
    `SELECT t.code, t.name AS route, (SELECT COUNT(*) FROM transport_stops p WHERE p.route_id = t.id) AS stops, t.fare, COALESCE(SUM(s.status = 'active'), 0) AS riders, COALESCE(SUM(s.status = 'requested'), 0) AS waiting
     FROM transport_routes t LEFT JOIN transport_subscriptions s ON s.route_id = t.id AND s.term_id = :termId WHERE t.status = 'active' GROUP BY t.id ORDER BY t.code`),
];
