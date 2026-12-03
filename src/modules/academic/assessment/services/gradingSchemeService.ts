import { Op, QueryTypes, Transaction, type WhereOptions } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import {
  GradeScale,
  GradingAssignment,
  GradingSystem,
  GradingSystemVersion,
  ProgrammeGradingAssignment,
  ProgrammeGradingAssignmentScope,
} from '../../../../models/index.js';

export interface GradingSchemeEntryInput {
  letter: string;
  minMarks: number | null;
  maxMarks: number | null;
  gradePoints: number | null;
  isPass: boolean;
  countsInGpa: boolean;
  isSpecial: boolean;
}

export interface GradingSchemeContext {
  registrationId?: number;
  sectionId?: number;
  programId?: number;
  curriculumVersionId?: number | null;
  admissionSessionId?: number | null;
  gradingSystemVersionId?: number;
}

export interface ResolvedGradingScheme {
  gradingSystem: GradingSystem;
  version: GradingSystemVersion;
  entries: GradeScale[];
  source: 'PROGRAMME' | 'PROGRAM' | 'DEFAULT' | 'EXPLICIT';
  assignmentId: number | null;
}

interface SchemeScopeRow {
  program_id: number | null;
  curriculum_version_id: number | null;
  admission_session_id: number | null;
}

const today = (): string => new Date().toISOString().slice(0, 10);
const numberValue = (value: unknown): number => Number(value);
const systemAttributes = ['id', 'code', 'name', 'description', 'calculationMethod', 'gradePointScale', 'isActive', 'status', 'isDefault'] as const;

function entryAsInput(scale: GradeScale): GradingSchemeEntryInput {
  return {
    letter: scale.grade,
    minMarks: scale.minimumPercentage == null ? null : numberValue(scale.minimumPercentage),
    maxMarks: scale.maximumPercentage == null ? null : numberValue(scale.maximumPercentage),
    gradePoints: scale.gradePoints == null ? null : numberValue(scale.gradePoints),
    isPass: scale.isPassing,
    countsInGpa: scale.countsInGpa,
    isSpecial: scale.isSpecial,
  };
}

function percentageTicks(value: number): number | null {
  const ticks = Math.round(value * 100);
  return Math.abs(value * 100 - ticks) < 0.000001 ? ticks : null;
}

export function validateGradingEntries(entries: GradingSchemeEntryInput[], maxGradePoints: number): string[] {
  const errors: string[] = [];
  const labels = new Set<string>();
  const ranges: Array<{ min: number; max: number; letter: string; isPass: boolean }> = [];
  for (const [index, entry] of entries.entries()) {
    const label = entry.letter.trim().toLocaleUpperCase();
    if (!label) errors.push(`Entry ${index + 1} needs a grade letter`);
    if (labels.has(label)) errors.push(`Grade letter ${entry.letter} is duplicated`);
    labels.add(label);

    if (entry.isSpecial) {
      if (entry.minMarks != null || entry.maxMarks != null) errors.push(`Special grade ${entry.letter} cannot have a marks range`);
      if (entry.gradePoints != null) errors.push(`Special grade ${entry.letter} cannot have grade points`);
      if (entry.isPass) errors.push(`Special grade ${entry.letter} cannot be a passing grade`);
      if (entry.countsInGpa) errors.push(`Special grade ${entry.letter} cannot count in GPA`);
      continue;
    }

    if (entry.minMarks == null || entry.maxMarks == null) {
      errors.push(`Grade ${entry.letter} needs both minimum and maximum marks`);
      continue;
    }
    const min = percentageTicks(entry.minMarks);
    const max = percentageTicks(entry.maxMarks);
    if (min == null || max == null) errors.push(`Grade ${entry.letter} marks must use at most two decimal places`);
    if (entry.minMarks < 0 || entry.maxMarks > 100 || entry.minMarks > entry.maxMarks) {
      errors.push(`Grade ${entry.letter} must have a valid range between 0 and 100`);
    }
    if (entry.gradePoints == null || !Number.isFinite(entry.gradePoints) || entry.gradePoints < 0 || entry.gradePoints > maxGradePoints) {
      errors.push(`Grade ${entry.letter} points must be between 0 and ${maxGradePoints}`);
    }
    if (!entry.countsInGpa) errors.push(`Numeric grade ${entry.letter} must count in GPA`);
    if (min != null && max != null && min <= max) ranges.push({ min, max, letter: entry.letter, isPass: entry.isPass });
  }

  ranges.sort((left, right) => left.min - right.min);
  if (!ranges.length) errors.push('At least one numeric grade range is required');
  else {
    if (ranges[0].min !== 0) errors.push('Numeric grade ranges must begin at 0');
    if (ranges[ranges.length - 1].max !== 10000) errors.push('Numeric grade ranges must end at 100');
    for (let index = 1; index < ranges.length; index += 1) {
      const previous = ranges[index - 1];
      const current = ranges[index];
      if (current.min <= previous.max) errors.push(`Grade ranges for ${previous.letter} and ${current.letter} overlap`);
      else if (current.min !== previous.max + 1) errors.push(`Grade ranges for ${previous.letter} and ${current.letter} have a gap`);
    }
    if (ranges.every((range) => range.isPass)) errors.push('At least one numeric grade must be failing');
  }
  return [...new Set(errors)];
}

