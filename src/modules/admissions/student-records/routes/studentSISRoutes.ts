import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { Op, type WhereOptions } from 'sequelize';
import { z } from 'zod';
import { config } from '../../../../config/env.js';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError } from '../../../../lib/errors.js';
import { listMeta, parseListQuery } from '../../../../lib/listQuery.js';
import { updateWithVersion } from '../../../../lib/concurrency.js';
import { requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { AdmissionSession, CurriculumVersion, Program, Role, StudentGuardian, StudentProfile, StudentsUser, User } from '../../../../models/index.js';
import { StudentAdmissionRecord } from '../models/admissionManagement.js';
import { ProgrammeCohort, ProgrammeCohortSection } from '../../../academic/index.js';
import { AdmissionEnrollment } from '../../applications/models/admissionWorkflow.js';
import { StudentCourseRegistration } from '../../../academic/index.js';
import { StudentMark } from '../../../examination/index.js';
import { StudentCohortHistory, StudentDisciplineCase, StudentDocument, StudentEmergencyContact, StudentStatus, StudentStatusHistory } from '../../../../models/studentSIS.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { getStudentStatus } from '../../../../services/studentStatus.js';
import { getStudentActivationSummary } from '../services/activationSummary.js';

const router = Router();
const admin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];
const student = [requireAuth, requireRoles('STUDENT')];
const statuses = ['ACTIVE', 'FROZEN', 'ON_LEAVE', 'SUSPENDED', 'WITHDRAWN', 'DISMISSED', 'GRADUATED', 'INACTIVE'] as const;
const statusTransitions: Record<typeof statuses[number], readonly typeof statuses[number][]> = {
  ACTIVE: ['FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED'],
  FROZEN: ['ACTIVE', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED'],
  ON_LEAVE: ['ACTIVE', 'FROZEN', 'WITHDRAWN', 'DISMISSED'],
  SUSPENDED: ['ACTIVE', 'DISMISSED', 'WITHDRAWN'],
  WITHDRAWN: ['ACTIVE'],
  DISMISSED: [],
  GRADUATED: [],
  INACTIVE: [],
};
const privateRoot = resolve(process.cwd(), 'storage', 'private', 'students');
const idSchema = z.string().regex(/^\d+$/).transform(Number).refine((value) => Number.isSafeInteger(value) && value > 0);
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const parseId = (request: Request, response: Response, key: string): number | null => {
  const parsed = idSchema.safeParse(request.params[key]);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: `Invalid ${key}`, errors: parsed.error.issues });
    return null;
  }
  return parsed.data;
};
const fail = (response: Response, statusCode: number, message: string, errors: unknown[] = []): void => {
  response.status(statusCode).json({ success: false, message, errors });
};
const profileSchema = z.object({
  version: z.number().int().nonnegative(),
  firstName: z.string().trim().max(80).nullable().optional(),
  middleName: z.string().trim().max(80).nullable().optional(),
  lastName: z.string().trim().max(80).nullable().optional(),
  fatherName: z.string().trim().max(150).nullable().optional(),
  dateOfBirth: z.string().date().nullable().optional(),
  cnic: z.string().trim().max(30).nullable().optional(),
  gender: z.string().trim().max(30).nullable().optional(),
  nationality: z.string().trim().max(80).nullable().optional(),
  address: z.string().max(5000).nullable().optional(),
  permanentAddress: z.string().max(5000).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  stateProvince: z.string().trim().max(100).nullable().optional(),
  postalCode: z.string().trim().max(20).nullable().optional(),
  country: z.string().trim().max(80).nullable().optional(),
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'version'), { message: 'At least one profile field is required' });
const guardianSchema = z.object({
  guardianName: z.string().trim().min(1).max(150),
  relationship: z.string().trim().min(1).max(60),
  phone: z.string().trim().min(1).max(30),
  occupation: z.string().trim().max(100).nullable().optional(),
  address: z.string().max(2000).nullable().optional(),
}).strict();
const emergencyContactSchema = z.object({
  name: z.string().trim().min(1).max(150),
  relationship: z.string().trim().min(1).max(60),
  phone: z.string().trim().min(1).max(30),
  email: z.string().trim().email().max(190).nullable().optional(),
  address: z.string().max(2000).nullable().optional(),
  isPrimary: z.boolean().optional(),
}).strict();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxFileSize, files: 1 },
  fileFilter: (_request, file, callback) => callback(null, ['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)),
});

