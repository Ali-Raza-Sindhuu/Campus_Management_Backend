import { pakistanToday } from '../../shared/lib/day.js';
import { plural } from '../../shared/lib/plural.js';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/auth.service.js';
import { notify } from '../comms/index.js';
import { inScope } from '../identity/scope.js';

/** Time sub-part of HR — leave and attendance, docs/13 §11.0 rules HR5–HR10. */

const conflict = (message) => new AppError(409, 'VALIDATION_FAILED', message);
const exec = (sql, replacements, transaction) => sequelize.query(sql, { replacements, transaction, type: QueryTypes.UPDATE });
export const LATE_AFTER = '09:15';
export const CASUAL_MAX_DAYS = 5;

const iso = (date) => date.toISOString().slice(0, 10);
const parse = (value) => new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
const isWeekend = (date) => [0, 6].includes(date.getUTCDay());

/** Academic calendar holidays (calendar_events.category = 'holiday') expanded to single dates. */
export async function holidayDates(fromDate, toDate) {
  const rows = await select(`SELECT title, starts_on, COALESCE(ends_on, starts_on) AS ends_on FROM calendar_events
    WHERE category = 'holiday' AND starts_on <= :toDate AND COALESCE(ends_on, starts_on) >= :fromDate`, { fromDate, toDate });
  const map = new Map();
  for (const row of rows) {
    for (let d = parse(row.startsOn); d <= parse(row.endsOn); d.setUTCDate(d.getUTCDate() + 1)) map.set(iso(d), row.title);
  }
  return map;
}

/** HR6 — Monday–Friday dates in range, minus Academic holidays. */
export async function workingDates(fromDate, toDate) {
  const holidays = await holidayDates(fromDate, toDate);
  const dates = [];
  for (let d = parse(fromDate); d <= parse(toDate); d.setUTCDate(d.getUTCDate() + 1)) {
    if (!isWeekend(d) && !holidays.has(iso(d))) dates.push(iso(d));
  }
  return dates;
}

/** HR5 — open the year's balances; a joiner in that year gets entitlement prorated by remaining months. */
export async function ensureLeaveBalances(employeeId, year, transaction = null) {
  const [employee] = await sequelize.query('SELECT joining_date FROM employees WHERE id = :employeeId', { replacements: { employeeId }, transaction, type: QueryTypes.SELECT });
  if (!employee) return;
  const joined = parse(employee.joining_date);
  const months = joined.getUTCFullYear() === Number(year) ? 12 - joined.getUTCMonth() : 12;
  await sequelize.query(`INSERT IGNORE INTO leave_balances (employee_id, leave_type_id, year, entitled_days, used_days)
    SELECT :employeeId, id, :year, ROUND(annual_days * :months / 12 * 2) / 2, 0 FROM leave_types WHERE status = 'active'`,
  { replacements: { employeeId, year, months }, transaction, type: QueryTypes.INSERT });
}

export async function listLeaveRequests(filters = {}, scope = null) {
  return select(`SELECT r.id, r.employee_id, e.employee_no, e.full_name, e.is_faculty, d.name AS department_name, e.department_id,
      r.leave_type_id, l.code AS leave_code, l.name AS leave_type, r.from_date, r.to_date, r.days, r.reason, r.status, r.review_note,
      r.reviewed_at, u.full_name AS reviewer_name, r.version, r.created_at
    FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN departments d ON d.id = e.department_id
    JOIN leave_types l ON l.id = r.leave_type_id LEFT JOIN users u ON u.id = r.reviewed_by
    WHERE (:employeeId IS NULL OR r.employee_id = :employeeId) AND (:status IS NULL OR r.status = :status)
      AND (:departmentId IS NULL OR e.department_id = :departmentId) AND ${inScope(scope, 'e.department_id')}
    ORDER BY FIELD(r.status, 'submitted') DESC, r.from_date DESC`,
  { employeeId: filters.employeeId ?? null, status: filters.status ?? null, departmentId: filters.departmentId ?? null });
}

export async function employeeLeaveBalance(employeeId) {
  await ensureLeaveBalances(employeeId, new Date().getFullYear());
  return select(`SELECT b.leave_type_id, b.year, b.entitled_days, b.used_days, b.entitled_days - b.used_days AS available, l.code, l.name
    FROM leave_balances b JOIN leave_types l ON l.id = b.leave_type_id WHERE b.employee_id = :employeeId AND b.year = YEAR(CURDATE()) ORDER BY l.name`, { employeeId });
}