export async function gradingSchemeResultUsageCount(systemId: number, transaction?: Transaction): Promise<number> {
  const [row] = await sequelize.query<{ used_count: number | string }>(
    `SELECT
       (SELECT COUNT(*) FROM academic_result_records r
        JOIN grading_system_versions v ON v.id = r.grading_system_version_id
        WHERE v.grading_system_id = :systemId AND r.status IN ('APPROVED', 'PUBLISHED')) +
       (SELECT COUNT(*) FROM student_course_registrations r
        JOIN grading_system_versions v ON v.id = r.grading_system_version_id
        WHERE v.grading_system_id = :systemId AND r.grade IS NOT NULL
          AND r.status IN ('COMPLETED', 'FAILED')) AS used_count`,
    { replacements: { systemId }, type: QueryTypes.SELECT, transaction },
  );
  return Number(row?.used_count ?? 0);
}

export async function legacyUntrackedGradingResultCount(transaction?: Transaction): Promise<number> {
  const [row] = await sequelize.query<{ result_count: number | string }>(
    `SELECT
       (SELECT COUNT(*) FROM academic_result_records
        WHERE status IN ('APPROVED', 'PUBLISHED') AND grading_system_version_id IS NULL) +
       (SELECT COUNT(*) FROM student_course_registrations
        WHERE grade IS NOT NULL AND status IN ('COMPLETED', 'FAILED')
          AND grading_system_version_id IS NULL) AS result_count`,
    { type: QueryTypes.SELECT, transaction },
  );
  return Number(row?.result_count ?? 0);
}

async function assignmentCount(versionIds: number[], transaction?: Transaction): Promise<number> {
  if (!versionIds.length) return 0;
  const [programmeAssignments, legacyAssignments] = await Promise.all([
    ProgrammeGradingAssignment.count({ where: { gradingSystemVersionId: versionIds }, transaction }),
    GradingAssignment.count({ where: { gradingSystemVersionId: versionIds }, transaction }),
  ]);
  return programmeAssignments + legacyAssignments;
}

export async function gradingSchemeAssignmentCount(systemId: number, transaction?: Transaction): Promise<number> {
  const versions = await GradingSystemVersion.findAll({
    where: { gradingSystemId: systemId },
    attributes: ['id'],
    transaction,
  });
  return assignmentCount(versions.map((version) => version.id), transaction);
}

async function schemeVersions(systemId: number, transaction?: Transaction): Promise<GradingSystemVersion[]> {
  return GradingSystemVersion.findAll({
    where: { gradingSystemId: systemId },
    include: [{ model: GradeScale, as: 'gradeScales', order: [['displayOrder', 'ASC']] }],
    order: [['versionNumber', 'DESC']],
    transaction,
  });
}

