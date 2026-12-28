/**
 * A-984 Production Flow: the whole working process from first setup to degree, station by station.
 * `screens` are feature ids; `entry` is the line the station adds to the student's file (the example student of every form).
 */
const station = (id, phase, title, photo, who, text, screens, label, value) => ({ id, phase, title, photo: `/media/site/${photo}.jpg`, who, text, screens, entry: { label, value } });

export const production = {
  student: { name: 'Ayesha Example', programme: 'BS Computer Science', intake: 'Fall 2027' },
  phases: [{ id: 'once', title: 'Set up once' }, { id: 'intake', title: 'Each intake' }, { id: 'term', title: 'Each term' }, { id: 'end', title: 'At the end' }],
  stations: [
    station('plan', 'once', 'Plan the degree', 'library-hall', 'Academic Coordinator', 'Faculties, programmes and the scheme of study are defined and approved.',
      ['faculties', 'programmes', 'curricula', 'years-terms'], 'Degree', '133 credits in 8 semesters'),
    station('campus', 'once', 'Ready the campus', 'lecture-theatre', 'HR Officer and Facilities Manager', 'Teachers join and get their accounts. Rooms get their seats.',
      ['employees', 'onboarding', 'buildings', 'rooms'], 'Teacher and room', 'Dr Sample, room B-12'),
    station('fees', 'once', 'Set the fees', 'calculator', 'Finance Officer and Finance Manager', 'One person prepares the fee of each programme and another approves it.',
      ['fee-setup', 'scholarships'], 'First term fee', 'PKR 120,000'),
    station('open', 'intake', 'Open admissions', 'dev-workspace', 'Admissions Manager', 'Seats, quotas, the merit formula and the dates are set. Then the cycle opens.',
      ['cycles-seats', 'admissions-setup'], 'Admission cycle', 'FA27, 420 seats'),
    station('apply', 'intake', 'Take applications', 'expo-hall', 'Admissions Officer', 'People apply online or at the counter. Documents and the fee are checked.',
      ['leads', 'applications', 'scrutiny-queue'], 'Application', 'APP-FA27-00012, eligible'),
    station('merit', 'intake', 'Test and rank', 'computer-lab', 'Admissions Officer', 'Applicants sit the test. The merit list puts them in order.',
      ['admission-tests', 'interviews', 'merit-lists'], 'Merit', '86.400, position 1'),
    station('enrol', 'intake', 'Offer and enrol', 'counselling', 'Admissions Officer', 'The offer is accepted and paid. Enrolment creates the student record and the login.',
      ['offers-enrollment', 'all-students', 'id-cards'], 'Registration no.', 'NBU-FA27-000101'),
    station('timetable', 'term', 'Build the timetable', 'seminar-room-modern', 'Academic Coordinator', 'Courses get sections, teachers, rooms and times without a clash.',
      ['course-offerings', 'class-sections', 'timetable'], 'First class', 'CS-101, Monday 09:00'),
    station('collect', 'term', 'Bill and collect', 'ledger', 'Finance Officer', 'The whole term is billed in one run. One person records a payment and another verifies it.',
      ['term-activation', 'vouchers-invoices', 'payments'], 'Fee voucher', 'PKR 120,000 paid'),
    station('teach', 'term', 'Register and teach', 'lecture-chalkboards', 'Registrar and teachers', 'Students register while the window is open. Teachers mark attendance.',
      ['registration-windows', 'enrollments', 'attendance-eligibility'], 'Attendance', '88%, may sit the exam'),
    station('examine', 'term', 'Examine', 'exam-hall', 'Controller of Examinations', 'Papers get dates, seats and invigilators. Results pass the Head of Department, then the Controller.',
      ['date-sheet', 'seating-invigilation', 'results'], 'Result', 'GPA 3.41'),
    station('degree', 'end', 'Confer the degree', 'degree-ceremony', 'Controller of Examinations', 'The audit checks every course and credit, each office clears the student, and the degree is conferred.',
      ['degree-audit', 'clearance', 'convocation', 'transcripts'], 'Degree', 'Conferred, CGPA 3.41'),
  ],
};
