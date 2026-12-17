import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

/*
 * A-201 Faculties and A-202 Departments — admin side of the academic structure (docs/13 §4, docs/02 M04).
 * Soft delete, optimistic locking on `version`, every change audited with before/after values.
 */

const duplicate = (message) => new AppError(409, 'DUPLICATE', message, [{ path: 'code', message }]);
const inUse = (message) => new AppError(409, 'IN_USE', message);
const versionConflict = () => new AppError(409, 'VERSION_CONFLICT', 'Someone else changed this record. Reload to see the latest version.');
const invalidField = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);

const FACULTY_COLUMNS = {
  code: 'code', name: 'name', deanName: 'dean_name', deanTitle: 'dean_title', summary: 'summary', description: 'description',
  heroImageUrl: 'hero_image_url', officeRoomId: 'office_room_id', isPublic: 'is_public', sortOrder: 'sort_order',
};
const DEPARTMENT_COLUMNS = {
  code: 'code', name: 'name', facultyId: 'faculty_id', hodName: 'hod_name', email: 'email', phone: 'phone', summary: 'summary',
  description: 'description', heroImageUrl: 'hero_image_url', officeRoomId: 'office_room_id', isPublic: 'is_public',
};

export const FACULTY_SORTS = { order: 'f.sort_order', code: 'f.code', name: 'f.name', departments: 'department_count', programs: 'program_count', updated: 'f.updated_at' };
export const DEPARTMENT_SORTS = { code: 'd.code', name: 'd.name', faculty: 'f.name', programs: 'program_count', courses: 'course_count', updated: 'd.updated_at' };

const dbValue = (value) => (typeof value === 'boolean' ? Number(value) : value);
const pick = (object, keys) => Object.fromEntries(keys.filter((key) => key in object).map((key) => [key, object[key]]));

async function assertCodeFree(table, code, exceptId) {
  const row = await selectOne(`SELECT id, deleted_at FROM ${table} WHERE code = :code ${exceptId ? 'AND id <> :exceptId' : ''}`, { code, exceptId });
  if (row) throw duplicate(row.deletedAt ? `Code ${code} belonged to a deleted record and cannot be reused` : `Code ${code} is already used`);
}

async function assertRoom(roomId) {
  if (roomId === null || roomId === undefined) return;
  if (!await selectOne('SELECT id FROM rooms WHERE id = :roomId AND deleted_at IS NULL', { roomId })) throw invalidField('officeRoomId', 'Choose an existing room');
}

/** Rule R2: a new or moved department goes under an existing, active faculty. */
async function assertFaculty(facultyId) {
  if (facultyId === undefined) return;
  const faculty = await selectOne('SELECT id, code, status FROM faculties WHERE id = :facultyId AND deleted_at IS NULL', { facultyId });
  if (!faculty) throw invalidField('facultyId', 'Choose an existing faculty');
  if (faculty.status !== 'active') throw invalidField('facultyId', `${faculty.code} is inactive. Activate it first or choose another faculty.`);
}

const invalidState = (message) => new AppError(409, 'INVALID_STATE', message);
const codes = (rows) => rows.map((row) => row.code).join(', ');

/**
 * Rule R8 — status flows down the tree: a parent cannot be switched off while active children hang under it,
 * and a child cannot be switched on under an inactive parent.
 */
async function assertStatusChange(table, id, status) {
  const { code: own } = await selectOne(`SELECT code FROM ${table} WHERE id = :id`, { id });
  if (table === 'faculties' && status === 'inactive') {
    const active = await select("SELECT code FROM departments WHERE faculty_id = :id AND status = 'active' AND deleted_at IS NULL ORDER BY code", { id });
    if (active.length) throw invalidState(`${own} still has active department${active.length === 1 ? '' : 's'}: ${codes(active)}. Deactivate them first.`);
  }
  if (table === 'departments' && status === 'inactive') {
    const live = await select("SELECT code FROM programs WHERE department_id = :id AND status = 'active' AND deleted_at IS NULL ORDER BY code", { id });
    if (live.length) throw invalidState(`${own} still runs active programme${live.length === 1 ? '' : 's'}: ${codes(live)}. Suspend or discontinue them first.`);
  }
  if (table === 'departments' && status === 'active') {
    const parent = await selectOne('SELECT f.code, f.status FROM departments d JOIN faculties f ON f.id = d.faculty_id WHERE d.id = :id', { id });
    if (parent && parent.status !== 'active') throw invalidState(`${own} belongs to ${parent.code}, which is inactive. Activate the faculty first.`);
  }
}