function presentScheme(system: GradingSystem, versions: GradingSystemVersion[], usedByCount: number, resultUsageCount: number, legacyUntrackedResultCount: number): Record<string, unknown> {
  const version = versions[0] ?? null;
  const scales = version ? version.get('gradeScales') as GradeScale[] : [];
  return {
    id: system.id,
    code: system.code,
    name: system.name,
    status: system.status,
    isDefault: system.isDefault,
    maxGradePoints: system.gradePointScale == null ? null : numberValue(system.gradePointScale),
    notes: system.description,
    usedByCount,
    resultUsageCount,
    legacyUntrackedResultCount,
    version: version ? {
      id: version.id,
      versionNumber: version.versionNumber,
      effectiveFrom: version.effectiveFrom,
      effectiveUntil: version.effectiveUntil,
      status: version.status,
    } : null,
    entries: scales.map(entryAsInput),
  };
}

export async function listGradingSchemes(input: {
  search?: string;
  status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  page: number;
  pageSize: number;
}): Promise<{ rows: Record<string, unknown>[]; count: number }> {
  const where: WhereOptions = {
    ...(input.status ? { status: input.status } : {}),
    ...(input.search ? { [Op.or]: [{ name: { [Op.like]: `%${input.search}%` } }, { code: { [Op.like]: `%${input.search}%` } }] } : {}),
  };
  const result = await GradingSystem.findAndCountAll({
    where,
    attributes: [...systemAttributes],
    order: [['name', 'ASC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  const legacyUntrackedResults = await legacyUntrackedGradingResultCount();
  const rows = await Promise.all(result.rows.map(async (system) => {
    const versions = await schemeVersions(system.id);
    const versionIds = versions.map((version) => version.id);
    const [usedByCount, resultUsageCount] = await Promise.all([
      assignmentCount(versionIds),
      gradingSchemeResultUsageCount(system.id),
    ]);
    return presentScheme(system, versions, usedByCount, resultUsageCount, legacyUntrackedResults);
  }));
  return { rows, count: result.count };
}

export async function getGradingScheme(id: number): Promise<Record<string, unknown>> {
  const system = await GradingSystem.findByPk(id, { attributes: [...systemAttributes] });
  if (!system) throw new NotFoundError('Grading scheme not found');
  const versions = await schemeVersions(system.id);
  const versionIds = versions.map((version) => version.id);
  const [usedByCount, resultUsageCount, legacyUntrackedResults] = await Promise.all([
    assignmentCount(versionIds),
    gradingSchemeResultUsageCount(system.id),
    legacyUntrackedGradingResultCount(),
  ]);
  return presentScheme(
    system,
    versions,
    usedByCount,
    resultUsageCount,
    legacyUntrackedResults,
  );
}

async function loadVersion(versionId: number, source: ResolvedGradingScheme['source'], assignmentId: number | null, transaction?: Transaction): Promise<ResolvedGradingScheme> {
  const version = await GradingSystemVersion.findByPk(versionId, { transaction });
  if (!version || !(source === 'EXPLICIT'
    ? ['PUBLISHED', 'SUPERSEDED', 'ARCHIVED'].includes(version.status)
    : ['PUBLISHED', 'SUPERSEDED'].includes(version.status))) {
    throw new ConflictError('The assigned grading version is not published');
  }
  const gradingSystem = await GradingSystem.findByPk(version.gradingSystemId, { transaction });
  if (!gradingSystem || (source !== 'EXPLICIT' && (gradingSystem.status !== 'ACTIVE' || !gradingSystem.isActive))) {
    throw new ConflictError('The assigned grading scheme is not active');
  }
  const entries = await GradeScale.findAll({ where: { gradingSystemVersionId: version.id }, order: [['displayOrder', 'ASC']], transaction });
  if (!entries.length) throw new ConflictError('The assigned grading scheme has no grade entries');
  return { gradingSystem, version, entries, source, assignmentId };
}

export async function resolveGradingScheme(context: GradingSchemeContext, transaction?: Transaction): Promise<ResolvedGradingScheme> {
  if (context.gradingSystemVersionId) {
    return loadVersion(context.gradingSystemVersionId, 'EXPLICIT', null, transaction);
  }
  let scope: SchemeScopeRow | undefined;
  if (context.registrationId) {
    [scope] = await sequelize.query<SchemeScopeRow>(
      `SELECT co.program_id, co.curriculum_version_id,
              COALESCE(ar.admission_session_id, co.admission_session_id) AS admission_session_id
       FROM student_course_registrations r
       JOIN course_offerings co ON co.id = r.course_offering_id
       LEFT JOIN student_admission_records ar ON ar.id = r.student_admission_record_id
       WHERE r.id = :registrationId LIMIT 1`,
      { replacements: { registrationId: context.registrationId }, type: QueryTypes.SELECT, transaction },
    );
    if (!scope) throw new NotFoundError('Course registration not found');
  } else if (context.sectionId) {
    [scope] = await sequelize.query<SchemeScopeRow>(
      `SELECT co.program_id, co.curriculum_version_id, co.admission_session_id
       FROM course_offering_sections s
       JOIN course_offerings co ON co.id = s.offering_id
       WHERE s.id = :sectionId LIMIT 1`,
      { replacements: { sectionId: context.sectionId }, type: QueryTypes.SELECT, transaction },
    );
    if (!scope) throw new NotFoundError('Course section not found');
  }

  const programId = context.programId ?? scope?.program_id ?? undefined;
  const curriculumVersionId = context.curriculumVersionId ?? scope?.curriculum_version_id ?? null;
  const admissionSessionId = context.admissionSessionId ?? scope?.admission_session_id ?? null;

  if (programId) {
    const programmeAssignment = await ProgrammeGradingAssignment.findOne({
      where: {
        programId,
        endedAt: null,
        ...(admissionSessionId
          ? { [Op.or]: [{ admissionSessionId }, { admissionSessionId: null }] }
          : { admissionSessionId: null }),
      },
      order: [['admissionSessionId', 'DESC'], ['createdAt', 'DESC']],
      transaction,
    });
    if (programmeAssignment) {
      const scopeRecord = await ProgrammeGradingAssignmentScope.findOne({
        where: { assignmentId: programmeAssignment.id },
        transaction,
      });
      if (!scopeRecord) throw new ConflictError('The programme grading assignment has no active scope record');
      return loadVersion(programmeAssignment.gradingSystemVersionId, 'PROGRAMME', programmeAssignment.id, transaction);
    }

    const assignmentWhere: WhereOptions = {
      programId,
      ...(curriculumVersionId
        ? { [Op.or]: [{ curriculumVersionId }, { curriculumVersionId: null }] }
        : { curriculumVersionId: null }),
    };
    const legacyAssignment = await GradingAssignment.findOne({
      where: assignmentWhere,
      order: [['curriculumVersionId', 'DESC']],
      transaction,
    });
    if (legacyAssignment) return loadVersion(legacyAssignment.gradingSystemVersionId, 'PROGRAM', legacyAssignment.id, transaction);
  }

  const defaults = await GradingSystem.findAll({
    where: { isDefault: true, status: 'ACTIVE', isActive: true },
    attributes: [...systemAttributes],
    transaction,
  });
  if (defaults.length !== 1) throw new ConflictError('Exactly one active default grading scheme must be configured');
  const version = await GradingSystemVersion.findOne({
    where: {
      gradingSystemId: defaults[0].id,
      status: 'PUBLISHED',
      effectiveFrom: { [Op.lte]: today() },
      [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today() } }],
    },
    order: [['effectiveFrom', 'DESC'], ['versionNumber', 'DESC']],
    transaction,
  });
  if (!version) throw new ConflictError('The default grading scheme has no effective published version');
  return loadVersion(version.id, 'DEFAULT', null, transaction);
}

export function gradeForPercentage(scheme: ResolvedGradingScheme, percentage: number): GradeScale {
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) throw new ConflictError('Marks must be between 0 and 100');
  const scale = scheme.entries.find((entry) => !entry.isSpecial
    && entry.minimumPercentage != null
    && entry.maximumPercentage != null
    && numberValue(entry.minimumPercentage) <= percentage
    && numberValue(entry.maximumPercentage) >= percentage);
  if (!scale) throw new ConflictError(`No grade entry in scheme "${scheme.gradingSystem.name}" covers ${percentage}%`);
  return scale;
}

export async function createGradingScheme(input: {
  code: string;
  name: string;
  maxGradePoints: number;
  notes?: string | null;
  effectiveFrom?: string;
}, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    if (await GradingSystem.findOne({ where: { [Op.or]: [{ code: input.code }, { name: input.name }] }, transaction })) {
      throw new ConflictError('A grading scheme with this code or name already exists');
    }
    const system = await GradingSystem.create({
      code: input.code,
      name: input.name,
      description: input.notes ?? null,
      calculationMethod: 'GPA',
      gradePointScale: input.maxGradePoints,
      isActive: false,
      status: 'INACTIVE',
      isDefault: false,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    await GradingSystemVersion.create({
      gradingSystemId: system.id,
      versionNumber: 1,
      effectiveFrom: input.effectiveFrom ?? today(),
      effectiveUntil: null,
      status: 'DRAFT',
      isDefault: false,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    return getSchemeInTransaction(system, transaction);
  });
}

async function getSchemeInTransaction(system: GradingSystem, transaction: Transaction): Promise<Record<string, unknown>> {
  const versions = await schemeVersions(system.id, transaction);
  const versionIds = versions.map((version) => version.id);
  const [usedByCount, resultUsageCount, legacyUntrackedResults] = await Promise.all([
    assignmentCount(versionIds, transaction),
    gradingSchemeResultUsageCount(system.id, transaction),
    legacyUntrackedGradingResultCount(transaction),
  ]);
  return presentScheme(
    system,
    versions,
    usedByCount,
    resultUsageCount,
    legacyUntrackedResults,
  );
}

export async function updateGradingScheme(id: number, input: {
  code?: string;
  name?: string;
  maxGradePoints?: number;
  notes?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
}, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const system = await GradingSystem.findByPk(id, { transaction, lock: Transaction.LOCK.UPDATE });
    if (!system) throw new NotFoundError('Grading scheme not found');
    if (await gradingSchemeResultUsageCount(system.id, transaction) > 0) throw new ConflictError('A grading scheme used by approved or published results is read-only; clone it to make changes');
    if (await legacyUntrackedGradingResultCount(transaction) > 0) throw new ConflictError('Legacy published results do not record their grading scheme; existing schemes cannot be modified safely');
    if (input.code || input.name) {
      const duplicate = await GradingSystem.findOne({
        where: {
          id: { [Op.ne]: id },
          [Op.or]: [
            ...(input.code ? [{ code: input.code }] : []),
            ...(input.name ? [{ name: input.name }] : []),
          ],
        },
        transaction,
      });
      if (duplicate) throw new ConflictError('A grading scheme with this code or name already exists');
    }
    if (input.status === 'INACTIVE') {
      if (system.isDefault) throw new ConflictError('Choose another default grading scheme before deactivating this one');
      const versions = await schemeVersions(system.id, transaction);
      if (await assignmentCount(versions.map((version) => version.id), transaction) > 0) {
        throw new ConflictError('A grading scheme assigned to a programme cannot be deactivated');
      }
    }
    if (input.status === 'ACTIVE') {
      const published = await GradingSystemVersion.findOne({ where: { gradingSystemId: id, status: 'PUBLISHED' }, order: [['versionNumber', 'DESC']], transaction });
      if (!published) throw new ConflictError('Publish a valid grading version before activating this scheme');
      const scales = await GradeScale.findAll({ where: { gradingSystemVersionId: published.id }, transaction });
      const errors = validateGradingEntries(scales.map(entryAsInput), numberValue(input.maxGradePoints ?? system.gradePointScale ?? 0));
      if (errors.length) throw new ConflictError('The grading scheme cannot be activated until its entries are valid', 409, errors);
    }
    await system.update({
      ...(input.code !== undefined ? { code: input.code } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.maxGradePoints !== undefined ? { gradePointScale: input.maxGradePoints } : {}),
      ...(input.notes !== undefined ? { description: input.notes } : {}),
      ...(input.status ? { status: input.status, isActive: input.status === 'ACTIVE' } : {}),
      updatedBy: actorId,
    }, { transaction });
    return getSchemeInTransaction(system, transaction);
  });
}

export async function replaceGradingSchemeEntries(id: number, entries: GradingSchemeEntryInput[]): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const system = await GradingSystem.findByPk(id, { transaction, lock: Transaction.LOCK.UPDATE });
    if (!system) throw new NotFoundError('Grading scheme not found');
    if (await gradingSchemeResultUsageCount(system.id, transaction) > 0) throw new ConflictError('A grading scheme used by approved or published results is read-only; clone it to make changes');
    if (await legacyUntrackedGradingResultCount(transaction) > 0) throw new ConflictError('Legacy published results do not record their grading scheme; existing schemes cannot be modified safely');
    const version = await GradingSystemVersion.findOne({
      where: { gradingSystemId: id, status: { [Op.in]: ['DRAFT', 'REJECTED'] } },
      order: [['versionNumber', 'DESC']],
      transaction,
      lock: Transaction.LOCK.UPDATE,
    });
    if (!version) throw new ConflictError('This scheme has no editable draft version; clone it before changing grade entries');
    const errors = validateGradingEntries(entries, numberValue(system.gradePointScale ?? 0));
    if (errors.length) throw new ConflictError('Grade entries are invalid', 409, errors);
    await GradeScale.destroy({ where: { gradingSystemVersionId: version.id }, transaction });
    await GradeScale.bulkCreate(entries.map((entry, index) => ({
      gradingSystemVersionId: version.id,
      grade: entry.letter.trim(),
      minimumPercentage: entry.minMarks,
      maximumPercentage: entry.maxMarks,
      gradePoints: entry.gradePoints,
      isPassing: entry.isPass,
      countsInGpa: entry.countsInGpa,
      isSpecial: entry.isSpecial,
      displayOrder: index + 1,
    })), { transaction });
    return getSchemeInTransaction(system, transaction);
  });
}

