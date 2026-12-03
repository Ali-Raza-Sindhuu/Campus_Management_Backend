import { QueryTypes, UniqueConstraintError, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { CloPloMapping, ProgramLearningOutcome } from '../models/academicStructure.js';
import { Program } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';

export interface CloPloMappingInput {
  cloId: number;
  ploId: number;
  level: number;
}

function isUniqueError(error: unknown): boolean {
  return error instanceof UniqueConstraintError
    || (typeof error === 'object' && error !== null && 'name' in error
      && (error as { name?: string }).name === 'SequelizeUniqueConstraintError');
}

async function ensureProgram(programId: number): Promise<void> {
  if (!(await Program.findByPk(programId))) throw new NotFoundError('Program not found');
}

export async function listProgramLearningOutcomes(
  programId: number,
  status?: 'ACTIVE' | 'ARCHIVED',
): Promise<ProgramLearningOutcome[]> {
  await ensureProgram(programId);
  return ProgramLearningOutcome.findAll({
    where: { programId, ...(status ? { status } : {}) },
    order: [['code', 'ASC'], ['id', 'ASC']],
  });
}

export async function createProgramLearningOutcome(
  programId: number,
  input: { code: string; title: string; description?: string | null },
  actorId: number | null,
): Promise<ProgramLearningOutcome> {
  await ensureProgram(programId);
  try {
    return await sequelize.transaction(async (transaction) => {
      const row = await ProgramLearningOutcome.create({
        programId,
        code: input.code.trim().toUpperCase(),
        title: input.title.trim(),
        description: input.description ?? null,
        status: 'ACTIVE',
        version: 0,
      }, { transaction });
      await audit(actorId, 'PROGRAM_LEARNING_OUTCOME_CREATED', 'ProgramLearningOutcome', row.id, input, transaction);
      return row;
    });
  } catch (error) {
    if (isUniqueError(error)) throw new ConflictError('PLO code already exists for this program');
    throw error;
  }
}

export async function updateProgramLearningOutcome(
  programId: number,
  ploId: number,
  expectedVersion: number,
  changes: { code?: string; title?: string; description?: string | null },
  actorId: number | null,
): Promise<ProgramLearningOutcome> {
  try {
    return await sequelize.transaction(async (transaction) => {
      const row = await ProgramLearningOutcome.findOne({
        where: { id: ploId, programId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!row) throw new NotFoundError('PLO not found for this program');
      if (row.status !== 'ACTIVE') throw new ConflictError('Archived PLOs cannot be edited');
      if (Number(row.version) !== expectedVersion) {
        throw new ConflictError('PLO was changed by another request; reload and try again');
      }
      await row.update({
        ...changes,
        ...(changes.code === undefined ? {} : { code: changes.code.trim().toUpperCase() }),
        ...(changes.title === undefined ? {} : { title: changes.title.trim() }),
        version: expectedVersion + 1,
      }, { transaction });
      await audit(actorId, 'PROGRAM_LEARNING_OUTCOME_UPDATED', 'ProgramLearningOutcome', row.id, changes, transaction);
      return row;
    });
  } catch (error) {
    if (isUniqueError(error)) throw new ConflictError('PLO code already exists for this program');
    throw error;
  }
}

export async function archiveProgramLearningOutcome(
  programId: number,
  ploId: number,
  expectedVersion: number,
  force: boolean,
  actorId: number | null,
): Promise<{ id: number; status: 'ARCHIVED'; removedMappings: number; version: number }> {
  return sequelize.transaction(async (transaction) => {
    const row = await ProgramLearningOutcome.findOne({
      where: { id: ploId, programId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) throw new NotFoundError('PLO not found for this program');
    if (row.status === 'ARCHIVED') throw new ConflictError('PLO is already archived');
    if (Number(row.version) !== expectedVersion) {
      throw new ConflictError('PLO was changed by another request; reload and try again');
    }

    const mappingCount = await CloPloMapping.count({ where: { ploId }, transaction });
    if (mappingCount && !force) {
      throw new ConflictError(`PLO has ${mappingCount} CLO mapping(s); confirm force to remove them and archive`);
    }
    if (force && mappingCount) await CloPloMapping.destroy({ where: { ploId }, transaction });
    await row.update({ status: 'ARCHIVED', version: expectedVersion + 1 }, { transaction });
    await audit(actorId, 'PROGRAM_LEARNING_OUTCOME_ARCHIVED', 'ProgramLearningOutcome', row.id, {
      removedMappings: force ? mappingCount : 0,
      force,
    }, transaction);
    return {
      id: row.id,
      status: 'ARCHIVED',
      removedMappings: force ? mappingCount : 0,
      version: expectedVersion + 1,
    };
  });
}

async function ensureCourse(courseId: number, transaction?: Transaction): Promise<void> {
  const rows = await sequelize.query<{ id: number }>(
    'SELECT id FROM courses WHERE id = :courseId LIMIT 1',
    { replacements: { courseId }, type: QueryTypes.SELECT, transaction },
  );
  if (!rows.length) throw new NotFoundError('Course not found');
}

async function validateMappingTargets(
  courseId: number,
  mappings: CloPloMappingInput[],
  transaction: Transaction,
): Promise<void> {
  if (!mappings.length) return;
  const cloIds = [...new Set(mappings.map(({ cloId }) => cloId))];
  const ploIds = [...new Set(mappings.map(({ ploId }) => ploId))];
  const clos = await sequelize.query<{ id: number; course_id: number }>(
    'SELECT id, course_id FROM course_learning_outcomes WHERE id IN (:cloIds)',
    { replacements: { cloIds }, type: QueryTypes.SELECT, transaction },
  );
  const cloById = new Map(clos.map((clo) => [Number(clo.id), Number(clo.course_id)]));
  if (cloIds.some((cloId) => !cloById.has(cloId))) throw new NotFoundError('One or more CLOs no longer exist');
  if (cloIds.some((cloId) => cloById.get(cloId) !== courseId)) {
    throw new ConflictError('Every CLO in this request must belong to the selected course');
  }

  const plos = await sequelize.query<{ id: number; program_id: number; status: 'ACTIVE' | 'ARCHIVED' }>(
    'SELECT id, program_id, status FROM program_learning_outcomes WHERE id IN (:ploIds) FOR UPDATE',
    { replacements: { ploIds }, type: QueryTypes.SELECT, transaction },
  );
  const ploById = new Map(plos.map((plo) => [Number(plo.id), {
    programId: Number(plo.program_id),
    status: plo.status,
  }]));
  if (ploIds.some((ploId) => !ploById.has(ploId))) throw new NotFoundError('One or more PLOs no longer exist');
  if (ploIds.some((ploId) => ploById.get(ploId)?.status !== 'ACTIVE')) {
    throw new ConflictError('Mappings cannot target an archived PLO');
  }

  const programIds = [...new Set(plos.map(({ program_id }) => Number(program_id)))];
  const curriculumPrograms = await sequelize.query<{ program_id: number }>(
    `SELECT DISTINCT cu.program_id
      FROM curricula cu
      JOIN curriculum_versions cv ON cv.curriculum_id = cu.id
      JOIN curriculum_semesters cs ON cs.curriculum_version_id = cv.id
      JOIN curriculum_courses cc ON cc.curriculum_semester_id = cs.id
      WHERE cu.program_id IN (:programIds) AND cc.course_id = :courseId`,
    { replacements: { programIds, courseId }, type: QueryTypes.SELECT, transaction },
  );
  const validProgramIds = new Set(curriculumPrograms.map(({ program_id }) => Number(program_id)));
  if (mappings.some(({ ploId }) => !validProgramIds.has(ploById.get(ploId)!.programId))) {
    throw new ConflictError('The CLO course must belong to a curriculum of each mapped PLO program');
  }
}

function ensureNoDuplicatePairs(mappings: CloPloMappingInput[]): void {
  const pairs = new Set<string>();
  for (const mapping of mappings) {
    const key = `${mapping.cloId}:${mapping.ploId}`;
    if (pairs.has(key)) throw new ConflictError('The request contains a duplicate CLO/PLO pair');
    pairs.add(key);
  }
}

export async function listMappingsByCourse(courseId: number): Promise<Record<string, unknown>[]> {
  await ensureCourse(courseId);
  return sequelize.query(
    `SELECT m.id, m.clo_id AS cloId, m.plo_id AS ploId, m.level, m.created_at AS createdAt, m.updated_at AS updatedAt,
        clo.code AS cloCode, clo.outcome AS cloTitle, p.program_id AS programId, p.code AS ploCode, p.title AS ploTitle
      FROM clo_plo_mappings m
      JOIN course_learning_outcomes clo ON clo.id = m.clo_id
      JOIN program_learning_outcomes p ON p.id = m.plo_id
      WHERE clo.course_id = :courseId
      ORDER BY clo.position, clo.id, p.code`,
    { replacements: { courseId }, type: QueryTypes.SELECT },
  );
}

export async function listMappingsByPlo(ploId: number): Promise<Record<string, unknown>[]> {
  if (!(await ProgramLearningOutcome.findByPk(ploId))) throw new NotFoundError('PLO not found');
  return sequelize.query(
    `SELECT m.id, m.clo_id AS cloId, m.plo_id AS ploId, m.level, m.created_at AS createdAt, m.updated_at AS updatedAt,
        clo.code AS cloCode, clo.outcome AS cloTitle, course.id AS courseId, course.code AS courseCode, course.name AS courseName
      FROM clo_plo_mappings m
      JOIN course_learning_outcomes clo ON clo.id = m.clo_id
      JOIN courses course ON course.id = clo.course_id
      WHERE m.plo_id = :ploId
      ORDER BY course.code, clo.position, clo.id`,
    { replacements: { ploId }, type: QueryTypes.SELECT },
  );
}

export async function createCloPloMapping(
  courseId: number,
  mapping: CloPloMappingInput,
  actorId: number | null,
): Promise<CloPloMapping> {
  ensureNoDuplicatePairs([mapping]);
  try {
    return await sequelize.transaction(async (transaction) => {
      await ensureCourse(courseId, transaction);
      await validateMappingTargets(courseId, [mapping], transaction);
      const row = await CloPloMapping.create({
        cloId: mapping.cloId,
        ploId: mapping.ploId,
        level: mapping.level,
      }, { transaction });
      await audit(actorId, 'CLO_PLO_MAPPING_CREATED', 'CloPloMapping', row.id, { courseId, ...mapping }, transaction);
      return row;
    });
  } catch (error) {
    if (isUniqueError(error)) throw new ConflictError('This CLO is already mapped to that PLO');
    throw error;
  }
}

export async function updateCloPloMappingLevel(
  mappingId: number,
  level: number,
  actorId: number | null,
): Promise<CloPloMapping> {
  return sequelize.transaction(async (transaction) => {
    const row = await CloPloMapping.findByPk(mappingId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new NotFoundError('CLO/PLO mapping not found');
    const plo = await ProgramLearningOutcome.findByPk(row.ploId, { transaction });
    if (!plo) throw new NotFoundError('PLO not found');
    if (plo.status !== 'ACTIVE') throw new ConflictError('Mappings cannot target an archived PLO');
    await row.update({ level }, { transaction });
    await audit(actorId, 'CLO_PLO_MAPPING_UPDATED', 'CloPloMapping', row.id, { level }, transaction);
    return row;
  });
}

export async function deleteCloPloMapping(mappingId: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const row = await CloPloMapping.findByPk(mappingId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) throw new NotFoundError('CLO/PLO mapping not found');
    await row.destroy({ transaction });
    await audit(actorId, 'CLO_PLO_MAPPING_DELETED', 'CloPloMapping', mappingId, { cloId: row.cloId, ploId: row.ploId }, transaction);
  });
}

export async function replaceCourseMappings(
  courseId: number,
  mappings: CloPloMappingInput[],
  actorId: number | null,
): Promise<{ courseId: number; mappingCount: number }> {
  ensureNoDuplicatePairs(mappings);
  return sequelize.transaction(async (transaction) => {
    await ensureCourse(courseId, transaction);
    await validateMappingTargets(courseId, mappings, transaction);
    await sequelize.query(
      `DELETE mapping FROM clo_plo_mappings mapping
        JOIN course_learning_outcomes clo ON clo.id = mapping.clo_id
        WHERE clo.course_id = :courseId`,
      { replacements: { courseId }, type: QueryTypes.DELETE, transaction },
    );
    for (const mapping of mappings) {
      await CloPloMapping.create({
        cloId: mapping.cloId,
        ploId: mapping.ploId,
        level: mapping.level,
      }, { transaction });
    }
    await audit(actorId, 'CLO_PLO_MAPPINGS_REPLACED', 'Course', courseId, { mappingCount: mappings.length }, transaction);
    return { courseId, mappingCount: mappings.length };
  });
}

export async function programCloPloCoverage(programId: number): Promise<Record<string, unknown>> {
  await ensureProgram(programId);
  const ploRows = await sequelize.query<{
    id: number; code: string; title: string; description: string | null; status: 'ACTIVE' | 'ARCHIVED';
    mapping_id: number | null; level: number | null; clo_id: number | null; clo_code: string | null; clo_title: string | null;
    course_id: number | null; course_code: string | null; course_name: string | null;
  }>(
    `SELECT p.id, p.code, p.title, p.description, p.status,
        m.id AS mapping_id, m.level, clo.id AS clo_id, clo.code AS clo_code, clo.outcome AS clo_title,
        course.id AS course_id, course.code AS course_code, course.name AS course_name
      FROM program_learning_outcomes p
      LEFT JOIN clo_plo_mappings m ON m.plo_id = p.id
      LEFT JOIN course_learning_outcomes clo ON clo.id = m.clo_id
      LEFT JOIN courses course ON course.id = clo.course_id
      WHERE p.program_id = :programId
      ORDER BY p.code, course.code, clo.position, clo.id`,
    { replacements: { programId }, type: QueryTypes.SELECT },
  );

  const ploById = new Map<number, {
    id: number; code: string; title: string; description: string | null; status: 'ACTIVE' | 'ARCHIVED';
    mappings: Array<Record<string, unknown>>;
  }>();
  for (const row of ploRows) {
    let plo = ploById.get(Number(row.id));
    if (!plo) {
      plo = {
        id: Number(row.id),
        code: row.code,
        title: row.title,
        description: row.description,
        status: row.status,
        mappings: [],
      };
      ploById.set(plo.id, plo);
    }
    if (row.mapping_id != null) {
      plo.mappings.push({
        mappingId: Number(row.mapping_id),
        level: Number(row.level),
        cloId: Number(row.clo_id),
        cloCode: row.clo_code,
        cloTitle: row.clo_title,
        courseId: Number(row.course_id),
        courseCode: row.course_code,
        courseName: row.course_name,
      });
    }
  }

  const courseRows = await sequelize.query<{
    course_id: number; course_code: string; course_name: string; clo_count: number; mapped_clo_count: number;
  }>(
    `SELECT course.id AS course_id, course.code AS course_code, course.name AS course_name,
        COUNT(DISTINCT clo.id) AS clo_count,
        COUNT(DISTINCT CASE WHEN active_plo.id IS NOT NULL THEN clo.id END) AS mapped_clo_count
      FROM curricula cu
      JOIN curriculum_versions cv ON cv.curriculum_id = cu.id
      JOIN curriculum_semesters cs ON cs.curriculum_version_id = cv.id
      JOIN curriculum_courses cc ON cc.curriculum_semester_id = cs.id
      JOIN courses course ON course.id = cc.course_id
      LEFT JOIN course_learning_outcomes clo ON clo.course_id = course.id
      LEFT JOIN clo_plo_mappings mapping ON mapping.clo_id = clo.id
      LEFT JOIN program_learning_outcomes active_plo
        ON active_plo.id = mapping.plo_id AND active_plo.program_id = cu.program_id AND active_plo.status = 'ACTIVE'
      WHERE cu.program_id = :programId
      GROUP BY course.id, course.code, course.name
      ORDER BY course.code`,
    { replacements: { programId }, type: QueryTypes.SELECT },
  );
  const courses = courseRows.map((row) => {
    const cloCount = Number(row.clo_count);
    const mappedCloCount = Number(row.mapped_clo_count);
    return {
      courseId: Number(row.course_id),
      courseCode: row.course_code,
      courseName: row.course_name,
      cloCount,
      mappedCloCount,
      unmappedCloCount: Math.max(0, cloCount - mappedCloCount),
      hasUnmappedClos: cloCount > mappedCloCount,
    };
  });
  const plos = [...ploById.values()];
  return {
    programId,
    plos: plos.map((plo) => ({ ...plo, mappingCount: plo.mappings.length })),
    unmappedPlos: plos.filter((plo) => plo.mappings.length === 0).map(({ id, code, title }) => ({ id, code, title })),
    courses,
    unmappedCourses: courses.filter((course) => course.unmappedCloCount > 0),
    attainment: null,
    extensionPoint: 'Attainment can be added later by joining published student marks to mapped CLOs.',
  };
}