/** Balances grid (A-708): every current employee × leave type for a year. */
export async function balanceGrid(year, scope = null) {
  const employees = await select(`SELECT id FROM employees WHERE status IN ('onboarding','active','on_leave','suspended') AND ${inScope(scope, 'department_id')}`);
  for (const employee of employees) await ensureLeaveBalances(employee.id, year);
  const [types, rows] = await Promise.all([
    select("SELECT id, code, name, annual_days FROM leave_types WHERE status = 'active' ORDER BY name"),
    select(`SELECT e.id AS employee_id, e.employee_no, e.full_name, d.name AS department_name, b.leave_type_id, b.entitled_days, b.used_days
      FROM employees e JOIN departments d ON d.id = e.department_id JOIN leave_balances b ON b.employee_id = e.id AND b.year = :year
      WHERE e.status IN ('onboarding','active','on_leave','suspended') AND ${inScope(scope, 'e.department_id')} ORDER BY e.full_name`, { year }),
  ]);
  const people = new Map();
  for (const row of rows) {
    if (!people.has(row.employeeId)) people.set(row.employeeId, { employeeId: row.employeeId, employeeNo: row.employeeNo, fullName: row.fullName, departmentName: row.departmentName, balances: {} });
    people.get(row.employeeId).balances[row.leaveTypeId] = { entitled: Number(row.entitledDays), used: Number(row.usedDays) };
  }
  return { year, types, employees: [...people.values()] };
}

async function sectionsMeetingOn(employeeId, dates) {
  if (!dates.length) return [];
  const weekdays = [...new Set(dates.map((d) => ((parse(d).getUTCDay() + 6) % 7) + 1))];
  return select(`SELECT DISTINCT s.id, s.code, c.code AS course_code, c.title AS course_title,
      GROUP_CONCAT(DISTINCT CONCAT(ELT(ts.day_of_week,'Mon','Tue','Wed','Thu','Fri','Sat','Sun'),' ',TIME_FORMAT(ts.start_time,'%H:%i')) ORDER BY ts.day_of_week SEPARATOR ', ') AS meets
    FROM class_sections s JOIN course_offerings o ON o.id = s.course_offering_id JOIN courses c ON c.id = o.course_id
    JOIN terms t ON t.id = o.term_id JOIN timetable_slots ts ON ts.class_section_id = s.id
    WHERE (s.instructor_employee_id = :employeeId OR s.co_instructor_employee_id = :employeeId) AND s.status <> 'cancelled'
      AND ts.day_of_week IN (:weekdays) AND t.starts_on <= :to AND COALESCE(t.classes_end_on, t.ends_on) >= :from
    GROUP BY s.id, s.code, c.code, c.title ORDER BY c.code`, { employeeId, weekdays, from: dates[0], to: dates.at(-1) });
}

/** HR8 — what an approver needs to see before deciding. */
export async function leaveReviewContext(id) {
  const request = await selectOne(`SELECT r.*, e.user_id AS employee_user_id, e.full_name, e.employee_no, e.department_id, e.is_faculty, l.name AS leave_type
    FROM leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types l ON l.id = r.leave_type_id WHERE r.id = :id`, { id });
  if (!request) throw notFound('Leave request not found');
  const from = parse(request.fromDate); from.setUTCDate(from.getUTCDate() - 7);
  const to = parse(request.toDate); to.setUTCDate(to.getUTCDate() + 7);
  const [dates, balances, overlaps] = await Promise.all([
    workingDates(request.fromDate, request.toDate),
    employeeLeaveBalance(request.employeeId),
    select(`SELECT r.id, r.employee_id, e.full_name, r.from_date, r.to_date, r.status, l.code AS leave_code FROM leave_requests r
      JOIN employees e ON e.id = r.employee_id JOIN leave_types l ON l.id = r.leave_type_id
      WHERE e.department_id = :departmentId AND r.status IN ('submitted','approved') AND r.from_date <= :to AND r.to_date >= :from
      ORDER BY r.employee_id = :employeeId DESC, r.from_date`, { departmentId: request.departmentId, employeeId: request.employeeId, from: iso(from), to: iso(to) }),
  ]);
  const sections = request.isFaculty ? await sectionsMeetingOn(request.employeeId, dates) : [];
  const { employeeUserId, ...shown } = request;
  return { request: shown, employeeUserId, window: { from: iso(from), to: iso(to) }, workingDates: dates, balance: balances.find((b) => Number(b.leaveTypeId) === Number(request.leaveTypeId)) ?? null, overlaps, sections };
}

