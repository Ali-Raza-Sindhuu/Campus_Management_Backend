import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

// Dashboard rows are aggregate SQL projections from several legacy tables.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const many = async <T extends Row>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT });
const one = async <T extends Row>(sql: string, replacements: Record<string, unknown> = {}): Promise<T> => (await many<T>(sql, replacements))[0] ?? {} as T;

export async function dashboard(): Promise<Row> {
  const current = '(SELECT id FROM semesters WHERE is_current = 1 LIMIT 1)';
  const [summary, enrollmentByFaculty, registrationProgress, seatByDepartment, grades, intake, actions, calendar, alerts, activity] = await Promise.all([
    one<Row>(`SELECT (SELECT COUNT(*) FROM student_admission_records WHERE status='ACTIVE') active_students,
      (SELECT COUNT(*) FROM programs WHERE is_active = 1) active_programs, (SELECT COUNT(*) FROM course_offerings WHERE semester_id = ${current} AND status IN ('OPEN','CLOSED','COMPLETED')) offerings_this_term,
      (SELECT COUNT(*) FROM course_offering_sections s JOIN course_offerings o ON o.id=s.offering_id WHERE o.semester_id = ${current} AND s.status <> 'CANCELLED') sections_this_term,
      (SELECT COALESCE(ROUND(100 * SUM(enrolled_count) / NULLIF(SUM(capacity),0),2),0) FROM course_offering_sections s JOIN course_offerings o ON o.id=s.offering_id WHERE o.semester_id = ${current} AND s.status <> 'CANCELLED') seat_utilization_percent,
      (SELECT COUNT(*) FROM academic_add_drop_requests WHERE status IN ('PENDING_ADVISOR','ADVISOR_APPROVED','APPROVED')) + (SELECT COUNT(*) FROM academic_advisor_approvals WHERE status='PENDING') + (SELECT COUNT(*) FROM academic_result_records WHERE status IN ('SUBMITTED')) pending_approvals`),
    many<Row>(`SELECT au.name faculty, COUNT(DISTINCT r.student_user_id) enrolled_students FROM student_course_registrations r JOIN semesters s ON s.id=r.semester_id JOIN courses c ON c.id=r.course_id LEFT JOIN departments d ON d.id=c.department_id LEFT JOIN academic_units au ON au.id=d.academic_unit_id WHERE s.id=${current} AND r.status IN ('REGISTERED','COMPLETED','FAILED') GROUP BY au.id, au.name ORDER BY enrolled_students DESC`),
    many<Row>(`SELECT DATE(r.registered_at) registration_date, COUNT(*) registrations FROM student_course_registrations r WHERE r.semester_id=${current} AND r.status IN ('REGISTERED','COMPLETED','FAILED') GROUP BY DATE(r.registered_at) ORDER BY registration_date`),
    many<Row>(`SELECT d.name department, COALESCE(SUM(sec.enrolled_count),0) enrolled, COALESCE(SUM(sec.capacity),0) capacity, COALESCE(ROUND(100*SUM(sec.enrolled_count)/NULLIF(SUM(sec.capacity),0),2),0) utilization_percent FROM course_offering_sections sec JOIN course_offerings o ON o.id=sec.offering_id JOIN courses c ON c.id=o.course_id LEFT JOIN departments d ON d.id=c.department_id WHERE o.semester_id=${current} AND sec.status <> 'CANCELLED' GROUP BY d.id,d.name ORDER BY utilization_percent DESC`),
    many<Row>(`SELECT letter_grade, COUNT(*) grade_count FROM academic_result_records WHERE status='PUBLISHED' AND semester_id=(SELECT semester_id FROM academic_result_records WHERE status='PUBLISHED' ORDER BY published_at DESC LIMIT 1) GROUP BY letter_grade ORDER BY letter_grade`),
    many<Row>(`SELECT p.name program, s.name intake_term,
      COALESCE((SELECT SUM(seat_row.available_seats)
        FROM program_admission_sessions seat_row
        WHERE seat_row.program_id=apo.program_id
          AND seat_row.admission_session_id=COALESCE(apo.admission_session_id,
            (SELECT MIN(cycle.id) FROM admission_sessions cycle
             WHERE cycle.intake_semester_id=apo.intake_semester_id HAVING COUNT(*)=1))),0) intake_seats,
      COUNT(a.id) applications FROM academic_program_offerings apo
      JOIN programs p ON p.id=apo.program_id JOIN semesters s ON s.id=apo.intake_semester_id
      LEFT JOIN program_admission_sessions pas ON pas.program_id=p.id AND pas.admission_session_id=COALESCE(apo.admission_session_id,
        (SELECT MIN(cycle.id) FROM admission_sessions cycle
         WHERE cycle.intake_semester_id=apo.intake_semester_id HAVING COUNT(*)=1))
      LEFT JOIN admission_applications a ON a.program_admission_session_id=pas.id
      GROUP BY apo.id,p.name,s.name,apo.seats ORDER BY s.start_date DESC`),
    one<Row>(`SELECT (SELECT COUNT(*) FROM academic_add_drop_requests WHERE status IN ('PENDING_ADVISOR','ADVISOR_APPROVED','APPROVED')) add_drop_pending, (SELECT COUNT(*) FROM academic_advisor_approvals WHERE status='PENDING') advisor_pending, (SELECT COUNT(*) FROM academic_result_records WHERE status='SUBMITTED') results_pending, (SELECT COUNT(*) FROM academic_program_offerings WHERE status IN ('ACADEMIC_REVIEW','MARKETING_REVIEW')) publishing_pending`),
    many<Row>(`SELECT title, event_type, starts_at, ends_at FROM academic_calendar_events WHERE semester_id=${current} AND starts_at >= NOW() ORDER BY starts_at LIMIT 20`),
    Promise.all([
      one<Row>(`SELECT COUNT(*) count FROM course_offering_sections s JOIN course_offerings o ON o.id=s.offering_id WHERE o.semester_id=${current} AND s.enrolled_count>s.capacity`),
      many<Row>(`SELECT o.id offering_id, s.section_code FROM course_offerings o JOIN course_offering_sections s ON s.offering_id=o.id LEFT JOIN section_instructors si ON si.section_id=s.id AND si.status IN ('PLANNED','CONFIRMED') WHERE o.semester_id=${current} AND s.status<>'CANCELLED' GROUP BY o.id,s.id,s.section_code HAVING COUNT(si.id)=0`),
      many<Row>(`SELECT a.id first_slot_id,b.id second_slot_id,a.room_id,a.section_instructor_id,b.section_instructor_id first_instructor_id,b.section_instructor_id second_instructor_id,a.cohort_section_id,a.day_of_week,a.start_time,a.end_time FROM academic_timetable_slots a JOIN academic_timetable_slots b ON b.id>a.id AND b.semester_id=a.semester_id AND b.day_of_week=a.day_of_week AND b.status<>'CANCELLED' AND a.status<>'CANCELLED' AND a.start_time<b.end_time AND b.start_time<a.end_time AND (a.room_id=b.room_id OR a.section_instructor_id=b.section_instructor_id OR (a.cohort_section_id IS NOT NULL AND a.cohort_section_id=b.cohort_section_id)) WHERE a.semester_id=${current}`),
      many<Row>(`SELECT id,term_id,closes_at FROM academic_registration_windows WHERE status='OPEN' AND term_id=${current} AND closes_at BETWEEN NOW() AND DATE_ADD(NOW(),INTERVAL 48 HOUR)`),
    ]),
    many<Row>('SELECT action, entity_type, entity_id, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 25'),
  ]);
  return { summary, enrollmentByFaculty, registrationProgress, seatUtilizationByDepartment: seatByDepartment, gradeDistributionLastPublishedTerm: grades, programIntakeVersusApplications: intake, actionQueue: actions, upcomingCalendarDates: calendar, alerts: { sectionsOverCapacity: alerts[0], offeringsWithoutInstructor: alerts[1], timetableClashes: alerts[2], registrationWindowsClosingWithin48Hours: alerts[3] }, recentActivity: activity };
}