export async function validateGradingScheme(id: number): Promise<{ isValid: boolean; errors: string[]; versionId: number | null }> {
  const system = await GradingSystem.findByPk(id);
  if (!system) throw new NotFoundError('Grading scheme not found');
  const version = await GradingSystemVersion.findOne({ where: { gradingSystemId: id }, order: [['versionNumber', 'DESC']] });
  if (!version) return { isValid: false, errors: ['The grading scheme has no version'], versionId: null };
  const scales = await GradeScale.findAll({ where: { gradingSystemVersionId: version.id } });
  const errors = validateGradingEntries(scales.map(entryAsInput), numberValue(system.gradePointScale ?? 0));
  return { isValid: errors.length === 0, errors, versionId: version.id };
}

export async function cloneGradingScheme(id: number, input: {
  code: string;
  name: string;
  effectiveFrom?: string;
}, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const source = await GradingSystem.findByPk(id, { transaction });
    if (!source) throw new NotFoundError('Grading scheme not found');
    if (await GradingSystem.findOne({ where: { [Op.or]: [{ code: input.code }, { name: input.name }] }, transaction })) {
      throw new ConflictError('A grading scheme with this code or name already exists');
    }
    const sourceVersion = await GradingSystemVersion.findOne({ where: { gradingSystemId: id }, order: [['versionNumber', 'DESC']], transaction });
    if (!sourceVersion) throw new ConflictError('The source grading scheme has no version to clone');
    const sourceEntries = await GradeScale.findAll({ where: { gradingSystemVersionId: sourceVersion.id }, order: [['displayOrder', 'ASC']], transaction });
    const clone = await GradingSystem.create({
      code: input.code,
      name: input.name,
      description: source.description,
      calculationMethod: source.calculationMethod,
      gradePointScale: source.gradePointScale,
      isActive: false,
      status: 'INACTIVE',
      isDefault: false,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    const version = await GradingSystemVersion.create({
      gradingSystemId: clone.id,
      versionNumber: 1,
      effectiveFrom: input.effectiveFrom ?? today(),
      effectiveUntil: null,
      status: 'DRAFT',
      isDefault: false,
      repeatedCourseRule: sourceVersion.repeatedCourseRule,
      failedCourseRule: sourceVersion.failedCourseRule,
      transferredCreditRule: sourceVersion.transferredCreditRule,
      incompleteGradeRule: sourceVersion.incompleteGradeRule,
      calculationPrecision: sourceVersion.calculationPrecision,
      roundingMode: sourceVersion.roundingMode,
      changeSummary: `Cloned from ${source.code}`,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    if (sourceEntries.length) {
      await GradeScale.bulkCreate(sourceEntries.map((entry) => ({
        gradingSystemVersionId: version.id,
        grade: entry.grade,
        minimumPercentage: entry.minimumPercentage,
        maximumPercentage: entry.maximumPercentage,
        gradePoints: entry.gradePoints,
        description: entry.description,
        isPassing: entry.isPassing,
        displayOrder: entry.displayOrder,
        isSpecial: entry.isSpecial,
        countsInGpa: entry.countsInGpa,
      })), { transaction });
    }
    return getSchemeInTransaction(clone, transaction);
  });
}

export async function setDefaultGradingScheme(id: number, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const systems = await GradingSystem.findAll({ transaction, lock: Transaction.LOCK.UPDATE });
    const system = systems.find((item) => item.id === id);
    if (!system) throw new NotFoundError('Grading scheme not found');
    if (system.status !== 'ACTIVE' || !system.isActive) throw new ConflictError('Only an active grading scheme can be the default');
    const version = await GradingSystemVersion.findOne({
      where: {
        gradingSystemId: id,
        status: 'PUBLISHED',
        effectiveFrom: { [Op.lte]: today() },
        [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today() } }],
      },
      order: [['effectiveFrom', 'DESC'], ['versionNumber', 'DESC']],
      transaction,
      lock: Transaction.LOCK.UPDATE,
    });
    if (!version) throw new ConflictError('The scheme needs an effective published version before it can be the default');
    const scales = await GradeScale.findAll({ where: { gradingSystemVersionId: version.id }, transaction });
    const errors = validateGradingEntries(scales.map(entryAsInput), numberValue(system.gradePointScale ?? 0));
    if (errors.length) throw new ConflictError('The scheme cannot be the default until its entries are valid', 409, errors);
    await GradingSystem.update({ isDefault: false, updatedBy: actorId }, { where: { isDefault: true }, transaction });
    await GradingSystemVersion.update({ isDefault: false, updatedBy: actorId }, { where: { isDefault: true }, transaction });
    await system.update({ isDefault: true, updatedBy: actorId }, { transaction });
    await version.update({ isDefault: true, updatedBy: actorId }, { transaction });
    return getSchemeInTransaction(system, transaction);
  });
}