/** HR6, HR7 — `days` is always counted here; any client value is ignored. */
export async function requestLeave(employeeId, input, actor) {
  if (input.toDate < input.fromDate) throw new AppError(422, 'VALIDATION_FAILED', 'End date must be on or after the start date.', [{ path: 'toDate', message: 'End date must be on or after the start date.' }]);
  if (String(input.fromDate).slice(0, 4) !== String(input.toDate).slice(0, 4)) throw new AppError(422, 'VALIDATION_FAILED', 'Split leave that crosses the year end into two requests.', [{ path: 'toDate', message: 'Keep the request within one calendar year.' }]);
  const employee = await selectOne('SELECT id, status, joining_date FROM employees WHERE id = :employeeId', { employeeId });
  if (!employee) throw notFound('Employee not found');
  if (!['onboarding', 'active', 'on_leave'].includes(employee.status)) throw conflict('Only a current employee can request leave.');
  const type = await selectOne("SELECT id, code, name FROM leave_types WHERE id = :leaveTypeId AND status = 'active'", input);
  if (!type) throw new AppError(422, 'VALIDATION_FAILED', 'Choose a leave type.', [{ path: 'leaveTypeId', message: 'Choose a leave type.' }]);
  const dates = await workingDates(input.fromDate, input.toDate);
  if (!dates.length) throw conflict('The selected dates contain no working days (weekends and holidays are not counted).');
  if (type.code === 'CASUAL' && dates.length > CASUAL_MAX_DAYS) throw conflict(`Casual leave is limited to ${CASUAL_MAX_DAYS} working days per request.`);
  const overlap = await selectOne(`SELECT from_date, to_date FROM leave_requests WHERE employee_id = :employeeId AND status IN ('submitted','approved')
    AND from_date <= :toDate AND to_date >= :fromDate LIMIT 1`, { employeeId, ...input });
  if (overlap) throw conflict(`These dates overlap another leave request (${overlap.fromDate} to ${overlap.toDate}).`);
  const year = Number(String(input.fromDate).slice(0, 4));
  const id = await sequelize.transaction(async (transaction) => {
    await ensureLeaveBalances(employeeId, year, transaction);
    const [balance] = await sequelize.query('SELECT entitled_days - used_days AS available FROM leave_balances WHERE employee_id = :employeeId AND leave_type_id = :leaveTypeId AND year = :year FOR UPDATE',
      { replacements: { employeeId, leaveTypeId: type.id, year }, transaction, type: QueryTypes.SELECT });
    if (!balance || Number(balance.available) < dates.length) throw conflict(`Only ${Number(balance?.available ?? 0)} ${plural(type.name.toLowerCase(), 'day')} are available; this request needs ${dates.length}.`);
    const [newId] = await sequelize.query(`INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, days, reason, status)
      VALUES (:employeeId, :leaveTypeId, :fromDate, :toDate, :days, :reason, 'submitted')`,
    { replacements: { employeeId, leaveTypeId: type.id, fromDate: input.fromDate, toDate: input.toDate, days: dates.length, reason: input.reason }, transaction, type: QueryTypes.INSERT });
    return newId;
  });
  await audit({ userId: actor.userId, action: 'create', entityType: 'leave_request', entityId: id, after: { ...input, days: dates.length }, context: actor.context });
  return selectOne('SELECT * FROM leave_requests WHERE id = :id', { id });
}

