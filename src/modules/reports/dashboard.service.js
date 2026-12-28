import { TEACHING } from '../campus/index.js';
import { select, selectOne } from '../../shared/db/query.js';
import { can } from '../identity/index.js';

/** A-001 Dashboard — widgets only for modules the user may view (docs/13 §2). Every number is live from the database. */
export async function getDashboard(access) {
  const widgets = {};
  const attention = [];

  if (can(access, 'academic.programs.view')) {
    widgets.academics = await selectOne(`SELECT
      (SELECT COUNT(*) FROM faculties WHERE status = 'active') AS faculties,
      (SELECT COUNT(*) FROM departments WHERE status = 'active') AS departments,
      (SELECT COUNT(*) FROM programs WHERE status = 'active') AS programs,
      (SELECT COUNT(*) FROM courses) AS courses`, {}, ['faculties', 'departments', 'programs', 'courses']);
    widgets.programsByFaculty = await select(`SELECT f.code, f.name, COUNT(p.id) AS programs FROM faculties f
      LEFT JOIN departments d ON d.faculty_id = f.id LEFT JOIN programs p ON p.department_id = d.id AND p.status = 'active'
      GROUP BY f.id ORDER BY f.sort_order, f.name`, {}, ['programs']);
  }

  if (can(access, 'campus.buildings.view')) {
    widgets.campus = await selectOne(`SELECT
      (SELECT COUNT(*) FROM buildings WHERE status = 'active') AS active_buildings,
      (SELECT COUNT(*) FROM buildings WHERE status = 'planned') AS planned_buildings,
      (SELECT COUNT(*) FROM rooms WHERE status = 'active') AS rooms,
      (SELECT COALESCE(SUM(capacity), 0) FROM rooms WHERE deleted_at IS NULL AND room_type IN ${TEACHING}) AS teaching_seats,
      (SELECT COUNT(*) FROM rooms WHERE status <> 'active') AS rooms_unavailable`, {}, ['activeBuildings', 'plannedBuildings', 'rooms', 'teachingSeats', 'roomsUnavailable']);
    widgets.roomsByType = await select(`SELECT room_type, COUNT(*) AS total, COALESCE(SUM(capacity), 0) AS seats FROM rooms
      WHERE status = 'active' GROUP BY room_type ORDER BY total DESC`, {}, ['total', 'seats']);
  }

  if (can(access, 'admissions.cycles.view')) {
    widgets.openCycle = await selectOne(`SELECT c.code, c.name, c.opens_at, c.closes_at, c.test_date,
        COUNT(acp.id) AS programs, COALESCE(SUM(acp.total_seats), 0) AS seats, DATEDIFF(c.closes_at, NOW()) AS days_left
      FROM admission_cycles c LEFT JOIN admission_cycle_programs acp ON acp.cycle_id = c.id
      WHERE c.status = 'open' GROUP BY c.id ORDER BY c.closes_at LIMIT 1`, {}, ['programs', 'seats', 'daysLeft']);
  }

  if (can(access, 'admissions.leads.view')) {
    widgets.leads = await selectOne(`SELECT COUNT(*) AS total, SUM(status = 'new') AS new_count,
      SUM(created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS this_week,
      SUM(created_at >= DATE_SUB(NOW(), INTERVAL 14 DAY) AND created_at < DATE_SUB(NOW(), INTERVAL 7 DAY)) AS last_week
      FROM admission_leads`, {}, ['total', 'newCount', 'thisWeek', 'lastWeek']);
    widgets.leadsTrend = await select(`SELECT DATE(created_at) AS day, COUNT(*) AS total FROM admission_leads
      WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 13 DAY) GROUP BY DATE(created_at) ORDER BY day`, {}, ['total']);
    widgets.latestLeads = await select(`SELECT l.id, l.name, l.city, l.status, l.created_at, p.short_name AS program FROM admission_leads l
      LEFT JOIN programs p ON p.id = l.program_interest_id ORDER BY l.created_at DESC LIMIT 5`);
    if (widgets.leads.newCount > 0) attention.push({ key: 'leads', label: 'New admission inquiries to follow up', count: widgets.leads.newCount, intent: 'info', module: 'admissions' });
  }

  if (can(access, 'content.contact-messages.view')) {
    widgets.messages = await selectOne(`SELECT COUNT(*) AS total, SUM(status = 'new') AS new_count FROM contact_messages`, {}, ['total', 'newCount']);
    widgets.latestMessages = await select('SELECT id, name, subject, status, created_at FROM contact_messages ORDER BY created_at DESC LIMIT 5');
    if (widgets.messages.newCount > 0) attention.push({ key: 'messages', label: 'Unread contact messages', count: widgets.messages.newCount, intent: 'warning', module: 'content' });
  }

  if (can(access, 'hr.recruitment.view')) {
    widgets.recruitment = await selectOne(`SELECT
      (SELECT COUNT(*) FROM vacancies WHERE status = 'published' AND closes_on >= CURDATE()) AS open_vacancies,
      (SELECT COUNT(*) FROM vacancies WHERE status = 'published' AND closes_on BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)) AS closing_soon,
      (SELECT COUNT(*) FROM candidate_applications) AS applications,
      (SELECT COUNT(*) FROM candidate_applications WHERE stage = 'applied') AS unscreened`, {}, ['openVacancies', 'closingSoon', 'applications', 'unscreened']);
    widgets.latestApplications = await select(`SELECT ca.reference_no, ca.stage, ca.created_at, c.full_name, v.title AS vacancy FROM candidate_applications ca
      JOIN candidates c ON c.id = ca.candidate_id JOIN vacancies v ON v.id = ca.vacancy_id ORDER BY ca.created_at DESC LIMIT 5`);
    if (widgets.recruitment.unscreened > 0) attention.push({ key: 'applications', label: 'Job applications waiting for screening', count: widgets.recruitment.unscreened, intent: 'info', module: 'hr' });
    if (widgets.recruitment.closingSoon > 0) attention.push({ key: 'vacancies', label: 'Vacancies closing within 7 days', count: widgets.recruitment.closingSoon, intent: 'warning', module: 'hr' });
  }

  if (can(access, 'library.catalogue.view')) {
    widgets.library = await selectOne(`SELECT (SELECT COUNT(*) FROM library_items) AS titles, COUNT(*) AS copies, SUM(status = 'available') AS available
      FROM library_copies`, {}, ['titles', 'copies', 'available']);
  }

  if (can(access, 'content.posts.view')) {
    widgets.upcomingEvents = await select(`SELECT slug, title, cover_image_url, event_starts_at, venue_text FROM posts
      WHERE post_type = 'event' AND status = 'published' AND event_starts_at >= NOW() ORDER BY event_starts_at LIMIT 4`);
  }

  if (can(access, 'access.users.view')) {
    widgets.access = await selectOne(`SELECT (SELECT COUNT(*) FROM users WHERE status = 'active') AS users,
      (SELECT COUNT(*) FROM auth_sessions WHERE realm = 'member' AND revoked_at IS NULL AND expires_at > NOW(3)) AS active_sessions,
      (SELECT COUNT(*) FROM roles WHERE status = 'active') AS roles`, {}, ['users', 'activeSessions', 'roles']);
  }

  if (can(access, 'access.audit-logs.view')) {
    widgets.activity = await select(`SELECT a.id, a.action, a.entity_type, a.created_at, u.full_name AS actor FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 6`);
  }

  return { widgets, attention, generatedAt: new Date().toISOString() };
}