/** UPDATE … WHERE version matches; 409 VERSION_CONFLICT when someone saved first, 404 when gone. */
async function updateVersioned(table, columns, id, version, changes) {
  const keys = Object.keys(changes).filter((key) => key in columns);
  const sets = [...keys.map((key) => `\`${columns[key]}\` = :${key}`), 'version = version + 1'];
  const replacements = { ...Object.fromEntries(keys.map((key) => [key, dbValue(changes[key])])), id, version };
  const affected = await sequelize.query(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = :id AND version = :version AND deleted_at IS NULL`,
    { replacements, type: QueryTypes.BULKUPDATE });
  if (!affected) {
    const exists = await selectOne(`SELECT id FROM ${table} WHERE id = :id AND deleted_at IS NULL`, { id });
    throw exists ? versionConflict() : notFound();
  }
}

async function setStatus(table, entityType, id, status, actor) {
  const row = await selectOne(`SELECT id, status FROM ${table} WHERE id = :id AND deleted_at IS NULL`, { id });
  if (!row) throw notFound();
  if (row.status === status) return;
  await assertStatusChange(table, id, status);
  await sequelize.query(`UPDATE ${table} SET status = :status, version = version + 1 WHERE id = :id`, { replacements: { id, status }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: status === 'active' ? 'activate' : 'deactivate', entityType, entityId: id, before: { status: row.status }, after: { status }, context: actor.context });
}

async function softDelete(table, entityType, id, actor, snapshot) {
  await sequelize.query(`UPDATE ${table} SET deleted_at = NOW(3), version = version + 1 WHERE id = :id AND deleted_at IS NULL`, { replacements: { id }, type: QueryTypes.BULKUPDATE });
  await audit({ userId: actor.userId, action: 'delete', entityType, entityId: id, before: snapshot, context: actor.context });
}

const where = (clauses) => (clauses.length ? `WHERE ${clauses.join(' AND ')}` : '');

/* ------------------------------ Faculties ------------------------------ */

const facultyCounts = `
  (SELECT COUNT(*) FROM departments d WHERE d.faculty_id = f.id AND d.deleted_at IS NULL) AS department_count,
  (SELECT COUNT(*) FROM programs p JOIN departments d ON d.id = p.department_id WHERE d.faculty_id = f.id AND d.deleted_at IS NULL AND p.deleted_at IS NULL) AS program_count,
  (SELECT COUNT(*) FROM courses c JOIN departments d ON d.id = c.department_id WHERE d.faculty_id = f.id AND d.deleted_at IS NULL AND c.deleted_at IS NULL) AS course_count`;
const countKeys = ['departmentCount', 'programCount', 'courseCount', 'roomCount'];

export async function listFaculties({ search, filters, orderBy, limit, offset }) {
  const clauses = ['f.deleted_at IS NULL'];
  if (search) clauses.push('(f.code LIKE :search OR f.name LIKE :search OR f.dean_name LIKE :search)');
  if (filters.status) clauses.push('f.status = :status');
  const replacements = { search: `%${search}%`, status: filters.status, limit, offset };
  const rows = await select(`SELECT f.id, f.code, f.name, f.dean_name, f.dean_title, f.summary, f.is_public, f.status, f.sort_order, f.version, f.updated_at,
      r.code AS office_room_code, ${facultyCounts}
    FROM faculties f LEFT JOIN rooms r ON r.id = f.office_room_id
    ${where(clauses)} ORDER BY ${orderBy}, f.id LIMIT :limit OFFSET :offset`, replacements, countKeys);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM faculties f ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

export async function getFaculty(id) {
  const faculty = await selectOne(`SELECT f.id, f.code, f.name, f.dean_name, f.dean_title, f.summary, f.description, f.hero_image_url, f.office_room_id,
      f.is_public, f.status, f.sort_order, f.version, f.created_at, f.updated_at,
      CONCAT(r.code, COALESCE(CONCAT(' · ', r.name), ''), ' · ', b.name) AS office_room_label, ${facultyCounts}
    FROM faculties f LEFT JOIN rooms r ON r.id = f.office_room_id LEFT JOIN buildings b ON b.id = r.building_id
    WHERE f.id = :id AND f.deleted_at IS NULL`, { id }, countKeys);
  if (!faculty) throw notFound('Faculty not found');
  faculty.departments = await select(`SELECT d.id, d.code, d.name, d.hod_name, d.status,
      (SELECT COUNT(*) FROM programs p WHERE p.department_id = d.id AND p.deleted_at IS NULL) AS program_count
    FROM departments d WHERE d.faculty_id = :id AND d.deleted_at IS NULL ORDER BY d.name`, { id }, ['programCount']);
  return faculty;
}

export async function createFaculty(input, actor) {
  await assertCodeFree('faculties', input.code);
  await assertRoom(input.officeRoomId);
  const row = Object.fromEntries(Object.keys(FACULTY_COLUMNS).filter((key) => input[key] !== undefined).map((key) => [key, dbValue(input[key])]));
  const id = await insertRow('faculties', { ...row, status: 'active' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'faculty', entityId: id, after: input, context: actor.context });
  return getFaculty(id);
}

export async function updateFaculty(id, { version, ...changes }, actor) {
  const before = await getFaculty(id);
  if (changes.code && changes.code !== before.code) await assertCodeFree('faculties', changes.code, id);
  await assertRoom(changes.officeRoomId);
  await updateVersioned('faculties', FACULTY_COLUMNS, id, version, changes);
  const keys = Object.keys(changes).filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(changes[key] ?? null));
  if (keys.length) await audit({ userId: actor.userId, action: 'update', entityType: 'faculty', entityId: id, before: pick(before, keys), after: pick(changes, keys), context: actor.context });
  return getFaculty(id);
}

export async function setFacultyStatus(id, status, actor) {
  await setStatus('faculties', 'faculty', id, status, actor);
  return getFaculty(id);
}

export async function deleteFaculty(id, actor) {
  const faculty = await getFaculty(id);
  if (faculty.departmentCount > 0) throw inUse(`Cannot delete: ${faculty.departmentCount} department${faculty.departmentCount === 1 ? '' : 's'} belong to ${faculty.code}. Move or delete them first, or deactivate the faculty.`);
  await softDelete('faculties', 'faculty', id, actor, pick(faculty, ['code', 'name', 'status']));
}

export const facultyLookup = () => select('SELECT id, code, name AS label, status FROM faculties WHERE deleted_at IS NULL ORDER BY sort_order, name');

/* ----------------------------- Departments ----------------------------- */

const departmentCounts = `
  (SELECT COUNT(*) FROM programs p WHERE p.department_id = d.id AND p.deleted_at IS NULL) AS program_count,
  (SELECT COUNT(*) FROM courses c WHERE c.department_id = d.id AND c.deleted_at IS NULL) AS course_count,
  (SELECT COUNT(*) FROM rooms r WHERE r.owner_department_id = d.id AND r.deleted_at IS NULL) AS room_count`;

export async function listDepartments({ search, filters, orderBy, limit, offset }) {
  const clauses = ['d.deleted_at IS NULL'];
  if (search) clauses.push('(d.code LIKE :search OR d.name LIKE :search OR d.hod_name LIKE :search)');
  if (filters.status) clauses.push('d.status = :status');
  if (filters.facultyId) clauses.push('d.faculty_id = :facultyId');
  if (filters.faculty) clauses.push('f.code = :faculty');
  const replacements = { search: `%${search}%`, status: filters.status, facultyId: filters.facultyId, faculty: filters.faculty, limit, offset };
  const rows = await select(`SELECT d.id, d.code, d.name, d.hod_name, d.email, d.is_public, d.status, d.version, d.updated_at,
      f.id AS faculty_id, f.code AS faculty_code, f.name AS faculty_name, f.status AS faculty_status, r.code AS office_room_code, ${departmentCounts}
    FROM departments d JOIN faculties f ON f.id = d.faculty_id LEFT JOIN rooms r ON r.id = d.office_room_id
    ${where(clauses)} ORDER BY ${orderBy}, d.id LIMIT :limit OFFSET :offset`, replacements, countKeys);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM departments d JOIN faculties f ON f.id = d.faculty_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

/** Department by numeric id or by code (detail URLs use the code). */
export async function getDepartment(idOrCode) {
  const byId = /^\d+$/.test(String(idOrCode));
  const department = await selectOne(`SELECT d.id, d.code, d.name, d.hod_name, d.email, d.phone, d.summary, d.description, d.hero_image_url, d.office_room_id,
      d.is_public, d.status, d.version, d.created_at, d.updated_at,
      f.id AS faculty_id, f.code AS faculty_code, f.name AS faculty_name, f.status AS faculty_status,
      CONCAT(r.code, COALESCE(CONCAT(' · ', r.name), ''), ' · ', b.name) AS office_room_label, ${departmentCounts}
    FROM departments d JOIN faculties f ON f.id = d.faculty_id
    LEFT JOIN rooms r ON r.id = d.office_room_id LEFT JOIN buildings b ON b.id = r.building_id
    WHERE ${byId ? 'd.id = :key' : 'd.code = :key'} AND d.deleted_at IS NULL`, { key: byId ? Number(idOrCode) : String(idOrCode).toUpperCase() }, countKeys);
  if (!department) throw notFound('Department not found');
  return department;
}

/** Department with the related lists for the detail page tabs (A-202d). */
export async function getDepartmentDetail(idOrCode) {
  const department = await getDepartment(idOrCode);
  const { id } = department;
  const [programs, courses, rooms] = await Promise.all([
    select(`SELECT p.id, p.code, p.name, p.short_name, l.name AS level_name, p.duration_years, p.total_credit_hours, p.mode, p.status, p.is_public,
        (SELECT c.code FROM curricula c WHERE c.program_id = p.id AND c.status = 'active' ORDER BY c.effective_from_batch_year DESC LIMIT 1) AS active_curriculum
      FROM programs p JOIN degree_levels l ON l.id = p.degree_level_id WHERE p.department_id = :id AND p.deleted_at IS NULL ORDER BY l.sort_order, p.name`,
    { id }, ['durationYears']),
    select(`SELECT c.id, c.code, c.title, c.credit_hours_theory, c.credit_hours_lab, c.course_type, c.status,
        (SELECT COUNT(*) FROM curriculum_courses cc WHERE cc.course_id = c.id) AS curricula_count
      FROM courses c WHERE c.department_id = :id AND c.deleted_at IS NULL ORDER BY c.code`, { id }, ['curriculaCount']),
    select(`SELECT r.id, r.code, r.name, r.room_type, r.capacity, r.status, b.name AS building_name, fl.name AS floor_name
      FROM rooms r JOIN buildings b ON b.id = r.building_id LEFT JOIN floors fl ON fl.id = r.floor_id
      WHERE r.owner_department_id = :id AND r.deleted_at IS NULL ORDER BY r.code`, { id }),
  ]);
  return { ...department, programs, courses, rooms };
}

export async function createDepartment(input, actor) {
  await assertCodeFree('departments', input.code);
  await assertFaculty(input.facultyId);
  await assertRoom(input.officeRoomId);
  const row = Object.fromEntries(Object.keys(DEPARTMENT_COLUMNS).filter((key) => input[key] !== undefined).map((key) => [key, dbValue(input[key])]));
  const id = await insertRow('departments', { ...row, status: 'active' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'department', entityId: id, after: input, context: actor.context });
  return getDepartment(id);
}

export async function updateDepartment(id, { version, ...changes }, actor) {
  const before = await getDepartment(id);
  if (changes.code && changes.code !== before.code) await assertCodeFree('departments', changes.code, id);
  if (changes.facultyId !== undefined && changes.facultyId !== before.facultyId) await assertFaculty(changes.facultyId);
  await assertRoom(changes.officeRoomId);
  await updateVersioned('departments', DEPARTMENT_COLUMNS, id, version, changes);
  const keys = Object.keys(changes).filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(changes[key] ?? null));
  if (keys.length) await audit({ userId: actor.userId, action: 'update', entityType: 'department', entityId: id, before: pick(before, keys), after: pick(changes, keys), context: actor.context });
  return getDepartment(id);
}

export async function setDepartmentStatus(id, status, actor) {
  await setStatus('departments', 'department', id, status, actor);
  return getDepartment(id);
}

export async function deleteDepartment(id, actor) {
  const department = await getDepartment(id);
  const usage = await selectOne(`SELECT
      (SELECT COUNT(*) FROM employees e WHERE e.department_id = :id) AS employees,
      (SELECT COUNT(*) FROM vacancies v WHERE v.department_id = :id) AS vacancies,
      (SELECT COUNT(*) FROM buildings b WHERE b.managed_by_department_id = :id AND b.deleted_at IS NULL) AS buildings`, { id: department.id }, ['employees', 'vacancies', 'buildings']);
  const blockers = [[department.programCount, 'programme'], [department.courseCount, 'course'], [department.roomCount, 'owned room'],
    [usage.employees, 'employee'], [usage.vacancies, 'job vacancy', 'job vacancies'], [usage.buildings, 'managed building']]
    .filter(([count]) => count > 0).map(([count, label, many]) => `${count} ${count === 1 ? label : (many ?? `${label}s`)}`);
  if (blockers.length) throw inUse(`Cannot delete: ${department.code} still has ${blockers.join(', ')}. Move them first, or deactivate the department.`);
  await softDelete('departments', 'department', id, actor, pick(department, ['code', 'name', 'facultyCode', 'status']));
}

/** Audit trail of one department (A-202d Activity tab). */
export async function departmentActivity(id) {
  await getDepartment(id);
  const rows = await select(`SELECT a.id, a.action, a.before, a.after, a.created_at, u.full_name AS actor
    FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.entity_type = 'department' AND a.entity_id = :id ORDER BY a.created_at DESC, a.id DESC LIMIT 50`, { id: String(id) });
  return rows.map((row) => ({ ...row, before: json(row.before), after: json(row.after) }));
}

/* ------------------------------ Hierarchy (A-200s) ------------------------------ */

/**
 * The whole academic structure as one tree — faculty → department → programme — for the Hierarchy map (docs/13 A-200s).
 * Counts are live: courses and owned rooms per department, active students per programme.
 */
export async function structureTree() {
  const [faculties, departments, programs, levels] = await Promise.all([
    select(`SELECT f.id, f.code, f.name, f.dean_name, f.dean_title, f.status, f.is_public FROM faculties f
      WHERE f.deleted_at IS NULL ORDER BY f.sort_order, f.name`),
    select(`SELECT d.id, d.faculty_id, d.code, d.name, d.hod_name, d.status, d.is_public,
        (SELECT COUNT(*) FROM courses c WHERE c.department_id = d.id AND c.deleted_at IS NULL) AS course_count,
        (SELECT COUNT(*) FROM rooms r WHERE r.owner_department_id = d.id AND r.deleted_at IS NULL) AS room_count
      FROM departments d WHERE d.deleted_at IS NULL ORDER BY d.name`, {}, ['courseCount', 'roomCount']),
    select(`SELECT p.id, p.department_id, p.code, p.name, p.short_name, p.status, p.duration_years, p.total_credit_hours, p.mode,
        dl.code AS level_code, dl.name AS level_name, dl.sort_order AS level_order,
        (SELECT COUNT(*) FROM students s WHERE s.program_id = p.id AND s.status IN ('active', 'on_leave', 'probation')) AS student_count,
        (SELECT COUNT(*) FROM program_learning_outcomes o WHERE o.program_id = p.id) AS plo_count
      FROM programs p JOIN degree_levels dl ON dl.id = p.degree_level_id WHERE p.deleted_at IS NULL ORDER BY dl.sort_order, p.code`,
    {}, ['durationYears', 'studentCount', 'ploCount']),
    select('SELECT id, code, name, hec_level FROM degree_levels ORDER BY sort_order'),
  ]);
  const tree = faculties.map((faculty) => {
    const ownDepartments = departments.filter((department) => department.facultyId === faculty.id).map((department) => ({
      ...department,
      programs: programs.filter((program) => program.departmentId === department.id),
    }));
    return { ...faculty, departments: ownDepartments };
  });
  const issues = [];
  for (const faculty of tree) {
    if (!faculty.departments.length) issues.push({ level: 'faculty', code: faculty.code, message: `${faculty.code} has no departments yet` });
    if (!faculty.deanName) issues.push({ level: 'faculty', code: faculty.code, message: `${faculty.code} has no dean recorded` });
    for (const department of faculty.departments) {
      if (department.status === 'active' && !department.programs.length) issues.push({ level: 'department', code: department.code, message: `${department.code} offers no programme yet` });
      if (!department.hodName) issues.push({ level: 'department', code: department.code, message: `${department.code} has no head of department recorded` });
      for (const program of department.programs) {
        if (program.status === 'draft') issues.push({ level: 'program', code: program.code, message: `${program.code} is still a draft` });
      }
    }
  }
  const count = (rows, status) => rows.filter((row) => !status || row.status === status).length;
  return {
    totals: {
      faculties: count(faculties), activeFaculties: count(faculties, 'active'),
      departments: count(departments), activeDepartments: count(departments, 'active'),
      programs: count(programs), activePrograms: count(programs, 'active'),
      students: programs.reduce((sum, program) => sum + program.studentCount, 0),
    },
    levels,
    faculties: tree,
    issues,
  };
}