/** HR9 — approval moves balance and register together; rejection needs a note. */
export async function reviewLeave(id, decision, note, actor) {
  const request = await selectOne('SELECT r.*, e.user_id AS employee_user_id FROM leave_requests r JOIN employees e ON e.id = r.employee_id WHERE r.id = :id', { id });
  if (!request) throw notFound('Leave request not found');
  if (request.employeeUserId && Number(request.employeeUserId) === Number(actor.userId)) throw new AppError(403, 'SELF_APPROVAL', 'This is your own leave, so someone else must decide it (RS8).');
  if (request.status !== 'submitted') throw conflict('This leave request has already been decided.');
  if (decision === 'rejected' && !note?.trim()) throw new AppError(422, 'VALIDATION_FAILED', 'Give a reason for rejecting.', [{ path: 'note', message: 'Give a reason for rejecting.' }]);
  const dates = await workingDates(request.fromDate, request.toDate);
  await sequelize.transaction(async (transaction) => {
    const [, affected] = await sequelize.query("UPDATE leave_requests SET status = :decision, reviewed_by = :userId, reviewed_at = NOW(3), review_note = :note, version = version + 1 WHERE id = :id AND status = 'submitted'",
      { replacements: { decision, userId: actor.userId, note: note ?? null, id }, transaction, type: QueryTypes.UPDATE });
    if (!affected) throw conflict('This leave request has already been decided.');
    await notify(request.employeeUserId, { portal: 'teacher', category: 'leave', title: `Your leave was ${decision}`, body: note, link: '/teacher/leave' }, transaction);
    if (decision !== 'approved') return;
    const [balance] = await sequelize.query('SELECT entitled_days - used_days AS available FROM leave_balances WHERE employee_id = :employeeId AND leave_type_id = :leaveTypeId AND year = YEAR(:fromDate) FOR UPDATE',
      { replacements: request, transaction, type: QueryTypes.SELECT });
    if (!balance || Number(balance.available) < Number(request.days)) throw conflict('The balance no longer covers this request.');
    await exec('UPDATE leave_balances SET used_days = used_days + :days WHERE employee_id = :employeeId AND leave_type_id = :leaveTypeId AND year = YEAR(:fromDate)', request, transaction);
    for (const date of dates) {
      await sequelize.query(`INSERT INTO staff_attendance (employee_id, attendance_date, source, status, note, recorded_by) VALUES (:employeeId, :date, 'manual', 'on_leave', :note, :userId)
        ON DUPLICATE KEY UPDATE status = 'on_leave', check_in = NULL, check_out = NULL, note = VALUES(note), recorded_by = VALUES(recorded_by)`,
      { replacements: { employeeId: request.employeeId, date, note: `Leave request #${id}`, userId: actor.userId }, transaction, type: QueryTypes.INSERT });
    }
    await exec("UPDATE employees SET status = 'on_leave' WHERE id = :employeeId AND status = 'active' AND CURDATE() BETWEEN :fromDate AND :toDate", request, transaction);
  });
  await audit({ userId: actor.userId, action: decision, entityType: 'leave_request', entityId: id, after: { note }, context: actor.context });
  return selectOne('SELECT * FROM leave_requests WHERE id = :id', { id });
}

/** HR9 — cancel before the leave starts: a pending request simply closes; an approved one gives the days back. */
export async function cancelLeave(id, actor) {
  const request = await selectOne('SELECT * FROM leave_requests WHERE id = :id', { id });
  if (!request) throw notFound('Leave request not found');
  if (!['submitted', 'approved'].includes(request.status)) throw conflict('Only a pending or approved request can be cancelled.');
  const today = pakistanToday();
  if (request.status === 'approved' && String(request.fromDate).slice(0, 10) <= today) throw conflict('Leave that has started cannot be cancelled; record the return in attendance instead.');
  await sequelize.transaction(async (transaction) => {
    await exec("UPDATE leave_requests SET status = 'cancelled', version = version + 1 WHERE id = :id", { id }, transaction);
    if (request.status !== 'approved') return;
    await exec('UPDATE leave_balances SET used_days = GREATEST(0, used_days - :days) WHERE employee_id = :employeeId AND leave_type_id = :leaveTypeId AND year = YEAR(:fromDate)', request, transaction);
    await exec("DELETE FROM staff_attendance WHERE employee_id = :employeeId AND status = 'on_leave' AND attendance_date BETWEEN :fromDate AND :toDate", request, transaction);
  });
  await audit({ userId: actor.userId, action: 'cancel', entityType: 'leave_request', entityId: id, before: { status: request.status }, after: { status: 'cancelled' }, context: actor.context });
  return selectOne('SELECT * FROM leave_requests WHERE id = :id', { id });
}

/** A-709 month register: employee × day with weekends/holidays and late counts. */
export async function attendanceRegister({ month, departmentId }) {
  const first = `${month}-01`;
  const end = parse(first); end.setUTCMonth(end.getUTCMonth() + 1); end.setUTCDate(0);
  const last = iso(end);
  const holidays = await holidayDates(first, last);
  const days = [];
  for (let d = parse(first); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = iso(d);
    days.push({ date, day: d.getUTCDate(), weekday: d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }), weekend: isWeekend(d), holiday: holidays.get(date) ?? null });
  }
  const [employees, rows] = await Promise.all([
    select(`SELECT e.id, e.employee_no, e.full_name, e.joining_date, d.name AS department_name FROM employees e JOIN departments d ON d.id = e.department_id
      WHERE e.status IN ('onboarding','active','on_leave','suspended') AND e.joining_date <= :last AND (:departmentId IS NULL OR e.department_id = :departmentId)
      ORDER BY d.name, e.full_name`, { last, departmentId: departmentId ?? null }),
    select(`SELECT a.employee_id, a.attendance_date, a.status, a.check_in, a.check_out, a.note FROM staff_attendance a
      WHERE a.attendance_date BETWEEN :first AND :last`, { first, last }),
  ]);
  const byEmployee = new Map();
  for (const row of rows) {
    if (!byEmployee.has(row.employeeId)) byEmployee.set(row.employeeId, {});
    byEmployee.get(row.employeeId)[String(row.attendanceDate).slice(0, 10)] = { status: row.status, checkIn: row.checkIn, checkOut: row.checkOut, note: row.note };
  }
  return {
    month, days,
    employees: employees.map((e) => {
      const cells = byEmployee.get(e.id) ?? {};
      const values = Object.values(cells);
      return {
        ...e, cells,
        summary: { present: values.filter((c) => c.status === 'present').length, late: values.filter((c) => c.status === 'late').length,
          absent: values.filter((c) => c.status === 'absent').length, onLeave: values.filter((c) => c.status === 'on_leave').length },
      };
    }),
  };
}