export async function archiveGradingScheme(id: number, actorId: number | null): Promise<Record<string, unknown>> {
  return sequelize.transaction(async (transaction) => {
    const system = await GradingSystem.findByPk(id, { transaction, lock: Transaction.LOCK.UPDATE });
    if (!system) throw new NotFoundError('Grading scheme not found');
    if (system.isDefault) throw new ConflictError('Choose another default grading scheme before archiving this one');
    const versions = await schemeVersions(system.id, transaction);
    if (await assignmentCount(versions.map((version) => version.id), transaction) > 0) {
      throw new ConflictError('A grading scheme assigned to a programme cannot be archived');
    }
    await system.update({ status: 'ARCHIVED', isActive: false, updatedBy: actorId }, { transaction });
    return getSchemeInTransaction(system, transaction);
  });
}

export async function deleteGradingScheme(id: number): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const system = await GradingSystem.findByPk(id, { transaction, lock: Transaction.LOCK.UPDATE });
    if (!system) throw new NotFoundError('Grading scheme not found');
    if (system.isDefault) throw new ConflictError('The default grading scheme cannot be deleted');
    const versions = await GradingSystemVersion.findAll({ where: { gradingSystemId: id }, transaction, lock: Transaction.LOCK.UPDATE });
    const versionIds = versions.map((version) => version.id);
    if (await gradingSchemeResultUsageCount(id, transaction) > 0) throw new ConflictError('A grading scheme referenced by approved or published results cannot be deleted');
    if (await legacyUntrackedGradingResultCount(transaction) > 0) throw new ConflictError('Legacy published results do not record their grading scheme; existing schemes cannot be deleted safely');
    if (await assignmentCount(versionIds, transaction) > 0) throw new ConflictError('A grading scheme assigned to a programme cannot be deleted');
    const [gpaSnapshotRow] = versionIds.length ? await sequelize.query<{ usage_count: number | string }>(
      'SELECT COUNT(*) AS usage_count FROM student_gpa_snapshots WHERE grading_system_version_id IN (:versionIds)',
      { replacements: { versionIds }, type: QueryTypes.SELECT, transaction },
    ) : [{ usage_count: 0 }];
    const [resultRows] = versionIds.length ? await sequelize.query<{ usage_count: number | string }>(
      `SELECT
         (SELECT COUNT(*) FROM academic_result_records WHERE grading_system_version_id IN (:versionIds)) +
         (SELECT COUNT(*) FROM student_course_registrations WHERE grading_system_version_id IN (:versionIds)) AS usage_count`,
      { replacements: { versionIds }, type: QueryTypes.SELECT, transaction },
    ) : [{ usage_count: 0 }];
    if (Number(gpaSnapshotRow?.usage_count ?? 0) > 0 || Number(resultRows?.usage_count ?? 0) > 0) throw new ConflictError('A grading scheme referenced by academic records cannot be deleted');
    if (versionIds.length) {
      await GradeScale.destroy({ where: { gradingSystemVersionId: versionIds }, transaction });
      await sequelize.query('DELETE FROM grading_version_history WHERE grading_system_version_id IN (:versionIds)', {
        replacements: { versionIds }, type: QueryTypes.DELETE, transaction,
      });
      await GradingSystemVersion.destroy({ where: { id: versionIds }, transaction });
    }
    await system.destroy({ transaction });
  });
}