User.hasOne(StudentAdmissionRecord, { foreignKey: 'studentUserId', as: 'admissionRecord' });
StudentAdmissionRecord.belongsTo(User, { foreignKey: 'studentUserId', as: 'user' });
User.hasOne(StudentStatus, { foreignKey: 'studentUserId', as: 'sisStatus' });
StudentStatus.belongsTo(User, { foreignKey: 'studentUserId', as: 'user' });

async function findStudent(userId: number) {
  const [user, account] = await Promise.all([
    User.findByPk(userId, { attributes: ['id', 'name', 'email', 'phone', 'isActive', 'version'] }),
    StudentsUser.findOne({ where: { userId } }),
  ]);
  return user && account ? { user, account } : null;
}

async function getStudentAcademicContext(userId: number) {
  const record = await StudentAdmissionRecord.findOne({ where: { studentUserId: userId } });
  if (!record) {
    return { programme: null, cohort: null, section: null, curriculumVersion: null };
  }
  const [program, cohort, curriculumVersion, section, intake] = await Promise.all([
    Program.findByPk(record.programId),
    record.cohortId ? ProgrammeCohort.findByPk(record.cohortId) : null,
    record.curriculumVersionId ? CurriculumVersion.findByPk(record.curriculumVersionId) : null,
    record.sectionId && record.cohortId
      ? ProgrammeCohortSection.findOne({ where: { id: record.sectionId, cohortId: record.cohortId } })
      : null,
    record.admissionSessionId ? AdmissionSession.findByPk(record.admissionSessionId) : null,
  ]);
  return {
    programme: program ? { id: program.id, code: program.code, name: program.name } : null,
    cohort: cohort
      ? { id: cohort.id, name: cohort.name, intake: intake?.name ?? null }
      : null,
    section: section
      ? { id: section.id, code: section.sectionCode, name: section.sectionName }
      : null,
    curriculumVersion: curriculumVersion
      ? { id: curriculumVersion.id, versionNumber: curriculumVersion.versionNumber, status: curriculumVersion.status }
      : null,
  };
}

function studentListQuery(request: Request) {
  return parseListQuery(request, {
    sortFields: ['id', 'name', 'email', 'createdAt'],
    defaultSort: [['id', 'DESC']],
    filters: z.object({
      programId: z.coerce.number().int().positive().optional(),
      cohortId: z.coerce.number().int().positive().optional(),
      intake: z.coerce.number().int().positive().optional(),
      status: z.enum(statuses).optional(),
    }).strict(),
  });
}