/** HR10 — one row per employee-day, working days only, never `present` over approved leave. */
export async function recordAttendance(input, actor) {
  const employee = await selectOne(`SELECT e.id, e.joining_date, e.status, (SELECT s.last_working_day FROM separations s WHERE s.employee_id = e.id AND s.status = 'completed' ORDER BY s.id DESC LIMIT 1) AS left_on
    FROM employees e WHERE e.id = :employeeId`, input);
  if (!employee) throw notFound('Employee not found');
  if (input.date < String(employee.joiningDate).slice(0, 10)) throw conflict('This date is before the employee joined.');
  if (employee.leftOn && input.date > String(employee.leftOn).slice(0, 10)) throw conflict('This date is after the employee left.');
  if (input.date > pakistanToday()) throw conflict('Attendance cannot be marked for a future date.');
  const working = await workingDates(input.date, input.date);
  if (!working.length) throw conflict('This is a weekend or a holiday on the Academic calendar.');
  const leave = await selectOne("SELECT id FROM leave_requests WHERE employee_id = :employeeId AND status = 'approved' AND :date BETWEEN from_date AND to_date", input);
  if (leave && input.status !== 'on_leave') throw conflict('The employee is on approved leave that day. Cancel the leave first.');
  if (!leave && input.status === 'on_leave') throw conflict('Mark "On leave" by approving a leave request.');
  let status = input.status;
  if (status === 'present' && input.checkIn && input.checkIn.slice(0, 5) > LATE_AFTER) status = 'late';
  await sequelize.query(`INSERT INTO staff_attendance (employee_id, attendance_date, check_in, check_out, source, status, note, recorded_by)
    VALUES (:employeeId, :date, :checkIn, :checkOut, :source, :status, :note, :userId)
    ON DUPLICATE KEY UPDATE check_in = VALUES(check_in), check_out = VALUES(check_out), source = VALUES(source), status = VALUES(status), note = VALUES(note), recorded_by = VALUES(recorded_by)`,
  { replacements: { ...input, status, checkIn: input.checkIn ?? null, checkOut: input.checkOut ?? null, source: input.source ?? 'manual', note: input.note ?? null, userId: actor.userId }, type: QueryTypes.INSERT });
  await audit({ userId: actor.userId, action: 'record', entityType: 'staff_attendance', entityId: `${input.employeeId}:${input.date}`, after: { ...input, status }, context: actor.context });
  return { employeeId: input.employeeId, date: input.date, status };
}

/** Mark every current employee without a record present for one working day (leave rows stay). */
export async function markDayPresent(date, departmentId, actor) {
  if (date > pakistanToday()) throw conflict('Attendance cannot be marked for a future date.');
  if (!(await workingDates(date, date)).length) throw conflict('This is a weekend or a holiday on the Academic calendar.');
  const [, affected] = await sequelize.query(`INSERT INTO staff_attendance (employee_id, attendance_date, check_in, source, status, recorded_by)
    SELECT e.id, :date, '09:00:00', 'manual', 'present', :userId FROM employees e
    WHERE e.status IN ('active','on_leave') AND e.joining_date <= :date AND (:departmentId IS NULL OR e.department_id = :departmentId)
      AND NOT EXISTS (SELECT 1 FROM staff_attendance a WHERE a.employee_id = e.id AND a.attendance_date = :date)
      AND NOT EXISTS (SELECT 1 FROM leave_requests r WHERE r.employee_id = e.id AND r.status = 'approved' AND :date BETWEEN r.from_date AND r.to_date)`,
  { replacements: { date, departmentId: departmentId ?? null, userId: actor.userId }, type: QueryTypes.INSERT });
  await audit({ userId: actor.userId, action: 'mark_day_present', entityType: 'staff_attendance', entityId: date, after: { departmentId, count: affected }, context: actor.context });
  return { date, marked: Number(affected ?? 0) };
}