export async function lookupGradingSchemes(search?: string): Promise<Array<{ id: number; code: string; name: string; status: string; isDefault: boolean }>> {
  const rows = await GradingSystem.findAll({
    where: {
      status: 'ACTIVE',
      ...(search ? { [Op.or]: [{ code: { [Op.like]: `%${search}%` } }, { name: { [Op.like]: `%${search}%` } }] } : {}),
    },
    attributes: ['id', 'code', 'name', 'status', 'isDefault'],
    order: [['name', 'ASC']],
  });
  return rows.map((row) => row.toJSON());
}

export async function convertWithGradingScheme(id: number, percentage: number): Promise<Record<string, unknown>> {
  const system = await GradingSystem.findByPk(id);
  if (!system) throw new NotFoundError('Grading scheme not found');
  if (system.status !== 'ACTIVE' || !system.isActive) throw new ConflictError('Only an active grading scheme can convert marks');
  const version = await GradingSystemVersion.findOne({
    where: { gradingSystemId: id, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: today() }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today() } }] },
    order: [['effectiveFrom', 'DESC'], ['versionNumber', 'DESC']],
  });
  if (!version) throw new ConflictError('The grading scheme has no effective published version');
  const scheme = await loadVersion(version.id, 'EXPLICIT', null);
  const entry = gradeForPercentage(scheme, percentage);
  return { schemeId: system.id, versionId: version.id, percentage, ...entryAsInput(entry) };
}
