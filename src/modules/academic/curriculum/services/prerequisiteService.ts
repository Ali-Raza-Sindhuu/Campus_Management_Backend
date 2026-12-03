import { QueryTypes, type Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { audit } from '../../../../services/admission/auditLog.js';

export type RelationType = 'prerequisite' | 'corequisite' | 'antirequisite';

export const prerequisiteInputSchema = z.object({
  courseId: z.coerce.number().int().positive(),
  requiredCourseId: z.coerce.number().int().positive(),
  type: z.enum(['prerequisite', 'corequisite', 'antirequisite']),
  minGrade: z.string().trim().max(20).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

export const prerequisiteUpdateSchema = z.object({
  courseId: z.coerce.number().int().positive().optional(),
  requiredCourseId: z.coerce.number().int().positive().optional(),
  type: z.enum(['prerequisite', 'corequisite', 'antirequisite']).optional(),
  minGrade: z.string().trim().max(20).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict();

export type CurriculumWarning = {
  code: string;
  message: string;
  curriculumId: number;
  curriculumName: string;
  curriculumStatus: string;
  affectedCourseId: number;
};

export type PrerequisiteDto = {
  id: number;
  courseId: number;
  courseCode: string;
  courseTitle: string;
  requiredCourseId: number;
  requiredCourseCode: string;
  requiredCourseTitle: string;
  type: RelationType;
  minGrade: string | null;
  isActive: boolean;
  inconsistentCurricula: CurriculumWarning[];
};

type RelationRow = {
  id: number;
  course_id: number;
  prerequisite_course_id: number;
  relation_type: 'PREREQUISITE' | 'COREQUISITE' | 'ANTIREQUISITE';
  minimum_grade: string | null;
  is_active: number;
};

type CourseRow = {
  id: number;
  code: string;
  name: string;
  status: string;
  is_active: number;
};

function relationType(value: string): RelationType {
  return value.toLowerCase() as RelationType;
}

function typeUpper(value: RelationType): 'PREREQUISITE' | 'COREQUISITE' | 'ANTIREQUISITE' {
  return value.toUpperCase() as 'PREREQUISITE' | 'COREQUISITE' | 'ANTIREQUISITE';
}

async function getCourse(id: number, transaction: Transaction): Promise<CourseRow | null> {
  const rows = await sequelize.query<CourseRow>(
    'SELECT id, code, name, status, is_active FROM courses WHERE id = :id LIMIT 1',
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  return rows[0] ?? null;
}

async function validateMinGrade(minGrade: string | null | undefined): Promise<void> {
  if (!minGrade) return;
  const rows = await sequelize.query<{ grade: string }>(
    `SELECT gs.grade
     FROM grade_scales gs
     JOIN grading_system_versions gv ON gv.id = gs.grading_system_version_id
     WHERE gv.status = 'PUBLISHED' AND LOWER(gs.grade) = LOWER(:grade)
     ORDER BY gv.effective_from DESC, gv.id DESC
     LIMIT 1`,
    { replacements: { grade: minGrade }, type: QueryTypes.SELECT },
  );
  if (!rows.length) throw new ConflictError(`Minimum grade "${minGrade}" does not exist in the published grading scheme`);
}

async function findCycle(
  courseId: number,
  requiredCourseId: number,
  transaction: Transaction,
  excludeId?: number,
): Promise<number[] | null> {
  const rows = await sequelize.query<RelationRow>(
    `SELECT course_id, prerequisite_course_id, relation_type
     FROM course_prerequisites
     WHERE relation_type = 'PREREQUISITE' AND is_active = 1
       AND (:excludeId IS NULL OR id <> :excludeId)`,
    { replacements: { excludeId: excludeId ?? null }, type: QueryTypes.SELECT, transaction },
  );
  const graph = new Map<number, number[]>();
  for (const row of rows) {
    graph.set(Number(row.course_id), [
      ...(graph.get(Number(row.course_id)) ?? []),
      Number(row.prerequisite_course_id),
    ]);
  }
  graph.set(courseId, [...(graph.get(courseId) ?? []), requiredCourseId]);

  const visited = new Set<number>();
  const search = (node: number, path: number[]): number[] | null => {
    if (node === courseId) return [...path, courseId];
    if (visited.has(node)) return null;
    visited.add(node);
    for (const neighbor of graph.get(node) ?? []) {
      const result = search(neighbor, [...path, node]);
      if (result) return result;
    }
    return null;
  };
  return search(requiredCourseId, []);
}

export async function inconsistentCurricula(
  courseId: number,
  requiredCourseId: number,
  type: RelationType,
): Promise<CurriculumWarning[]> {
  if (type !== 'prerequisite' && type !== 'corequisite') return [];
  const curricula = await sequelize.query<{
    curriculum_id: number;
    curriculum_name: string;
    curriculum_status: string;
    course_semester: number | null;
    required_semester: number | null;
  }>(`
    SELECT cu.id AS curriculum_id,
           COALESCE(cv.name, cu.name) AS curriculum_name,
           cv.status AS curriculum_status,
           course_item.semester_number AS course_semester,
           required_item.semester_number AS required_semester
    FROM curricula cu
    JOIN curriculum_versions cv ON cv.curriculum_id = cu.id
    LEFT JOIN (
      SELECT cs.curriculum_version_id, cc.course_id, cs.semester_number
      FROM curriculum_courses cc
      JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
    ) course_item ON course_item.curriculum_version_id = cv.id AND course_item.course_id = :courseId
    LEFT JOIN (
      SELECT cs.curriculum_version_id, cc.course_id, cs.semester_number
      FROM curriculum_courses cc
      JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
    ) required_item ON required_item.curriculum_version_id = cv.id AND required_item.course_id = :requiredCourseId
    WHERE cv.status IN ('APPROVED','PUBLISHED','ACTIVE')
  `, { replacements: { courseId, requiredCourseId }, type: QueryTypes.SELECT });

  const warnings: CurriculumWarning[] = [];
  for (const row of curricula) {
    if (row.required_semester === null) {
      warnings.push({
        code: 'REQUIRED_COURSE_MISSING',
        message: `Required course ${requiredCourseId} is missing from this curriculum`,
        curriculumId: Number(row.curriculum_id),
        curriculumName: row.curriculum_name,
        curriculumStatus: row.curriculum_status,
        affectedCourseId: courseId,
      });
      continue;
    }
    if (row.course_semester !== null) {
      const bad = type === 'prerequisite'
        ? Number(row.required_semester) >= Number(row.course_semester)
        : Number(row.required_semester) > Number(row.course_semester);
      if (bad) {
        warnings.push({
          code: type === 'prerequisite' ? 'PREREQUISITE_ORDER' : 'COREQUISITE_ORDER',
          message: type === 'prerequisite'
            ? `Prerequisite is in semester ${row.required_semester}, not before course semester ${row.course_semester}`
            : `Corequisite is in semester ${row.required_semester}, after course semester ${row.course_semester}`,
          curriculumId: Number(row.curriculum_id),
          curriculumName: row.curriculum_name,
          curriculumStatus: row.curriculum_status,
          affectedCourseId: courseId,
        });
      }
    }
  }
  return warnings;
}

export async function listPrerequisites(
  courseId: number | undefined,
  requiredCourseId: number | undefined,
  type: RelationType | undefined,
  isActive: boolean | undefined,
  page: number,
  pageSize: number,
): Promise<{ data: PrerequisiteDto[]; total: number }> {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = { offset: (page - 1) * pageSize, pageSize };
  if (courseId) {
    conditions.push('r.course_id = :courseId');
    replacements.courseId = courseId;
  }
  if (requiredCourseId) {
    conditions.push('r.prerequisite_course_id = :requiredCourseId');
    replacements.requiredCourseId = requiredCourseId;
  }
  if (type) {
    conditions.push('r.relation_type = :type');
    replacements.type = typeUpper(type);
  }
  if (isActive !== undefined) {
    conditions.push('r.is_active = :isActive');
    replacements.isActive = isActive;
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await sequelize.query<
    RelationRow & { course_code: string; course_name: string; required_code: string; required_name: string }
  >(
    `SELECT r.*, c.code AS course_code, c.name AS course_name,
            rc.code AS required_code, rc.name AS required_name
     FROM course_prerequisites r
     JOIN courses c ON c.id = r.course_id
     JOIN courses rc ON rc.id = r.prerequisite_course_id
     ${where}
     ORDER BY r.course_id, r.relation_type, rc.code
     LIMIT :pageSize OFFSET :offset`,
    { replacements, type: QueryTypes.SELECT },
  );
  const countRows = await sequelize.query<{ total: number }>(
    `SELECT COUNT(*) AS total FROM course_prerequisites r ${where}`,
    { replacements, type: QueryTypes.SELECT },
  );
  const data: PrerequisiteDto[] = [];
  for (const row of rows) {
    data.push({
      id: Number(row.id),
      courseId: Number(row.course_id),
      courseCode: row.course_code,
      courseTitle: row.course_name,
      requiredCourseId: Number(row.prerequisite_course_id),
      requiredCourseCode: row.required_code,
      requiredCourseTitle: row.required_name,
      type: relationType(row.relation_type),
      minGrade: row.minimum_grade,
      isActive: Boolean(row.is_active),
      inconsistentCurricula: await inconsistentCurricula(
        Number(row.course_id),
        Number(row.prerequisite_course_id),
        relationType(row.relation_type),
      ),
    });
  }
  return { data, total: Number(countRows[0]?.total ?? 0) };
}

export async function getPrerequisitesForCourse(courseId: number): Promise<Record<RelationType, PrerequisiteDto[]>> {
  const result = await listPrerequisites(courseId, undefined, undefined, undefined, 1, 1000);
  const grouped: Record<RelationType, PrerequisiteDto[]> = {
    prerequisite: [],
    corequisite: [],
    antirequisite: [],
  };
  for (const row of result.data) grouped[row.type].push(row);
  return grouped;
}

export async function createPrerequisite(
  data: z.infer<typeof prerequisiteInputSchema>,
  actorId: number | null,
): Promise<PrerequisiteDto> {
  return sequelize.transaction(async (transaction) => {
    if (data.courseId === data.requiredCourseId) {
      throw new ConflictError('A course cannot reference itself');
    }
    const [course, required] = await Promise.all([
      getCourse(data.courseId, transaction),
      getCourse(data.requiredCourseId, transaction),
    ]);
    if (!course) throw new NotFoundError('Course not found');
    if (!required) throw new NotFoundError('Required course not found');
    if (required.status === 'ARCHIVED' || !required.is_active) {
      throw new ConflictError('A prerequisite relationship cannot use an archived required course');
    }
    await validateMinGrade(data.minGrade);

    const upperType = typeUpper(data.type);
    if (data.type === 'prerequisite') {
      const antirequisite = await sequelize.query<{ id: number }>(
        `SELECT id FROM course_prerequisites
         WHERE is_active = 1 AND relation_type = 'ANTIREQUISITE'
           AND ((course_id = :courseId AND prerequisite_course_id = :requiredCourseId)
             OR (course_id = :requiredCourseId AND prerequisite_course_id = :courseId)) LIMIT 1`,
        { replacements: data, type: QueryTypes.SELECT, transaction },
      );
      if (antirequisite.length) throw new ConflictError('The same course pair cannot be both a prerequisite and an antirequisite');
      const cycle = await findCycle(data.courseId, data.requiredCourseId, transaction);
      if (cycle) {
        const labels = await Promise.all(cycle.map(async (id) => {
          const found = await getCourse(id, transaction);
          return found?.code ?? String(id);
        }));
        throw new ConflictError(`Prerequisite cycle detected: ${labels.join(' -> ')}`);
      }
    }
    if (data.type === 'antirequisite') {
      const opposite = await sequelize.query<{ id: number }>(
        `SELECT id FROM course_prerequisites
         WHERE is_active = 1
           AND ((course_id = :courseId AND prerequisite_course_id = :requiredCourseId)
             OR (course_id = :requiredCourseId AND prerequisite_course_id = :courseId))
           AND (relation_type = 'PREREQUISITE' OR relation_type = 'ANTIREQUISITE') LIMIT 1`,
        { replacements: data, type: QueryTypes.SELECT, transaction },
      );
      if (opposite.length) throw new ConflictError('The same course pair cannot be duplicated as a prerequisite or antirequisite');
    }
    if (data.type === 'corequisite') {
      const duplicate = await sequelize.query<{ id: number }>(
        `SELECT id FROM course_prerequisites
         WHERE is_active = 1 AND course_id = :courseId
           AND prerequisite_course_id = :requiredCourseId AND relation_type = 'COREQUISITE' LIMIT 1`,
        { replacements: data, type: QueryTypes.SELECT, transaction },
      );
      if (duplicate.length) throw new ConflictError('This corequisite relationship already exists');
    }

    const [id] = await sequelize.query(
      `INSERT INTO course_prerequisites
       (course_id, prerequisite_course_id, relation_type, minimum_grade, is_mandatory, is_active, created_by, updated_by, created_at, updated_at)
       VALUES (:courseId, :requiredCourseId, :upperType, :minGrade, 1, :isActive, :actorId, :actorId, NOW(), NOW())`,
      {
        replacements: {
          ...data,
          upperType,
          minGrade: data.minGrade ?? null,
          isActive: data.isActive ?? true,
          actorId,
        },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
    await audit(actorId, 'COURSE_PREREQUISITE_CREATED', 'CoursePrerequisite', id, data, transaction);
    const warnings = await inconsistentCurricula(data.courseId, data.requiredCourseId, data.type);
    await audit(actorId, 'COURSE_PREREQUISITE_CURRICULUM_WARNINGS', 'CoursePrerequisite', id, { warnings }, transaction);
    return {
      id: Number(id),
      courseId: data.courseId,
      courseCode: course.code,
      courseTitle: course.name,
      requiredCourseId: data.requiredCourseId,
      requiredCourseCode: required.code,
      requiredCourseTitle: required.name,
      type: data.type,
      minGrade: data.minGrade ?? null,
      isActive: data.isActive ?? true,
      inconsistentCurricula: warnings,
    };
  });
}

export async function updatePrerequisite(
  id: number,
  data: z.infer<typeof prerequisiteUpdateSchema>,
  actorId: number | null,
): Promise<PrerequisiteDto> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<RelationRow>(
      'SELECT * FROM course_prerequisites WHERE id = :id LIMIT 1',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new NotFoundError('Prerequisite relationship not found');
    const existing = rows[0];
    const courseId = data.courseId ?? Number(existing.course_id);
    const requiredCourseId = data.requiredCourseId ?? Number(existing.prerequisite_course_id);
    const type = data.type ?? relationType(existing.relation_type);
    const minGrade = data.minGrade !== undefined ? data.minGrade : existing.minimum_grade;
    const isActive = data.isActive ?? Boolean(existing.is_active);
    if (courseId === requiredCourseId) throw new ConflictError('A course cannot reference itself');
    await validateMinGrade(minGrade);
    const [course, required] = await Promise.all([
      getCourse(courseId, transaction),
      getCourse(requiredCourseId, transaction),
    ]);
    if (!course || !required) throw new NotFoundError('Course or required course not found');
    if (required.status === 'ARCHIVED' || !required.is_active) {
      throw new ConflictError('A prerequisite relationship cannot use an archived required course');
    }
    if (type === 'prerequisite') {
      const antirequisite = await sequelize.query<{ id: number }>(
        `SELECT id FROM course_prerequisites
         WHERE is_active = 1 AND id <> :id AND relation_type = 'ANTIREQUISITE'
           AND ((course_id = :courseId AND prerequisite_course_id = :requiredCourseId)
             OR (course_id = :requiredCourseId AND prerequisite_course_id = :courseId)) LIMIT 1`,
        { replacements: { id, courseId, requiredCourseId }, type: QueryTypes.SELECT, transaction },
      );
      if (antirequisite.length) throw new ConflictError('The same course pair cannot be both a prerequisite and an antirequisite');
      const cycle = await findCycle(courseId, requiredCourseId, transaction, id);
      if (cycle) {
        const labels = await Promise.all(cycle.map(async (node) => {
          const found = await getCourse(node, transaction);
          return found?.code ?? String(node);
        }));
        throw new ConflictError(`Prerequisite cycle detected: ${labels.join(' -> ')}`);
      }
    }
    if (type === 'antirequisite') {
      const opposite = await sequelize.query<{ id: number }>(
        `SELECT id FROM course_prerequisites
         WHERE is_active = 1 AND id <> :id
           AND ((course_id = :courseId AND prerequisite_course_id = :requiredCourseId)
             OR (course_id = :requiredCourseId AND prerequisite_course_id = :courseId))
           AND (relation_type = 'PREREQUISITE' OR relation_type = 'ANTIREQUISITE') LIMIT 1`,
        { replacements: { id, courseId, requiredCourseId }, type: QueryTypes.SELECT, transaction },
      );
      if (opposite.length) throw new ConflictError('The same course pair cannot be duplicated as a prerequisite or antirequisite');
    }
    await sequelize.query(
      `UPDATE course_prerequisites
       SET course_id = :courseId, prerequisite_course_id = :requiredCourseId,
           relation_type = :upperType, minimum_grade = :minGrade, is_active = :isActive,
           updated_by = :actorId, updated_at = NOW()
       WHERE id = :id`,
      {
        replacements: {
          id,
          courseId,
          requiredCourseId,
          upperType: typeUpper(type),
          minGrade: minGrade ?? null,
          isActive,
          actorId,
        },
        type: QueryTypes.UPDATE,
        transaction,
      },
    );
    await audit(actorId, 'COURSE_PREREQUISITE_UPDATED', 'CoursePrerequisite', id, data, transaction);
    const warnings = await inconsistentCurricula(courseId, requiredCourseId, type);
    await audit(actorId, 'COURSE_PREREQUISITE_CURRICULUM_WARNINGS', 'CoursePrerequisite', id, { warnings }, transaction);
    return {
      id,
      courseId,
      courseCode: course.code,
      courseTitle: course.name,
      requiredCourseId,
      requiredCourseCode: required.code,
      requiredCourseTitle: required.name,
      type,
      minGrade: minGrade ?? null,
      isActive,
      inconsistentCurricula: warnings,
    };
  });
}

export async function deletePrerequisite(id: number, actorId: number | null): Promise<PrerequisiteDto | null> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<RelationRow>(
      'SELECT * FROM course_prerequisites WHERE id = :id LIMIT 1',
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new NotFoundError('Prerequisite relationship not found');
    const existing = rows[0];
    const [course, required] = await Promise.all([
      getCourse(Number(existing.course_id), transaction),
      getCourse(Number(existing.prerequisite_course_id), transaction),
    ]);
    await sequelize.query(
      'DELETE FROM course_prerequisites WHERE id = :id',
      { replacements: { id }, type: QueryTypes.DELETE, transaction },
    );
    await audit(actorId, 'COURSE_PREREQUISITE_DELETED', 'CoursePrerequisite', id, {
      courseId: existing.course_id,
      requiredCourseId: existing.prerequisite_course_id,
      type: relationType(existing.relation_type),
    }, transaction);
    if (!course || !required) return null;
    return {
      id,
      courseId: Number(existing.course_id),
      courseCode: course.code,
      courseTitle: course.name,
      requiredCourseId: Number(existing.prerequisite_course_id),
      requiredCourseCode: required.code,
      requiredCourseTitle: required.name,
      type: relationType(existing.relation_type),
      minGrade: existing.minimum_grade,
      isActive: Boolean(existing.is_active),
      inconsistentCurricula: await inconsistentCurricula(
        Number(existing.course_id),
        Number(existing.prerequisite_course_id),
        relationType(existing.relation_type),
      ),
    };
  });
}

export async function dependents(courseId: number): Promise<PrerequisiteDto[]> {
  const result = await listPrerequisites(undefined, courseId, undefined, undefined, 1, 1000);
  return result.data;
}

export async function prerequisiteChain(
  courseId: number,
  depthLimit: number,
): Promise<{ tree: Record<string, unknown>; flatList: Array<{ courseId: number; depth: number }> }> {
  const visited = new Set<number>([courseId]);
  const flat: Array<{ courseId: number; depth: number }> = [];

  const build = async (id: number, depth: number): Promise<Record<string, unknown>> => {
    const courseRows = await sequelize.query<CourseRow>(
      'SELECT id, code, name, status, is_active FROM courses WHERE id = :id LIMIT 1',
      { replacements: { id }, type: QueryTypes.SELECT },
    );
    const course = courseRows[0];
    if (!course) return { courseId: id, code: null, title: null, prerequisites: [] };
    const result = await listPrerequisites(id, undefined, 'prerequisite', true, 1, 1000);
    const children = depth >= depthLimit
      ? []
      : await Promise.all(result.data
        .filter((row) => !visited.has(row.requiredCourseId))
        .map(async (row) => {
          visited.add(row.requiredCourseId);
          flat.push({ courseId: row.requiredCourseId, depth: depth + 1 });
          return build(row.requiredCourseId, depth + 1);
        }));
    return { courseId: id, code: course.code, title: course.name, prerequisites: children };
  };

  const tree = await build(courseId, 0);
  return { tree, flatList: flat };
}