router.get('/admin/students', ...admin, async (request, response) => {
  const query = studentListQuery(request);
  const role = await Role.findOne({ where: { name: 'STUDENT' } });
  if (!role) return fail(response, 503, 'Student role is not configured');
  const where: WhereOptions = { roleId: role.id };
  if (query.q) {
    Object.assign(where, {
      [Op.or]: [
        { name: { [Op.like]: `%${query.q}%` } },
        { email: { [Op.like]: `%${query.q}%` } },
        { '$studentProfile.firstName$': { [Op.like]: `%${query.q}%` } },
        { '$studentProfile.lastName$': { [Op.like]: `%${query.q}%` } },
        { '$studentAccount.studentNumber$': { [Op.like]: `%${query.q}%` } },
        { '$studentAccount.rollNumber$': { [Op.like]: `%${query.q}%` } },
      ],
    });
  }
  const admissionWhere = {
    ...(query.filters.programId ? { programId: query.filters.programId } : {}),
    ...(query.filters.cohortId ? { cohortId: query.filters.cohortId } : {}),
    ...(query.filters.intake ? { admissionSessionId: query.filters.intake } : {}),
  };
  const result = await User.findAndCountAll({
    where,
    attributes: ['id', 'name', 'email', 'phone', 'isActive', 'version', 'createdAt'],
    include: [
      { model: StudentProfile, as: 'studentProfile', required: false },
      { model: StudentsUser, as: 'studentAccount', required: true, attributes: ['studentNumber', 'rollNumber', 'universityEmail', 'accountStatus'] },
      { model: StudentAdmissionRecord, as: 'admissionRecord', required: Object.keys(admissionWhere).length > 0, ...(Object.keys(admissionWhere).length ? { where: admissionWhere } : {}) },
      { model: StudentStatus, as: 'sisStatus', required: Boolean(query.filters.status), ...(query.filters.status ? { where: { status: query.filters.status } } : {}) },
    ],
    distinct: true,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  response.json({ success: true, message: 'Students retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

router.get('/admin/students/:studentId/summary', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const studentAccount = await findStudent(userId);
  if (!studentAccount) return fail(response, 404, 'Student not found');
  const [profile, status, record, registrations, results, enrollment] = await Promise.all([
    StudentProfile.findOne({ where: { userId } }),
    getStudentStatus(userId),
    StudentAdmissionRecord.findOne({ where: { studentUserId: userId } }),
    StudentCourseRegistration.count({ where: { studentUserId: userId } }),
    StudentMark.count({ where: { studentUserId: userId, status: 'PUBLISHED' } }),
    AdmissionEnrollment.findOne({ where: { studentUserId: userId } }),
  ]);
  const [program, cohort, curriculumVersion] = record ? await Promise.all([
    Program.findByPk(record.programId),
    record.cohortId ? ProgrammeCohort.findByPk(record.cohortId) : null,
    record.curriculumVersionId ? CurriculumVersion.findByPk(record.curriculumVersionId) : null,
  ]) : [null, null, null];
  response.json({
    success: true,
    message: 'Student summary retrieved',
    data: {
      user: studentAccount.user,
      account: studentAccount.account,
      profile,
      status,
      program: program ? { id: program.id, code: program.code, name: program.name } : null,
      cohort: cohort ? { id: cohort.id, code: cohort.code, name: cohort.name } : null,
      curriculumVersion: curriculumVersion ? { id: curriculumVersion.id, versionNumber: curriculumVersion.versionNumber, name: curriculumVersion.name } : null,
      activation: await getStudentActivationSummary(userId, enrollment?.id ?? null),
      counts: { registrations, results },
    },
  });
});

router.get('/admin/students/:studentId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const studentAccount = await findStudent(userId);
  if (!studentAccount) return fail(response, 404, 'Student not found');
  const [profile, status] = await Promise.all([
    StudentProfile.findOne({ where: { userId } }),
    getStudentStatus(userId),
  ]);
  response.json({ success: true, message: 'Student retrieved', data: { user: studentAccount.user, account: studentAccount.account, profile, status } });
});

router.post('/admin/students/:studentId/profile', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = profileSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid student profile', parsed.error.issues);
  const { version, ...values } = parsed.data;
  if (version !== 0) return fail(response, 400, 'New student profiles must start at version 0');
  if (!(await findStudent(userId))) return fail(response, 404, 'Student not found');
  const transaction = await sequelize.transaction();
  try {
    if (await StudentProfile.findOne({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE })) {
      await transaction.rollback();
      return fail(response, 409, 'Student profile already exists');
    }
    const profile = await StudentProfile.create({ userId, ...values, version: 0 }, { transaction });
    await audit(actorId(request), 'STUDENT_PROFILE_CREATED', 'StudentProfile', profile.id, {}, transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Student profile created', data: profile });
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
});

router.patch('/admin/students/:studentId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = profileSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid student profile update', parsed.error.issues);
  const studentAccount = await findStudent(userId);
  if (!studentAccount) return fail(response, 404, 'Student not found');
  const { version, ...changes } = parsed.data;
  const transaction = await sequelize.transaction();
  try {
    let profile = await StudentProfile.findOne({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!profile) {
      if (version !== 0) {
        await transaction.rollback();
        return fail(response, 409, 'The record was changed by someone else, reload and try again');
      }
      profile = await StudentProfile.create({ userId, ...changes, version: 1 }, { transaction });
    } else {
      await updateWithVersion(profile, version, changes, transaction);
    }
    await audit(actorId(request), 'STUDENT_PROFILE_UPDATED', 'StudentProfile', profile.id, { fields: Object.keys(changes) }, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Student profile updated', data: profile });
  } catch (error) {
    await transaction.rollback();
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.delete('/admin/students/:studentId/profile', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = z.object({ version: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'A current version and deletion reason are required', parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    const profile = await StudentProfile.findOne({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!profile) {
      await transaction.rollback();
      return fail(response, 404, 'Student profile not found');
    }
    if (profile.version !== parsed.data.version) {
      await transaction.rollback();
      return fail(response, 409, 'The record was changed by someone else, reload and try again');
    }
    await audit(actorId(request), 'STUDENT_PROFILE_DELETED', 'StudentProfile', profile.id, { reason: parsed.data.reason }, transaction);
    await profile.destroy({ transaction });
    await transaction.commit();
    response.status(204).end();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
});

router.patch('/admin/students/:studentId/status', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = z.object({ version: z.number().int().nonnegative(), status: z.enum(statuses), reason: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'A target status and reason are required', parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    const current = await StudentStatus.findOne({ where: { studentUserId: userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!current) {
      await transaction.rollback();
      return fail(response, 404, 'Student status not found');
    }
    const previousStatus = current.status;
    if (!statusTransitions[previousStatus].includes(parsed.data.status)) {
      await transaction.rollback();
      return fail(response, 409, `Transition from ${previousStatus} to ${parsed.data.status} is not allowed`);
    }
    await updateWithVersion(current, parsed.data.version, { status: parsed.data.status, reason: parsed.data.reason, changedBy: actorId(request) }, transaction);
    await StudentStatusHistory.create({ studentUserId: userId, previousStatus, newStatus: parsed.data.status, reason: parsed.data.reason, changedBy: actorId(request), changedAt: new Date() }, { transaction });
    if (parsed.data.status === 'WITHDRAWN' || parsed.data.status === 'ACTIVE') {
      await StudentAdmissionRecord.update({ status: parsed.data.status }, { where: { studentUserId: userId }, transaction });
    }
    await audit(actorId(request), 'STUDENT_STATUS_CHANGED', 'StudentStatus', current.id, { previousStatus, status: parsed.data.status, reason: parsed.data.reason }, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Student status updated', data: current });
  } catch (error) {
    await transaction.rollback();
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.get('/admin/students/:studentId/status-history', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const query = parseListQuery(request, { sortFields: ['changedAt', 'id'], defaultSort: [['changedAt', 'DESC']], filters: z.object({}).strict() });
  const result = await StudentStatusHistory.findAndCountAll({ where: { studentUserId: userId }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Student status history retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

router.get('/admin/students/:studentId/guardians', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const query = parseListQuery(request, { sortFields: ['id', 'guardianName'], defaultSort: [['id', 'ASC']], filters: z.object({}).strict() });
  const result = await StudentGuardian.findAndCountAll({ where: { studentUserId: userId }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Student guardians retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

router.post('/admin/students/:studentId/guardians', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = guardianSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid guardian details', parsed.error.issues);
  if (!(await findStudent(userId))) return fail(response, 404, 'Student not found');
  const guardian = await StudentGuardian.create({ studentUserId: userId, ...parsed.data, version: 0 });
  await audit(actorId(request), 'STUDENT_GUARDIAN_CREATED', 'StudentGuardian', guardian.id);
  response.status(201).json({ success: true, message: 'Guardian created', data: guardian });
});

router.patch('/admin/students/:studentId/guardians/:guardianId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const guardianId = parseId(request, response, 'guardianId');
  if (userId == null || guardianId == null) return;
  const parsed = guardianSchema.extend({ version: z.number().int().nonnegative() }).partial().safeParse(request.body);
  if (!parsed.success || parsed.data.version === undefined) return fail(response, 400, 'Invalid versioned guardian update', parsed.success ? [] : parsed.error.issues);
  const guardian = await StudentGuardian.findOne({ where: { id: guardianId, studentUserId: userId } });
  if (!guardian) return fail(response, 404, 'Guardian not found');
  const { version, ...changes } = parsed.data;
  try {
    await updateWithVersion(guardian, version, changes);
    await audit(actorId(request), 'STUDENT_GUARDIAN_UPDATED', 'StudentGuardian', guardian.id);
    response.json({ success: true, message: 'Guardian updated', data: guardian });
  } catch (error) {
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.delete('/admin/students/:studentId/guardians/:guardianId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const guardianId = parseId(request, response, 'guardianId');
  if (userId == null || guardianId == null) return;
  const guardian = await StudentGuardian.findOne({ where: { id: guardianId, studentUserId: userId } });
  if (!guardian) return fail(response, 404, 'Guardian not found');
  await guardian.destroy();
  await audit(actorId(request), 'STUDENT_GUARDIAN_DELETED', 'StudentGuardian', guardianId);
  response.status(204).end();
});

router.get('/admin/students/:studentId/emergency-contacts', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const query = parseListQuery(request, { sortFields: ['id', 'name'], defaultSort: [['isPrimary', 'DESC'], ['id', 'ASC']], filters: z.object({}).strict() });
  const result = await StudentEmergencyContact.findAndCountAll({ where: { studentUserId: userId }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Emergency contacts retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

router.post('/admin/students/:studentId/emergency-contacts', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = emergencyContactSchema.safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid emergency contact', parsed.error.issues);
  if (!(await findStudent(userId))) return fail(response, 404, 'Student not found');
  const transaction = await sequelize.transaction();
  try {
    const account = await StudentsUser.findOne({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!account) {
      await transaction.rollback();
      return fail(response, 404, 'Student not found');
    }
    if (parsed.data.isPrimary) {
      const currentPrimary = await StudentEmergencyContact.findOne({ where: { studentUserId: userId, isPrimary: true }, transaction, lock: transaction.LOCK.UPDATE });
      if (currentPrimary) await currentPrimary.update({ isPrimary: false, version: currentPrimary.version + 1 }, { transaction });
    }
    const contact = await StudentEmergencyContact.create({ studentUserId: userId, ...parsed.data, isPrimary: parsed.data.isPrimary ?? false, version: 0 }, { transaction });
    await audit(actorId(request), 'STUDENT_EMERGENCY_CONTACT_CREATED', 'StudentEmergencyContact', contact.id, {}, transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Emergency contact created', data: contact });
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
});

router.patch('/admin/students/:studentId/emergency-contacts/:contactId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const contactId = parseId(request, response, 'contactId');
  if (userId == null || contactId == null) return;
  const parsed = emergencyContactSchema.extend({ version: z.number().int().nonnegative() }).partial().safeParse(request.body);
  if (!parsed.success || parsed.data.version === undefined) return fail(response, 400, 'Invalid versioned emergency contact update', parsed.success ? [] : parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    const contact = await StudentEmergencyContact.findOne({ where: { id: contactId, studentUserId: userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!contact) {
      await transaction.rollback();
      return fail(response, 404, 'Emergency contact not found');
    }
    const { version, ...changes } = parsed.data;
    if (changes.isPrimary) await StudentEmergencyContact.update({ isPrimary: false }, { where: { studentUserId: userId, isPrimary: true, id: { [Op.ne]: contactId } }, transaction });
    await updateWithVersion(contact, version, changes, transaction);
    await audit(actorId(request), 'STUDENT_EMERGENCY_CONTACT_UPDATED', 'StudentEmergencyContact', contact.id, {}, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Emergency contact updated', data: contact });
  } catch (error) {
    await transaction.rollback();
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.delete('/admin/students/:studentId/emergency-contacts/:contactId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const contactId = parseId(request, response, 'contactId');
  if (userId == null || contactId == null) return;
  const contact = await StudentEmergencyContact.findOne({ where: { id: contactId, studentUserId: userId } });
  if (!contact) return fail(response, 404, 'Emergency contact not found');
  await contact.destroy();
  await audit(actorId(request), 'STUDENT_EMERGENCY_CONTACT_DELETED', 'StudentEmergencyContact', contactId);
  response.status(204).end();
});

router.get('/admin/students/:studentId/documents', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const query = parseListQuery(request, { sortFields: ['id', 'documentType', 'createdAt'], defaultSort: [['createdAt', 'DESC']], filters: z.object({ documentType: z.string().trim().max(80).optional() }).strict() });
  const result = await StudentDocument.findAndCountAll({ where: { studentUserId: userId, ...(query.filters.documentType ? { documentType: query.filters.documentType } : {}) }, attributes: { exclude: ['storageKey'] }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Student documents retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

async function saveStudentDocument(userId: number, request: Request, response: Response): Promise<void> {
  const file = request.file;
  const documentType = z.string().trim().min(1).max(80).safeParse(request.body.documentType);
  if (!file || !documentType.success) {
    fail(response, 400, 'A document type and PDF, JPEG, or PNG file are required', documentType.success ? [] : documentType.error.issues);
    return;
  }
  const validSignature = file.mimetype === 'application/pdf'
    ? file.buffer.subarray(0, 5).toString() === '%PDF-'
    : file.mimetype === 'image/jpeg'
      ? file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[file.buffer.length - 2] === 0xff && file.buffer[file.buffer.length - 1] === 0xd9
      : file.mimetype === 'image/png'
        ? file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : false;
  if (!validSignature) {
    fail(response, 400, 'Uploaded file contents do not match an allowed MIME type');
    return;
  }
  const extension = file.mimetype === 'application/pdf' ? '.pdf' : file.mimetype === 'image/jpeg' ? '.jpg' : '.png';
  const storageKey = `${randomUUID()}${extension}`;
  await mkdir(privateRoot, { recursive: true });
  const filePath = resolve(privateRoot, storageKey);
  if (!filePath.startsWith(`${privateRoot}${sep}`)) return fail(response, 500, 'Invalid private document path');
  await writeFile(filePath, file.buffer, { flag: 'wx' });
  const transaction = await sequelize.transaction();
  try {
    const document = await StudentDocument.create({
      studentUserId: userId,
      documentType: documentType.data,
      storageKey,
      originalName: basename(file.originalname).slice(0, 255),
      mimeType: file.mimetype,
      sizeBytes: file.size,
      uploadedBy: actorId(request),
      version: 0,
    }, { transaction });
    await audit(actorId(request), 'STUDENT_DOCUMENT_UPLOADED', 'StudentDocument', document.id, { documentType: document.documentType }, transaction);
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Student document uploaded', data: { id: document.id, documentType: document.documentType, originalName: document.originalName, mimeType: document.mimeType, sizeBytes: document.sizeBytes, createdAt: document.createdAt } });
  } catch (error) {
    await transaction.rollback();
    await unlink(filePath);
    throw error;
  }
}

async function sendStudentDocument(userId: number, documentId: number, response: Response): Promise<void> {
  const document = await StudentDocument.findOne({ where: { id: documentId, studentUserId: userId } });
  if (!document) return fail(response, 404, 'Student document not found');
  const filePath = resolve(privateRoot, document.storageKey);
  if (!filePath.startsWith(`${privateRoot}${sep}`)) return fail(response, 500, 'Invalid private document path');
  const contents = await readFile(filePath);
  response.type(document.mimeType).attachment(document.originalName).send(contents);
}

router.post('/admin/students/:studentId/documents', ...admin, upload.single('file'), async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  if (!(await findStudent(userId))) return fail(response, 404, 'Student not found');
  await saveStudentDocument(userId, request, response);
});
router.get('/admin/students/:studentId/documents/:documentId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const documentId = parseId(request, response, 'documentId');
  if (userId != null && documentId != null) await sendStudentDocument(userId, documentId, response);
});
router.patch('/admin/students/:studentId/documents/:documentId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const documentId = parseId(request, response, 'documentId');
  if (userId == null || documentId == null) return;
  const parsed = z.object({ version: z.number().int().nonnegative(), documentType: z.string().trim().min(1).max(80) }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid versioned document update', parsed.error.issues);
  const document = await StudentDocument.findOne({ where: { id: documentId, studentUserId: userId } });
  if (!document) return fail(response, 404, 'Student document not found');
  try {
    await updateWithVersion(document, parsed.data.version, { documentType: parsed.data.documentType });
    await audit(actorId(request), 'STUDENT_DOCUMENT_UPDATED', 'StudentDocument', document.id);
    response.json({ success: true, message: 'Student document metadata updated', data: { id: document.id, documentType: document.documentType, version: document.version } });
  } catch (error) {
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.post('/admin/students/:studentId/cohort-assignment', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = z.object({
    cohortId: z.number().int().positive(),
    sectionId: z.number().int().positive().nullable().optional(),
    reason: z.string().trim().min(1).max(2000),
  }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'A target cohort and reason are required', parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    const record = await StudentAdmissionRecord.findOne({ where: { studentUserId: userId }, transaction, lock: transaction.LOCK.UPDATE });
    const cohort = await ProgrammeCohort.findByPk(parsed.data.cohortId, { transaction, lock: transaction.LOCK.UPDATE });
    const section = parsed.data.sectionId ? await ProgrammeCohortSection.findByPk(parsed.data.sectionId, { transaction, lock: transaction.LOCK.UPDATE }) : null;
    if (!record || !cohort) {
      await transaction.rollback();
      return fail(response, 404, 'Student admission record or cohort not found');
    }
    if (cohort.programId !== record.programId || cohort.curriculumVersionId !== record.curriculumVersionId || (section && section.cohortId !== cohort.id)) {
      await transaction.rollback();
      return fail(response, 409, 'The cohort and section must match the student programme and curriculum version');
    }
    if (section) {
      const sectionCount = await StudentAdmissionRecord.count({ where: { sectionId: section.id, status: { [Op.ne]: 'WITHDRAWN' }, studentUserId: { [Op.ne]: userId } }, transaction });
      if (section.status !== 'OPEN' || sectionCount >= Number(section.capacity)) {
        await transaction.rollback();
        return fail(response, 409, 'The target section is closed or at capacity');
      }
    }
    if (cohort.intakeCapacity != null) {
      const cohortCount = await StudentAdmissionRecord.count({ where: { cohortId: cohort.id, status: { [Op.ne]: 'WITHDRAWN' }, studentUserId: { [Op.ne]: userId } }, transaction });
      if (cohortCount >= Number(cohort.intakeCapacity)) {
        await transaction.rollback();
        return fail(response, 409, 'The target cohort is at capacity');
      }
    }
    const previousCohortId = record.cohortId;
    const previousSectionId = record.sectionId;
    await record.update({ cohortId: cohort.id, sectionId: section?.id ?? null }, { transaction });
    await StudentAdmissionRecord.update({ cohortId: cohort.id, sectionId: section?.id ?? null }, { where: { enrollmentId: record.enrollmentId }, transaction });
    const history = await StudentCohortHistory.create({
      studentUserId: userId,
      previousCohortId,
      newCohortId: cohort.id,
      previousSectionId,
      newSectionId: section?.id ?? null,
      reason: parsed.data.reason,
      changedBy: actorId(request),
      changedAt: new Date(),
    }, { transaction });
    await audit(actorId(request), 'STUDENT_COHORT_ASSIGNED', 'StudentAdmissionRecord', record.id, { cohortId: cohort.id, sectionId: section?.id ?? null, reason: parsed.data.reason }, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Student cohort assignment updated', data: { record, history } });
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
});

router.get('/admin/students/:studentId/cohort-history', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const query = parseListQuery(request, { sortFields: ['changedAt', 'id'], defaultSort: [['changedAt', 'DESC']], filters: z.object({}).strict() });
  const result = await StudentCohortHistory.findAndCountAll({ where: { studentUserId: userId }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Student cohort history retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

router.get('/admin/students/:studentId/discipline-cases', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const query = parseListQuery(request, { sortFields: ['incidentDate', 'id'], defaultSort: [['incidentDate', 'DESC']], filters: z.object({ status: z.enum(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED']).optional() }).strict() });
  const result = await StudentDisciplineCase.findAndCountAll({ where: { studentUserId: userId, ...(query.filters.status ? { status: query.filters.status } : {}) }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Discipline cases retrieved', data: result.rows, meta: listMeta(query, result.count) });
});

router.post('/admin/students/:studentId/discipline-cases', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  if (userId == null) return;
  const parsed = z.object({ incidentDate: z.string().date(), category: z.string().trim().min(1).max(100), description: z.string().trim().min(1).max(10000) }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid discipline case', parsed.error.issues);
  if (!(await findStudent(userId))) return fail(response, 404, 'Student not found');
  const caseRecord = await StudentDisciplineCase.create({ studentUserId: userId, ...parsed.data, status: 'OPEN', version: 0 });
  await audit(actorId(request), 'STUDENT_DISCIPLINE_CASE_CREATED', 'StudentDisciplineCase', caseRecord.id);
  response.status(201).json({ success: true, message: 'Discipline case created', data: caseRecord });
});

router.patch('/admin/students/:studentId/discipline-cases/:caseId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const caseId = parseId(request, response, 'caseId');
  if (userId == null || caseId == null) return;
  const parsed = z.object({
    version: z.number().int().nonnegative(),
    incidentDate: z.string().date().optional(),
    category: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().min(1).max(10000).optional(),
    actionTaken: z.string().max(10000).nullable().optional(),
    status: z.enum(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED']).optional(),
  }).strict().refine((value) => Object.keys(value).some((key) => key !== 'version'), { message: 'At least one case field is required' }).safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid versioned discipline case update', parsed.error.issues);
  const caseRecord = await StudentDisciplineCase.findOne({ where: { id: caseId, studentUserId: userId } });
  if (!caseRecord) return fail(response, 404, 'Discipline case not found');
  const { version, ...changes } = parsed.data;
  try {
    await updateWithVersion(caseRecord, version, { ...changes, ...(changes.status ? { decidedBy: actorId(request) } : {}) });
    await audit(actorId(request), 'STUDENT_DISCIPLINE_CASE_UPDATED', 'StudentDisciplineCase', caseRecord.id);
    response.json({ success: true, message: 'Discipline case updated', data: caseRecord });
  } catch (error) {
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.delete('/admin/students/:studentId/discipline-cases/:caseId', ...admin, async (request, response) => {
  const userId = parseId(request, response, 'studentId');
  const caseId = parseId(request, response, 'caseId');
  if (userId == null || caseId == null) return;
  const parsed = z.object({ version: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(2000) }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'A current version and deletion reason are required', parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    const caseRecord = await StudentDisciplineCase.findOne({ where: { id: caseId, studentUserId: userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!caseRecord) {
      await transaction.rollback();
      return fail(response, 404, 'Discipline case not found');
    }
    if (caseRecord.version !== parsed.data.version) {
      await transaction.rollback();
      return fail(response, 409, 'The record was changed by someone else, reload and try again');
    }
    await audit(actorId(request), 'STUDENT_DISCIPLINE_CASE_DELETED', 'StudentDisciplineCase', caseRecord.id, { reason: parsed.data.reason }, transaction);
    await caseRecord.destroy({ transaction });
    await transaction.commit();
    response.status(204).end();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
});

router.get('/student/me', ...student, async (request, response) => {
  const userId = actorId(request);
  if (!userId || !(await findStudent(userId))) return fail(response, 404, 'Student profile not found');
  const [user, profile, status, guardians, emergencyContacts, academicContext] = await Promise.all([
    User.findByPk(userId, { attributes: ['id', 'name', 'email', 'phone', 'avatarUrl', 'version', 'mustChangePassword'] }),
    StudentProfile.findOne({ where: { userId } }),
    getStudentStatus(userId),
    StudentGuardian.findAll({ where: { studentUserId: userId } }),
    StudentEmergencyContact.findAll({ where: { studentUserId: userId }, order: [['isPrimary', 'DESC'], ['id', 'ASC']] }),
    getStudentAcademicContext(userId),
  ]);
  response.json({ success: true, message: 'Student self-service profile retrieved', data: { user, profile, status, guardians, emergencyContacts, mustChangePassword: user?.mustChangePassword ?? false, ...academicContext } });
});

router.patch('/student/me', ...student, async (request, response) => {
  const userId = actorId(request);
  if (!userId || !(await findStudent(userId))) return fail(response, 404, 'Student profile not found');
  const parsed = z.object({
    version: z.number().int().nonnegative(),
    phone: z.string().trim().max(30).nullable().optional(),
    address: z.string().max(5000).nullable().optional(),
    emergencyContact: emergencyContactSchema.partial().optional(),
  }).strict().refine((value) => value.phone !== undefined || value.address !== undefined || value.emergencyContact !== undefined, { message: 'At least one self-service field is required' }).safeParse(request.body);
  if (!parsed.success) return fail(response, 400, 'Invalid student self-service update', parsed.error.issues);
  const transaction = await sequelize.transaction();
  try {
    let profile = await StudentProfile.findOne({ where: { userId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!profile) {
      if (parsed.data.version !== 0) {
        await transaction.rollback();
        return fail(response, 409, 'The record was changed by someone else, reload and try again');
      }
      profile = await StudentProfile.create({ userId, address: parsed.data.address ?? null, version: 1 }, { transaction });
    } else {
      await updateWithVersion(profile, parsed.data.version, parsed.data.address !== undefined ? { address: parsed.data.address } : {}, transaction);
    }
    if (parsed.data.phone !== undefined) {
      const user = await User.findByPk(userId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!user) {
        await transaction.rollback();
        return fail(response, 404, 'Student account not found');
      }
      await user.update({ phone: parsed.data.phone }, { transaction });
    }
    if (parsed.data.emergencyContact) {
      const current = await StudentEmergencyContact.findOne({ where: { studentUserId: userId, isPrimary: true }, transaction, lock: transaction.LOCK.UPDATE });
      const changes = parsed.data.emergencyContact;
      if (current) await current.update({ ...changes, version: current.version + 1 }, { transaction });
      else if (changes.name && changes.relationship && changes.phone) await StudentEmergencyContact.create({ studentUserId: userId, name: changes.name, relationship: changes.relationship, phone: changes.phone, email: changes.email ?? null, address: changes.address ?? null, isPrimary: true, version: 0 }, { transaction });
      else {
        await transaction.rollback();
        return fail(response, 400, 'A new emergency contact requires name, relationship, and phone');
      }
    }
    await audit(userId, 'STUDENT_SELF_SERVICE_UPDATED', 'StudentProfile', profile.id, {}, transaction);
    await transaction.commit();
    response.json({ success: true, message: 'Student self-service profile updated', data: { profile, version: profile.version } });
  } catch (error) {
    await transaction.rollback();
    if (error instanceof ConflictError) return fail(response, 409, error.message);
    throw error;
  }
});

router.get('/student/me/documents', ...student, async (request, response) => {
  const userId = actorId(request);
  if (!userId) return fail(response, 401, 'Authentication required');
  const query = parseListQuery(request, { sortFields: ['id', 'documentType', 'createdAt'], defaultSort: [['createdAt', 'DESC']], filters: z.object({ documentType: z.string().trim().max(80).optional() }).strict() });
  const result = await StudentDocument.findAndCountAll({ where: { studentUserId: userId, ...(query.filters.documentType ? { documentType: query.filters.documentType } : {}) }, attributes: { exclude: ['storageKey'] }, order: query.order, limit: query.pageSize, offset: query.offset });
  response.json({ success: true, message: 'Student documents retrieved', data: result.rows, meta: listMeta(query, result.count) });
});
router.post('/student/me/documents', ...student, upload.single('file'), async (request, response) => {
  const userId = actorId(request);
  if (!userId) return fail(response, 401, 'Authentication required');
  await saveStudentDocument(userId, request, response);
});
router.get('/student/me/documents/:documentId', ...student, async (request, response) => {
  const documentId = parseId(request, response, 'documentId');
  const userId = actorId(request);
  if (documentId != null && userId) await sendStudentDocument(userId, documentId, response);
});

export default router;
