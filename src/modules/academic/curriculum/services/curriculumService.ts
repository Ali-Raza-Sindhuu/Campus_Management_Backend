import { QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { canTransitionCurriculumVersion, type CurriculumVersionStatus } from '../constants/curriculumLifecycle.js';

const id = z.coerce.number().int().positive();
export const curriculumCreateSchema = z.object({
  programId: id,
  specializationId: id.nullable().optional(),
  versionCode: z.string().trim().min(1).max(50),
  effectiveFrom: z.string().date(),
  effectiveAdmissionSessionId: id.nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();
export const curriculumUpdateSchema = z.object({
  specializationId: id.nullable().optional(),
  versionCode: z.string().trim().min(1).max(50).optional(),
  effectiveFrom: z.string().date().optional(),
  effectiveAdmissionSessionId: id.nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
  expectedVersion: z.coerce.number().int().nonnegative().optional(),
}).strict();
export const itemSchema = z.object({
  courseId: id,
  semesterNumber: z.coerce.number().int().min(1).max(60),
  requirementType: z.enum(['core','general_education','major_elective','free_elective','capstone','internship']),
  electiveGroupId: id.nullable().optional(),
  position: z.coerce.number().int().positive().max(1000).optional(),
}).strict();
export const bulkItemsSchema = z.object({
  expectedVersion: z.coerce.number().int().nonnegative(),
  items: z.array(itemSchema).max(1000),
}).strict();
export const electiveGroupSchema = z.object({
  name: z.string().trim().min(1).max(150),
  minCreditHours: z.coerce.number().int().min(0).max(500),
  maxCreditHours: z.coerce.number().int().min(0).max(500).nullable().optional(),
  semesterNumber: z.coerce.number().int().min(1).max(60).nullable().optional(),
}).strict();
export const cloneSchema = z.object({
  versionCode: z.string().trim().min(1).max(50).optional(),
  expectedVersion: z.coerce.number().int().nonnegative().optional(),
}).strict();

type Row = Record<string, unknown>;
type SummaryIssue = {
  code: string;
  message: string;
  severity: 'error' | 'warning';
  affectedItem?: number;
  courseId?: number;
  semesterNumber?: number;
};

function n(value: unknown): number {
  return Number(value ?? 0);
}

async function rows<T extends Row>(sql: string, replacements: Row = {}, transaction?: Transaction): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
}

export async function curriculumSummary(curriculumId: number, transaction?: Transaction): Promise<{
  totalCreditHours: number;
  programCreditHours: number | null;
  degreeLevelMinCreditHours: number | null;
  degreeLevelMaxCreditHours: number | null;
  creditHoursByType: Row[];
  creditHoursBySemester: Row[];
  electiveGroups: Row[];
  problems: SummaryIssue[];
  warnings: SummaryIssue[];
  valid: boolean;
}> {
  const curriculum = (await rows<Row>(`
    SELECT cv.id, cv.status, cv.version, cv.effective_from, cv.curriculum_id,
           cu.program_id, cu.specialization_id, cu.total_credit_hours,
           p.name AS program_name, p.duration_semesters, p.maximum_semesters,
           p.total_credit_hours AS program_credit_hours,
           dl.min_credit_hours AS degree_min_credit_hours,
           dl.max_credit_hours AS degree_max_credit_hours
    FROM curriculum_versions cv
    JOIN curricula cu ON cu.id = cv.curriculum_id
    JOIN programs p ON p.id = cu.program_id
    LEFT JOIN degree_levels dl ON dl.id = p.degree_level_id
    WHERE cv.id = :curriculumId
  `, { curriculumId }, transaction))[0];
  if (!curriculum) throw new NotFoundError('Curriculum not found');

  const items = await rows<Row>(`
    SELECT cc.id, cc.course_id, cc.classification, cc.credits_override,
           cc.display_order, cc.position, cc.elective_group_id,
           cs.semester_number, c.code, c.name, c.credit_hours, c.status, c.is_active
    FROM curriculum_courses cc
    JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
    JOIN courses c ON c.id = cc.course_id
    JOIN curriculum_versions cv ON cv.id = cs.curriculum_version_id
    WHERE cv.id = :curriculumId
  `, { curriculumId }, transaction);
  const groups = await rows<Row>(`
    SELECT eg.id, eg.name, eg.minimum_courses, eg.maximum_courses,
           eg.required_credits, eg.curriculum_semester_id,
           cs.semester_number
    FROM curriculum_elective_groups eg
    JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id
    WHERE cs.curriculum_version_id = :curriculumId
  `, { curriculumId }, transaction);

  const problems: SummaryIssue[] = [];
  const warnings: SummaryIssue[] = [];
  const creditBySemester = new Map<number, number>();
  const creditByType = new Map<string, number>();
  let total = 0;
  const seenCourses = new Set<number>();
  const duration = n(curriculum.duration_semesters);
  const maximum = n(curriculum.maximum_semesters);

  for (const item of items) {
    const courseId = n(item.course_id);
    const semester = n(item.semester_number);
    const credits = item.credits_override == null ? n(item.credit_hours) : n(item.credits_override);
    total += credits;
    creditBySemester.set(semester, (creditBySemester.get(semester) ?? 0) + credits);
    const type = String(item.classification).toLowerCase();
    creditByType.set(type, (creditByType.get(type) ?? 0) + credits);

    if (seenCourses.has(courseId)) {
      problems.push({ code: 'COURSE_DUPLICATED', message: `Course ${item.code} is placed more than once`, severity: 'error', affectedItem: n(item.id), courseId });
    }
    seenCourses.add(courseId);
    if (semester < 1 || (maximum > 0 && semester > maximum) || (duration > 0 && semester > duration)) {
      problems.push({ code: 'SEMESTER_OUT_OF_RANGE', message: `Semester ${semester} is outside the program duration`, severity: 'error', affectedItem: n(item.id), courseId, semesterNumber: semester });
    }
    if (!Boolean(item.is_active) || String(item.status).toUpperCase() === 'ARCHIVED') {
      problems.push({ code: 'ARCHIVED_COURSE', message: `Course ${item.code} is archived`, severity: 'error', affectedItem: n(item.id), courseId });
    }
  }

  const semesters = await rows<Row>(
    'SELECT id, semester_number, minimum_credits, maximum_credits FROM curriculum_semesters WHERE curriculum_version_id = :curriculumId ORDER BY semester_number',
    { curriculumId }, transaction,
  );
  const semesterSet = new Set(semesters.map((semester) => n(semester.semester_number)));
  for (const semester of semesters) {
    const credits = creditBySemester.get(n(semester.semester_number)) ?? 0;
    const maximumCredits = n(semester.maximum_credits);
    if (maximumCredits > 0 && credits > maximumCredits) {
      warnings.push({ code: 'SEMESTER_MAX_CREDITS', message: `Semester ${semester.semester_number} exceeds its maximum credit load`, severity: 'warning', semesterNumber: n(semester.semester_number) });
    }
    if (credits === 0) warnings.push({ code: 'EMPTY_SEMESTER', message: `Semester ${semester.semester_number} is empty`, severity: 'warning', semesterNumber: n(semester.semester_number) });
  }

  const programTotal = curriculum.program_credit_hours == null ? null : n(curriculum.program_credit_hours);
  const degreeMin = curriculum.degree_min_credit_hours == null ? null : n(curriculum.degree_min_credit_hours);
  const degreeMax = curriculum.degree_max_credit_hours == null ? null : n(curriculum.degree_max_credit_hours);
  if (programTotal !== null && total !== programTotal) {
    problems.push({ code: 'PROGRAM_TOTAL_CREDITS', message: `Curriculum total ${total} credits differs from the program requirement ${programTotal}`, severity: 'error' });
  }
  if (degreeMin !== null && total < degreeMin) problems.push({ code: 'DEGREE_MIN_CREDITS', message: `Curriculum total ${total} credits is below degree-level minimum ${degreeMin}`, severity: 'error' });
  if (degreeMax !== null && total > degreeMax) problems.push({ code: 'DEGREE_MAX_CREDITS', message: `Curriculum total ${total} credits exceeds degree-level maximum ${degreeMax}`, severity: 'error' });

  const electiveSummaries: Row[] = [];
  for (const group of groups) {
    const selected = items
      .filter((item) => n(item.elective_group_id) === n(group.id))
      .reduce((sum, item) => sum + (item.credits_override == null ? n(item.credit_hours) : n(item.credits_override)), 0);
    const required = n(group.required_credits);
    if (selected < required) problems.push({ code: 'ELECTIVE_GROUP_MIN', message: `Elective group ${group.name} has ${selected} credits; minimum is ${required}`, severity: 'error' });
    electiveSummaries.push({ id: n(group.id), name: group.name, semesterNumber: n(group.semester_number), selectedCreditHours: selected, minCreditHours: required, maxCreditHours: group.maximum_courses == null ? null : n(group.maximum_courses) });
  }

  const relations = await rows<Row>(`
    SELECT cpr.relation_type, cpr.course_id, cpr.prerequisite_course_id,
           co.status AS course_status, co.is_active AS course_active,
           rc.status AS required_status, rc.is_active AS required_active
    FROM course_prerequisites cpr
    JOIN courses co ON co.id = cpr.course_id
    JOIN courses rc ON rc.id = cpr.prerequisite_course_id
    WHERE cpr.is_active = 1
  `, {}, transaction);
  for (const relation of relations) {
    const courseId = n(relation.course_id);
    const requiredId = n(relation.prerequisite_course_id);
    if (seenCourses.has(courseId) && !seenCourses.has(requiredId)) {
      problems.push({ code: 'PREREQUISITE_MISSING', message: `Prerequisite course ${requiredId} is missing from the curriculum`, severity: 'error', courseId });
      continue;
    }
    if (!seenCourses.has(courseId) || !seenCourses.has(requiredId)) continue;
    const courseSemester = items.find((item) => n(item.course_id) === courseId)?.semester_number;
    const requiredSemester = items.find((item) => n(item.course_id) === requiredId)?.semester_number;
    if (courseSemester == null || requiredSemester == null) continue;
    const courseSem = n(courseSemester);
    const requiredSem = n(requiredSemester);
    const type = String(relation.relation_type);
    if (type === 'PREREQUISITE' && requiredSem >= courseSem) problems.push({ code: 'PREREQUISITE_ORDER', message: `Prerequisite course ${requiredId} must be in an earlier semester than course ${courseId}`, severity: 'error', courseId, semesterNumber: courseSem });
    if (type === 'COREQUISITE' && requiredSem > courseSem) problems.push({ code: 'COREQUISITE_ORDER', message: `Corequisite course ${requiredId} must be in the same or an earlier semester than course ${courseId}`, severity: 'error', courseId, semesterNumber: courseSem });
    if (type === 'ANTIREQUISITE') problems.push({ code: 'ANTIREQUISITE_PAIR', message: `Antirequisite courses ${courseId} and ${requiredId} cannot both be present`, severity: 'error', courseId });
  }

  for (let semester = 1; semester <= (maximum || 0); semester += 1) {
    if (!semesterSet.has(semester) && semesterSet.size > 0) warnings.push({ code: 'EMPTY_SEMESTER', message: `Semester ${semester} is empty`, severity: 'warning', semesterNumber: semester });
  }

  await sequelize.query(
    'UPDATE curricula SET total_credit_hours = :total WHERE id = (SELECT curriculum_id FROM curriculum_versions WHERE id = :curriculumId)',
    { replacements: { total, curriculumId }, type: QueryTypes.UPDATE, transaction },
  );

  return {
    totalCreditHours: total,
    programCreditHours: programTotal,
    degreeLevelMinCreditHours: degreeMin,
    degreeLevelMaxCreditHours: degreeMax,
    creditHoursByType: [...creditByType].map(([type, credits]) => ({ type, creditHours: credits })),
    creditHoursBySemester: [...creditBySemester].map(([semesterNumber, creditHours]) => ({ semesterNumber, creditHours })),
    electiveGroups: electiveSummaries,
    problems,
    warnings,
    valid: problems.length === 0,
  };
}

export async function listCurricula(query: {
  page: number;
  pageSize: number;
  search?: string;
  programId?: number;
  specializationId?: number;
  status?: string;
  sort?: string;
}) {
  const replacements: Row = {
    offset: (query.page - 1) * query.pageSize,
    pageSize: query.pageSize,
    search: query.search ? `%${query.search}%` : null,
  };
  const conditions: string[] = [];
  if (query.search) conditions.push('(cv.name LIKE :search OR p.name LIKE :search)');
  if (query.programId) { conditions.push('cu.program_id = :programId'); replacements.programId = query.programId; }
  if (query.specializationId) { conditions.push('cu.specialization_id = :specializationId'); replacements.specializationId = query.specializationId; }
  if (query.status) { conditions.push('UPPER(cv.status) = :status'); replacements.status = query.status.toUpperCase(); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortMap: Record<string, string> = {
    versionCode: 'cv.name',
    programName: 'p.name',
    totalCreditHours: 'cu.total_credit_hours',
  };
  const descending = query.sort?.startsWith('-') ?? false;
  const sortKey = (query.sort ?? 'versionCode').replace(/^-/, '');
  const order = sortMap[sortKey] ? `${sortMap[sortKey]} ${descending ? 'DESC' : 'ASC'}` : 'cv.name ASC';
  const data = await rows<Row>(`
    SELECT cv.id, cv.curriculum_id, cv.name AS version_code, cv.status,
           cv.version, cv.effective_from, cv.effective_admission_session_id,
           cv.notes, cv.approved_by, cv.approved_at,
           cu.program_id, cu.specialization_id, cu.total_credit_hours,
           p.name AS program_name,
           s.name AS specialization_name,
           (SELECT COUNT(*) FROM curriculum_courses cc
              JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
            WHERE cs.curriculum_version_id = cv.id) AS item_count
    FROM curriculum_versions cv
    JOIN curricula cu ON cu.id = cv.curriculum_id
    JOIN programs p ON p.id = cu.program_id
    LEFT JOIN academic_specializations s ON s.id = cu.specialization_id
    ${where}
    ORDER BY ${order}
    LIMIT :pageSize OFFSET :offset
  `, replacements);
  const counts = await rows<{ total: number }>(`
    SELECT COUNT(*) AS total
    FROM curriculum_versions cv
    JOIN curricula cu ON cu.id = cv.curriculum_id
    JOIN programs p ON p.id = cu.program_id
    ${where}
  `, replacements);
  return { data, total: n(counts[0]?.total) };
}

export async function getCurriculum(curriculumId: number): Promise<Row> {
  const [version] = await rows<Row>(`
    SELECT cv.id, cv.curriculum_id, cv.name AS version_code, cv.status,
           cv.version, cv.effective_from, cv.effective_until,
           cv.effective_admission_session_id, cv.notes, cv.approved_by, cv.approved_at,
           cu.program_id, cu.specialization_id, cu.total_credit_hours,
           p.name AS program_name, p.duration_semesters, p.maximum_semesters,
           s.name AS specialization_name
    FROM curriculum_versions cv
    JOIN curricula cu ON cu.id = cv.curriculum_id
    JOIN programs p ON p.id = cu.program_id
    LEFT JOIN academic_specializations s ON s.id = cu.specialization_id
    WHERE cv.id = :curriculumId
  `, { curriculumId });
  if (!version) throw new NotFoundError('Curriculum not found');
  const items = await rows<Row>(`
    SELECT cc.id, cc.course_id, cc.classification AS requirement_type,
           cc.credits_override, cc.display_order, cc.position,
           cc.elective_group_id, cs.semester_number,
           c.code AS course_code, c.name AS course_title, c.credit_hours
    FROM curriculum_courses cc
    JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
    JOIN courses c ON c.id = cc.course_id
    WHERE cs.curriculum_version_id = :curriculumId
    ORDER BY cs.semester_number, cc.position, cc.display_order, cc.id
  `, { curriculumId });
  const groups = await rows<Row>(`
    SELECT eg.id, eg.name, eg.required_credits AS min_credit_hours,
           eg.maximum_courses AS max_credit_hours, cs.semester_number
    FROM curriculum_elective_groups eg
    JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id
    WHERE cs.curriculum_version_id = :curriculumId
    ORDER BY cs.semester_number, eg.id
  `, { curriculumId });
  const grouped: Row[] = [];
  const semesterMap = new Map<number, Row>();
  for (const item of items) {
    const semesterNumber = n(item.semester_number);
    let semester = semesterMap.get(semesterNumber);
    if (!semester) {
      semester = { semesterNumber, items: [] };
      semesterMap.set(semesterNumber, semester);
      grouped.push(semester);
    }
    (semester.items as Row[]).push(item);
  }
  return { ...version, itemsGroupedBySemester: grouped, items, electiveGroups: groups, summary: await curriculumSummary(curriculumId) };
}

export async function createCurriculum(data: z.infer<typeof curriculumCreateSchema>, actorId: number | null): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const programs = await rows<Row>('SELECT id, name, duration_semesters, maximum_semesters, total_credit_hours FROM programs WHERE id = :id AND is_active = 1', { id: data.programId }, transaction);
    if (!programs.length) throw new NotFoundError('Program not found or inactive');
    if (data.specializationId) {
      const specs = await rows<Row>('SELECT id FROM academic_specializations WHERE id = :id AND program_id = :programId AND status <> \'ARCHIVED\'', { id: data.specializationId, programId: data.programId }, transaction);
      if (!specs.length) throw new ConflictError('Specialization must belong to the program');
    }
    const duplicate = await rows<Row>('SELECT cv.id FROM curriculum_versions cv JOIN curricula cu ON cu.id = cv.curriculum_id WHERE cu.program_id = :programId AND cv.name = :versionCode LIMIT 1', { programId: data.programId, versionCode: data.versionCode }, transaction);
    if (duplicate.length) throw new ConflictError('Version code already exists for this program');

    const [curriculumId] = await sequelize.query(
      'INSERT INTO curricula (program_id, specialization_id, code, name, description, is_active, total_credit_hours, notes, created_by, updated_by, created_at, updated_at) VALUES (:programId, :specializationId, :versionCode, :name, NULL, 1, 0, :notes, :actorId, :actorId, NOW(), NOW())',
      { replacements: { programId: data.programId, specializationId: data.specializationId ?? null, versionCode: data.versionCode, name: data.versionCode, notes: data.notes ?? null, actorId }, type: QueryTypes.INSERT, transaction },
    );
    const [versionId] = await sequelize.query(
      `INSERT INTO curriculum_versions
       (curriculum_id, version_number, name, effective_admission_session_id, effective_from, effective_until, status, version, notes, created_by, updated_by, total_credit_hours, created_at, updated_at)
       VALUES (:curriculumId, 1, :versionCode, :sessionId, :effectiveFrom, NULL, 'DRAFT', 0, :notes, :actorId, :actorId, 0, NOW(), NOW())`,
      { replacements: { curriculumId, versionCode: data.versionCode, sessionId: data.effectiveAdmissionSessionId ?? null, effectiveFrom: data.effectiveFrom, notes: data.notes ?? null, actorId }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'CURRICULUM_CREATED', 'CurriculumVersion', versionId, data, transaction);
    return getCurriculum(Number(versionId));
  });
}

export async function updateCurriculum(curriculumId: number, data: z.infer<typeof curriculumUpdateSchema>, actorId: number | null): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const [version] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
    if (!version) throw new NotFoundError('Curriculum not found');
    if (!['DRAFT','REJECTED'].includes(String(version.status))) throw new ConflictError('approved curricula are read-only, clone to a new version');
    if (data.expectedVersion !== undefined && n(version.version) !== data.expectedVersion) throw new ConflictError(`Curriculum version conflict: current version is ${n(version.version)}`);
    if (data.specializationId !== undefined) {
      const program = await rows<Row>('SELECT cu.program_id FROM curricula cu JOIN curriculum_versions cv ON cv.curriculum_id = cu.id WHERE cv.id = :id', { id: curriculumId }, transaction);
      if (data.specializationId) {
        const spec = await rows<Row>('SELECT id FROM academic_specializations WHERE id = :id AND program_id = :programId AND status <> \'ARCHIVED\'', { id: data.specializationId, programId: program[0]?.program_id }, transaction);
        if (!spec.length) throw new ConflictError('Specialization must belong to the program');
      }
      await sequelize.query('UPDATE curricula SET specialization_id = :specializationId, updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId', { replacements: { specializationId: data.specializationId, actorId, curriculumId: n(version.curriculum_id) }, type: QueryTypes.UPDATE, transaction });
    }
    if (data.versionCode) {
      const duplicate = await rows<Row>('SELECT id FROM curriculum_versions WHERE curriculum_id = :curriculumId AND name = :name AND id <> :id LIMIT 1', { curriculumId: n(version.curriculum_id), name: data.versionCode, id: curriculumId }, transaction);
      if (duplicate.length) throw new ConflictError('Version code already exists for this program');
    }
    await sequelize.query(
      `UPDATE curriculum_versions SET
       name = COALESCE(:versionCode, name),
       effective_from = COALESCE(:effectiveFrom, effective_from),
       effective_admission_session_id = COALESCE(:sessionId, effective_admission_session_id),
       notes = COALESCE(:notes, notes),
       version = version + 1,
       updated_by = :actorId,
       updated_at = NOW()
       WHERE id = :curriculumId`,
      { replacements: {
        versionCode: data.versionCode ?? null,
        effectiveFrom: data.effectiveFrom ?? null,
        sessionId: data.effectiveAdmissionSessionId ?? null,
        notes: data.notes ?? null,
        actorId,
        curriculumId,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'CURRICULUM_UPDATED', 'CurriculumVersion', curriculumId, data, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function deleteCurriculum(curriculumId: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const [version] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
    if (!version) throw new NotFoundError('Curriculum not found');
    if (String(version.status) !== 'DRAFT') throw new ConflictError('Only draft curricula can be deleted');
    const batches = await rows<Row>('SELECT id FROM programme_cohorts WHERE curriculum_version_id = :id LIMIT 1', { id: curriculumId }, transaction);
    const admissions = await rows<Row>('SELECT id FROM student_admission_records WHERE curriculum_version_id = :id LIMIT 1', { id: curriculumId }, transaction);
    if (batches.length || admissions.length) throw new ConflictError('Cannot delete a draft curriculum with linked batches or admissions');
    await audit(actorId, 'CURRICULUM_DELETED', 'CurriculumVersion', curriculumId, {}, transaction);
    await sequelize.query('DELETE FROM curriculum_versions WHERE id = :id', { replacements: { id: curriculumId }, type: QueryTypes.DELETE, transaction });
    const remaining = await rows<Row>(
      'SELECT id FROM curriculum_versions WHERE curriculum_id = :curriculumId LIMIT 1',
      { curriculumId: n(version.curriculum_id) },
      transaction,
    );
    if (!remaining.length) {
      await sequelize.query(
        'DELETE FROM curricula WHERE id = :curriculumId',
        { replacements: { curriculumId: n(version.curriculum_id) }, type: QueryTypes.DELETE, transaction },
      );
    }
  });
}

async function requireDraft(curriculumId: number, transaction: Transaction): Promise<Row> {
  const [version] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
  if (!version) throw new NotFoundError('Curriculum not found');
  if (!['DRAFT', 'REJECTED'].includes(String(version.status))) {
    throw new ConflictError('approved curricula are read-only, clone to a new version');
  }
  return version;
}

async function semesterId(curriculumId: number, semesterNumber: number, transaction: Transaction): Promise<number> {
  const [semester] = await rows<Row>(
    'SELECT id FROM curriculum_semesters WHERE curriculum_version_id = :curriculumId AND semester_number = :semesterNumber',
    { curriculumId, semesterNumber },
    transaction,
  );
  if (!semester) {
    const [id] = await sequelize.query(
      `INSERT INTO curriculum_semesters
       (curriculum_version_id, semester_number, name, minimum_credits, maximum_credits,
        recommended_credits, typical_season, description, created_at, updated_at)
       VALUES (:curriculumId, :semesterNumber, :name, 0, 300, NULL, 'ANY', NULL, NOW(), NOW())`,
      { replacements: { curriculumId, semesterNumber, name: `Semester ${semesterNumber}` }, type: QueryTypes.INSERT, transaction },
    );
    return n(id);
  }
  return n(semester.id);
}

export async function bulkSaveItems(
  curriculumId: number,
  data: z.infer<typeof bulkItemsSchema>,
  actorId: number | null,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const version = await requireDraft(curriculumId, transaction);
    if (n(version.version) !== data.expectedVersion) {
      throw new ConflictError(`Curriculum version conflict: current version is ${n(version.version)}`);
    }
    await sequelize.query(
      'DELETE FROM curriculum_courses WHERE curriculum_semester_id IN (SELECT id FROM curriculum_semesters WHERE curriculum_version_id = :curriculumId)',
      { replacements: { curriculumId }, type: QueryTypes.DELETE, transaction },
    );
    const seen = new Set<number>();
    for (const item of data.items) {
      if (seen.has(item.courseId)) throw new ConflictError(`Course ${item.courseId} is duplicated in the curriculum`);
      seen.add(item.courseId);
      const course = (await rows<Row>('SELECT id, status, is_active FROM courses WHERE id = :id', { id: item.courseId }, transaction))[0];
      if (!course || String(course.status).toUpperCase() === 'ARCHIVED' || !Boolean(course.is_active)) {
        throw new ConflictError(`Course ${item.courseId} is archived or not active`);
      }
      if (item.electiveGroupId) {
        const group = (await rows<Row>(
          `SELECT eg.id FROM curriculum_elective_groups eg
           JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id
           WHERE eg.id = :groupId AND cs.curriculum_version_id = :curriculumId`,
          { groupId: item.electiveGroupId, curriculumId },
          transaction,
        ))[0];
        if (!group) throw new ConflictError('Elective group does not belong to this curriculum');
      }
      const semId = await semesterId(curriculumId, item.semesterNumber, transaction);
      await sequelize.query(
        `INSERT INTO curriculum_courses
         (curriculum_semester_id, course_id, classification, is_mandatory,
          credits_override, display_order, position, elective_group_id, created_at, updated_at)
         VALUES (:semesterId, :courseId, :classification, 1, NULL, :position, :position, :groupId, NOW(), NOW())`,
        { replacements: {
          semesterId: semId,
          courseId: item.courseId,
          classification: item.requirementType.toUpperCase(),
          position: item.position ?? 1,
          groupId: item.electiveGroupId ?? null,
        }, type: QueryTypes.INSERT, transaction },
      );
    }
    await sequelize.query(
      'UPDATE curriculum_versions SET version = version + 1, updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId',
      { replacements: { actorId, curriculumId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'CURRICULUM_ITEMS_REPLACED', 'CurriculumVersion', curriculumId, { itemCount: data.items.length }, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function addCurriculumItem(
  curriculumId: number,
  data: z.infer<typeof itemSchema>,
  actorId: number | null,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    await requireDraft(curriculumId, transaction);
    const course = (await rows<Row>('SELECT id, status, is_active FROM courses WHERE id = :id', { id: data.courseId }, transaction))[0];
    if (!course || String(course.status).toUpperCase() === 'ARCHIVED' || !Boolean(course.is_active)) throw new ConflictError(`Course ${data.courseId} is archived or not active`);
    const duplicate = await rows<Row>(
      `SELECT cc.id FROM curriculum_courses cc
       JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
       WHERE cs.curriculum_version_id = :curriculumId AND cc.course_id = :courseId`,
      { curriculumId, courseId: data.courseId },
      transaction,
    );
    if (duplicate.length) throw new ConflictError('Course is already allocated to this curriculum');
    const semId = await semesterId(curriculumId, data.semesterNumber, transaction);
    const [itemId] = await sequelize.query(
      `INSERT INTO curriculum_courses
       (curriculum_semester_id, course_id, classification, is_mandatory, credits_override,
        display_order, position, elective_group_id, created_at, updated_at)
       VALUES (:semId, :courseId, :classification, 1, NULL, :position, :position, :groupId, NOW(), NOW())`,
      { replacements: {
        semId,
        courseId: data.courseId,
        classification: data.requirementType.toUpperCase(),
        position: data.position ?? 1,
        groupId: data.electiveGroupId ?? null,
      }, type: QueryTypes.INSERT, transaction },
    );
    await sequelize.query('UPDATE curriculum_versions SET version = version + 1, updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId', { replacements: { actorId, curriculumId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'CURRICULUM_ITEM_CREATED', 'CurriculumCourse', itemId, data, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function updateCurriculumItem(
  curriculumId: number,
  itemId: number,
  data: Partial<z.infer<typeof itemSchema>>,
  actorId: number | null,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    await requireDraft(curriculumId, transaction);
    const [item] = await rows<Row>(
      `SELECT cc.* FROM curriculum_courses cc
       JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
       WHERE cc.id = :itemId AND cs.curriculum_version_id = :curriculumId`,
      { itemId, curriculumId },
      transaction,
    );
    if (!item) throw new NotFoundError('Curriculum item not found');
    const courseId = data.courseId ?? n(item.course_id);
    const currentSemester = (await rows<{ semester_number: number }>(
      'SELECT semester_number FROM curriculum_semesters WHERE id = :id',
      { id: n(item.curriculum_semester_id) },
      transaction,
    ))[0];
    const semesterNumber = data.semesterNumber ?? n(currentSemester?.semester_number ?? 1);
    const semId = await semesterId(curriculumId, semesterNumber, transaction);
    await sequelize.query(
      `UPDATE curriculum_courses SET course_id = :courseId,
       curriculum_semester_id = :semId,
       classification = COALESCE(:classification, classification),
       elective_group_id = :groupId,
       position = COALESCE(:position, position),
       display_order = COALESCE(:position, display_order),
       updated_at = NOW()
       WHERE id = :itemId`,
      { replacements: {
        courseId,
        semId,
        classification: data.requirementType?.toUpperCase() ?? null,
        groupId: data.electiveGroupId ?? null,
        position: data.position ?? null,
        itemId,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await sequelize.query('UPDATE curriculum_versions SET version = version + 1, updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId', { replacements: { actorId, curriculumId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'CURRICULUM_ITEM_UPDATED', 'CurriculumCourse', itemId, data, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function removeCurriculumItem(
  curriculumId: number,
  itemId: number,
  actorId: number | null,
): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    await requireDraft(curriculumId, transaction);
    const existing = await rows<Row>(
      `SELECT cc.id FROM curriculum_courses cc
       JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
       WHERE cc.id = :itemId AND cs.curriculum_version_id = :curriculumId`,
      { itemId, curriculumId },
      transaction,
    );
    if (!existing.length) throw new NotFoundError('Curriculum item not found');
    await sequelize.query(
      `DELETE cc FROM curriculum_courses cc
       JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
       WHERE cc.id = :itemId AND cs.curriculum_version_id = :curriculumId`,
      { replacements: { itemId, curriculumId }, type: QueryTypes.DELETE, transaction },
    );
    await sequelize.query('UPDATE curriculum_versions SET version = version + 1, updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId', { replacements: { actorId, curriculumId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'CURRICULUM_ITEM_DELETED', 'CurriculumCourse', itemId, {}, transaction);
  });
}

export async function addElectiveGroup(
  curriculumId: number,
  data: z.infer<typeof electiveGroupSchema>,
  actorId: number | null,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    await requireDraft(curriculumId, transaction);
    if (data.maxCreditHours != null && data.minCreditHours > data.maxCreditHours) {
      throw new ConflictError('Minimum credit hours cannot exceed maximum credit hours');
    }
    const semesterNumber = data.semesterNumber ?? 1;
    const semId = await semesterId(curriculumId, semesterNumber, transaction);
    const [id] = await sequelize.query(
      `INSERT INTO curriculum_elective_groups
       (curriculum_semester_id, code, name, description, minimum_courses, maximum_courses, required_credits, created_at, updated_at)
       VALUES (:semesterId, :code, :name, NULL, 0, :maxCredits, :minCredits, NOW(), NOW())`,
      { replacements: {
        semesterId: semId,
        code: `EG-${Date.now()}`,
        name: data.name,
        maxCredits: data.maxCreditHours ?? 500,
        minCredits: data.minCreditHours,
      }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'CURRICULUM_ELECTIVE_GROUP_CREATED', 'CurriculumElectiveGroup', id, data, transaction);
    return { id: n(id), ...data };
  });
}

export async function updateElectiveGroup(
  curriculumId: number,
  groupId: number,
  data: z.infer<typeof electiveGroupSchema>,
  actorId: number | null,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    await requireDraft(curriculumId, transaction);
    if (data.maxCreditHours != null && data.minCreditHours > data.maxCreditHours) throw new ConflictError('Minimum credit hours cannot exceed maximum credit hours');
    const semId = await semesterId(curriculumId, data.semesterNumber ?? 1, transaction);
    await sequelize.query(
      `UPDATE curriculum_elective_groups eg
       JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id
       SET eg.name = :name, eg.required_credits = :minCredits,
           eg.maximum_courses = :maxCredits, eg.curriculum_semester_id = :semesterId,
           eg.updated_at = NOW()
       WHERE eg.id = :groupId AND cs.curriculum_version_id = :curriculumId`,
      { replacements: {
        name: data.name,
        minCredits: data.minCreditHours,
        maxCredits: data.maxCreditHours ?? 500,
        semesterId: semId,
        groupId,
        curriculumId,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'CURRICULUM_ELECTIVE_GROUP_UPDATED', 'CurriculumElectiveGroup', groupId, data, transaction);
    return { id: groupId, ...data };
  });
}

export async function deleteElectiveGroup(
  curriculumId: number,
  groupId: number,
  detachItems: boolean,
  actorId: number | null,
): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    await requireDraft(curriculumId, transaction);
    const countRows = await rows<Row>(
      `SELECT COUNT(*) AS count FROM curriculum_courses cc
       JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
       WHERE cc.elective_group_id = :groupId AND cs.curriculum_version_id = :curriculumId`,
      { groupId, curriculumId }, transaction,
    );
    if (n(countRows[0]?.count) > 0 && !detachItems) {
      throw new ConflictError(`Elective group is used by ${n(countRows[0]?.count)} item(s); send detachItems=true to detach them`);
    }
    if (detachItems) {
      await sequelize.query(
        'UPDATE curriculum_courses SET elective_group_id = NULL WHERE elective_group_id = :groupId',
        { replacements: { groupId }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await sequelize.query(
      `DELETE eg FROM curriculum_elective_groups eg
       JOIN curriculum_semesters cs ON cs.id = eg.curriculum_semester_id
       WHERE eg.id = :groupId AND cs.curriculum_version_id = :curriculumId`,
      { replacements: { groupId, curriculumId }, type: QueryTypes.DELETE, transaction },
    );
    await audit(actorId, 'CURRICULUM_ELECTIVE_GROUP_DELETED', 'CurriculumElectiveGroup', groupId, { detachItems }, transaction);
  });
}

export async function approveCurriculum(curriculumId: number, actorId: number): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const [version] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
    if (!version) throw new NotFoundError('Curriculum not found');
    if (!canTransitionCurriculumVersion(String(version.status) as CurriculumVersionStatus, 'APPROVED')) {
      throw new ConflictError(`Invalid curriculum version transition from ${String(version.status)} to APPROVED`);
    }
    const summary = await curriculumSummary(curriculumId, transaction);
    if (!summary.valid) {
      throw Object.assign(new ConflictError('Curriculum approval validation failed'), { status: 422, problems: summary.problems });
    }
    await sequelize.query(
      `UPDATE curriculum_versions SET status = 'APPROVED', approved_by = :actorId,
       approved_at = NOW(), total_credit_hours = :total, version = version + 1, updated_by = :actorId, updated_at = NOW()
       WHERE id = :curriculumId`,
      { replacements: { actorId, total: summary.totalCreditHours, curriculumId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'CURRICULUM_APPROVED', 'CurriculumVersion', curriculumId, summary, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function activateCurriculum(curriculumId: number, actorId: number): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const [version] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
    if (!version) throw new NotFoundError('Curriculum not found');
    if (!canTransitionCurriculumVersion(String(version.status) as CurriculumVersionStatus, 'PUBLISHED')) {
      throw new ConflictError(`Invalid curriculum version transition from ${String(version.status)} to PUBLISHED`);
    }
    const [curriculum] = await rows<Row>('SELECT * FROM curricula WHERE id = :id FOR UPDATE', { id: n(version.curriculum_id) }, transaction);
    if (!curriculum) throw new NotFoundError('Curriculum not found');
    await sequelize.query(
      `UPDATE curriculum_versions cv
       JOIN curricula cu ON cu.id = cv.curriculum_id
       SET cv.status = 'SUPERSEDED', cv.updated_at = NOW()
       WHERE cu.program_id = :programId
         AND cu.specialization_id <=> :specializationId
         AND cv.status = 'PUBLISHED'
         AND cv.effective_admission_session_id <=> :sessionId
         AND cv.id <> :curriculumId`,
      { replacements: {
        programId: n(curriculum.program_id),
        specializationId: curriculum.specialization_id == null ? null : n(curriculum.specialization_id),
        sessionId: version.effective_admission_session_id == null ? null : n(version.effective_admission_session_id),
        curriculumId,
      }, type: QueryTypes.UPDATE, transaction },
    );
    await sequelize.query(
      'UPDATE curriculum_versions SET status = \'PUBLISHED\', published_by = :actorId, published_at = NOW(), updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId',
      { replacements: { actorId, curriculumId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'CURRICULUM_ACTIVATED', 'CurriculumVersion', curriculumId, {}, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function retireCurriculum(curriculumId: number, actorId: number): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const [version] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
    if (!version) throw new NotFoundError('Curriculum not found');
    if (!canTransitionCurriculumVersion(String(version.status) as CurriculumVersionStatus, 'SUPERSEDED')
      && !canTransitionCurriculumVersion(String(version.status) as CurriculumVersionStatus, 'ARCHIVED')) {
      throw new ConflictError(`Invalid curriculum version transition from ${String(version.status)} to retired status`);
    }
    await sequelize.query(
      'UPDATE curriculum_versions SET status = \'SUPERSEDED\', updated_by = :actorId, updated_at = NOW() WHERE id = :curriculumId',
      { replacements: { actorId, curriculumId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'CURRICULUM_RETIRED', 'CurriculumVersion', curriculumId, {}, transaction);
    return getCurriculum(curriculumId);
  });
}

export async function cloneCurriculum(
  curriculumId: number,
  data: z.infer<typeof cloneSchema>,
  actorId: number | null,
): Promise<Row> {
  return sequelize.transaction(async (transaction) => {
    const [source] = await rows<Row>('SELECT * FROM curriculum_versions WHERE id = :id FOR UPDATE', { id: curriculumId }, transaction);
    if (!source) throw new NotFoundError('Curriculum not found');
    if (data.expectedVersion !== undefined && n(source.version) !== data.expectedVersion) {
      throw new ConflictError(`Curriculum version conflict: current version is ${n(source.version)}`);
    }
    const sourceCurriculum = (await rows<Row>('SELECT * FROM curricula WHERE id = :id', { id: n(source.curriculum_id) }, transaction))[0];
    if (!sourceCurriculum) throw new NotFoundError('Curriculum not found');
    let versionCode = data.versionCode;
    if (!versionCode) {
      const match = await rows<Row>(
        'SELECT COALESCE(MAX(version_number), 0) AS next_number FROM curriculum_versions WHERE curriculum_id = :curriculumId',
        { curriculumId: n(source.curriculum_id) },
        transaction,
      );
      versionCode = `V${n(match[0]?.next_number) + 1}`;
    }
    const duplicate = await rows<Row>(
      'SELECT id FROM curriculum_versions WHERE curriculum_id = :curriculumId AND name = :versionCode LIMIT 1',
      { curriculumId: n(source.curriculum_id), versionCode },
      transaction,
    );
    if (duplicate.length) throw new ConflictError('Version code already exists for this program');
    const nextNumbers = await rows<{ next_number: number }>(
      'SELECT COALESCE(MAX(version_number), 0) + 1 AS next_number FROM curriculum_versions WHERE curriculum_id = :curriculumId',
      { curriculumId: n(source.curriculum_id) },
      transaction,
    );
    const number = n(nextNumbers[0]?.next_number);
    const [copyId] = await sequelize.query(
      `INSERT INTO curriculum_versions
       (curriculum_id, version_number, name, description, effective_admission_session_id,
        effective_from, effective_until, status, version, supersedes_version_id, change_summary,
        notes, created_by, updated_by, total_credit_hours, created_at, updated_at)
       VALUES (:curriculumId, :number, :versionCode, :description, :sessionId,
               :effectiveFrom, :effectiveUntil, 'DRAFT', 0, :sourceId, :changeSummary,
               :notes, :actorId, :actorId, 0, NOW(), NOW())`,
      { replacements: {
        curriculumId: n(source.curriculum_id),
        number,
        versionCode,
        description: source.description,
        sessionId: source.effective_admission_session_id,
        effectiveFrom: source.effective_from,
        effectiveUntil: source.effective_until,
        sourceId: curriculumId,
        changeSummary: `Cloned from ${source.name}`,
        notes: source.notes,
        actorId,
      }, type: QueryTypes.INSERT, transaction },
    );
    const semesters = await rows<Row>('SELECT * FROM curriculum_semesters WHERE curriculum_version_id = :sourceId', { sourceId: curriculumId }, transaction);
    for (const semester of semesters) {
      const [newSemesterId] = await sequelize.query(
        `INSERT INTO curriculum_semesters
         (curriculum_version_id, semester_number, name, minimum_credits, maximum_credits,
          recommended_credits, typical_season, description, created_at, updated_at)
         VALUES (:copyId, :semesterNumber, :name, :minimumCredits, :maximumCredits,
                 :recommendedCredits, :typicalSeason, :description, NOW(), NOW())`,
        { replacements: {
          copyId,
          semesterNumber: n(semester.semester_number),
          name: semester.name,
          minimumCredits: n(semester.minimum_credits),
          maximumCredits: n(semester.maximum_credits),
          recommendedCredits: semester.recommended_credits == null ? null : n(semester.recommended_credits),
          typicalSeason: semester.typical_season,
          description: semester.description,
        }, type: QueryTypes.INSERT, transaction },
      );
      const groupMap = new Map<number, number>();
      const groups = await rows<Row>('SELECT * FROM curriculum_elective_groups WHERE curriculum_semester_id = :semesterId', { semesterId: n(semester.id) }, transaction);
      for (const group of groups) {
        const [newGroupId] = await sequelize.query(
          `INSERT INTO curriculum_elective_groups
           (curriculum_semester_id, code, name, description, minimum_courses, maximum_courses, required_credits, created_at, updated_at)
           VALUES (:semesterId, :code, :name, :description, :minimumCourses, :maximumCourses, :requiredCredits, NOW(), NOW())`,
          { replacements: {
            semesterId: n(newSemesterId),
            code: group.code,
            name: group.name,
            description: group.description,
            minimumCourses: n(group.minimum_courses),
            maximumCourses: n(group.maximum_courses),
            requiredCredits: n(group.required_credits),
          }, type: QueryTypes.INSERT, transaction },
        );
        groupMap.set(n(group.id), n(newGroupId));
      }
      const items = await rows<Row>('SELECT * FROM curriculum_courses WHERE curriculum_semester_id = :semesterId ORDER BY position, display_order, id', { semesterId: n(semester.id) }, transaction);
      for (const item of items) {
        await sequelize.query(
          `INSERT INTO curriculum_courses
           (curriculum_semester_id, course_id, classification, is_mandatory, credits_override,
            display_order, position, elective_group_id, created_at, updated_at)
           VALUES (:semesterId, :courseId, :classification, :isMandatory, :creditsOverride,
                   :displayOrder, :position, :groupId, NOW(), NOW())`,
          { replacements: {
            semesterId: n(newSemesterId),
            courseId: n(item.course_id),
            classification: item.classification,
            isMandatory: Boolean(item.is_mandatory),
            creditsOverride: item.credits_override == null ? null : n(item.credits_override),
            displayOrder: n(item.display_order),
            position: n(item.position),
            groupId: item.elective_group_id == null ? null : groupMap.get(n(item.elective_group_id)) ?? null,
          }, type: QueryTypes.INSERT, transaction },
        );
      }
    }
    await audit(actorId, 'CURRICULUM_CLONED', 'CurriculumVersion', copyId, { sourceId: curriculumId, versionCode }, transaction);
    return getCurriculum(n(copyId));
  });
}
