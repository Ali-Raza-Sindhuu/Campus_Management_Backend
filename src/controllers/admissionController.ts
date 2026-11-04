import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { config } from '../config/env.js';
import {
  AcademicRecord,
  AdmissionApplication,
  AdmissionFeeVoucher,
  AdmissionSession,
  AdmissionStatusHistory,
  ApplicationDocument,
  Department,
  Degree,
  Payment,
  Program,
  ProgramAdmissionSession,
  StudentGuardian,
  StudentProfile,
  User,
} from '../models/index.js';

const appNumber = () => `APP-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
const voucherNumber = () => `VCH-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
const pct = (obtained: number, total: number) => Math.round((obtained / total) * 10000) / 100;
const owned = (request: Request) => request.authenticatedUser?.id;
const pathParam = (request: Request, name: string): string => {
  const value = request.params[name];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
};

const draftSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  admissionSessionId: z.coerce.number().int().positive(),
  programAdmissionSessionId: z.coerce.number().int().positive(),
  profile: z.object({
    dateOfBirth: z.string().date().optional(),
    cnic: z.string().trim().min(5).max(30).optional(),
    address: z.string().trim().max(2000).optional(),
  }).optional(),
  guardian: z.object({
    guardianName: z.string().trim().min(2).max(150),
    relationship: z.string().trim().min(2).max(60),
    phone: z.string().trim().min(5).max(30),
    occupation: z.string().trim().max(100).optional(),
    address: z.string().trim().max(2000).optional(),
  }).optional(),
  academics: z.array(z.object({
    qualificationLevel: z.string().trim().min(1).max(40),
    institutionName: z.string().trim().min(1).max(180),
    board: z.string().trim().max(120).optional(),
    passingYear: z.coerce.number().int().min(1900).max(2100),
    obtainedMarks: z.coerce.number().min(0),
    totalMarks: z.coerce.number().positive(),
    subjectGroup: z.string().trim().max(100).optional(),
  })).max(10).optional(),
});

const paymentSchema = z.object({
  paymentMethod: z.string().trim().min(2).max(40),
  transactionReference: z.string().trim().min(1).max(120),
});

const isValidFile = (mimeType: string, buffer: Buffer): boolean => {
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (mimeType === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mimeType === 'image/png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return false;
};

const applicationIncludes = [
  { model: AdmissionSession, as: 'admissionSession' },
  {
    model: ProgramAdmissionSession,
    as: 'programAdmissionSession',
    include: [
      { model: Program, as: 'program', include: [{ model: Department, as: 'department' }, { model: Degree, as: 'degree' }] },
    ],
  },
  { model: AdmissionFeeVoucher, as: 'voucher' },
  { model: ApplicationDocument, as: 'documents', attributes: { exclude: ['filePath'] } },
];

export async function applicationOptions(_request: Request, response: Response): Promise<void> {
  const sessions = await AdmissionSession.findAll({
    where: { isActive: true, status: 'OPEN' },
    include: [{
      model: ProgramAdmissionSession,
      as: 'programs',
      where: { isAvailable: true },
      required: false,
      include: [{ model: Program, as: 'program', where: { isActive: true } }],
    }],
    order: [['applicationStartDate', 'ASC']],
  });
  response.json({ success: true, message: 'Available admission options retrieved', data: sessions });
}

export async function listStudentApplications(request: Request, response: Response): Promise<void> {
  const rows = await AdmissionApplication.findAll({
    where: { studentUserId: owned(request) },
    include: [
      ...applicationIncludes,
      { model: AcademicRecord, as: 'academicRecords' },
      { model: User, as: 'student', attributes: ['id'], include: [{ model: StudentProfile, as: 'studentProfile' }, { model: StudentGuardian, as: 'guardians' }] },
      { model: AdmissionStatusHistory, as: 'statusHistory' },
    ],
    order: [['createdAt', 'DESC']],
  });
  response.json({ success: true, message: 'Applications retrieved', data: rows });
}

export async function getStudentApplication(request: Request, response: Response): Promise<void> {
  const row = await AdmissionApplication.findOne({
    where: { id: request.params.id, studentUserId: owned(request) },
    include: [...applicationIncludes, { model: AcademicRecord, as: 'academicRecords' }, { model: AdmissionStatusHistory, as: 'statusHistory' }],
  });
  if (!row) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  response.json({ success: true, message: 'Application retrieved', data: row });
}

export async function saveDraft(request: Request, response: Response): Promise<void> {
  const studentId = owned(request);
  const parsed = draftSchema.safeParse(request.body);
  if (!studentId || !parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid application draft', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const input = parsed.data;
  const option = await ProgramAdmissionSession.findOne({
    where: {
      id: input.programAdmissionSessionId,
      admissionSessionId: input.admissionSessionId,
      isAvailable: true,
    },
    include: [{ model: AdmissionSession, as: 'admissionSession', where: { isActive: true, status: 'OPEN' } }],
  });
  if (!option) {
    response.status(400).json({ success: false, message: 'The selected admission option is unavailable', errors: [] });
    return;
  }
  if (!input.id) {
    const existing = await AdmissionApplication.findOne({
      where: {
        studentUserId: studentId,
        admissionSessionId: input.admissionSessionId,
        programAdmissionSessionId: input.programAdmissionSessionId,
        applicationStatus: { [Op.ne]: 'DRAFT' },
      },
    });
    if (existing) {
      response.status(409).json({ success: false, message: 'An application already exists for this programme and session', errors: [] });
      return;
    }
  }

  const transaction = await sequelize.transaction();
  let transactionOpen = true;
  const rollback = async () => {
    if (!transactionOpen) return;
    transactionOpen = false;
    await transaction.rollback();
  };
  try {
    let application = input.id
      ? await AdmissionApplication.findOne({
        where: { id: input.id, studentUserId: studentId, applicationStatus: 'DRAFT' },
        transaction,
        lock: transaction.LOCK.UPDATE,
      })
      : await AdmissionApplication.findOne({
        where: {
          studentUserId: studentId,
          admissionSessionId: input.admissionSessionId,
          programAdmissionSessionId: input.programAdmissionSessionId,
          applicationStatus: 'DRAFT',
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

    if (input.id && !application) {
      await rollback();
      response.status(404).json({ success: false, message: 'Draft application not found', errors: [] });
      return;
    }

    if (!application) {
      application = await AdmissionApplication.create({
        studentUserId: studentId,
        admissionSessionId: input.admissionSessionId,
        programAdmissionSessionId: input.programAdmissionSessionId,
        applicationSource: 'ONLINE',
        applicationStatus: 'DRAFT',
        paymentStatus: 'UNPAID',
      }, { transaction });
    } else if (application.admissionSessionId !== input.admissionSessionId || application.programAdmissionSessionId !== input.programAdmissionSessionId) {
      await rollback();
      response.status(409).json({ success: false, message: 'A saved draft cannot change its programme or session. Start a new draft instead.', errors: [] });
      return;
    }

    if (input.profile) await StudentProfile.update(input.profile, { where: { userId: studentId }, transaction });
    if (input.guardian) {
      const guardian = await StudentGuardian.findOne({ where: { studentUserId: studentId }, transaction });
      if (guardian) {
        await guardian.update(input.guardian, { transaction });
      } else {
        await StudentGuardian.create({ ...input.guardian, studentUserId: studentId }, { transaction });
      }
    }
    if (input.academics) {
      await AcademicRecord.destroy({ where: { applicationId: application.id }, transaction });
      for (const record of input.academics) {
        if (record.obtainedMarks > record.totalMarks) {
          await rollback();
          response.status(400).json({ success: false, message: 'Obtained marks cannot exceed total marks', errors: [] });
          return;
        }
        await AcademicRecord.create({
          ...record,
          applicationId: application.id,
          percentage: pct(record.obtainedMarks, record.totalMarks),
        }, { transaction });
      }
    }
    await transaction.commit();
    transactionOpen = false;
    const saved = await AdmissionApplication.findByPk(application.id, {
      include: [
        ...applicationIncludes,
        { model: AcademicRecord, as: 'academicRecords' },
        { model: User, as: 'student', attributes: ['id'], include: [{ model: StudentProfile, as: 'studentProfile' }, { model: StudentGuardian, as: 'guardians' }] },
      ],
    });
    response.status(201).json({ success: true, message: 'Application draft saved', data: saved });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function uploadDocument(request: Request, response: Response): Promise<void> {
  const file = request.file;
  if (!file || !isValidFile(file.mimetype, file.buffer)) {
    response.status(400).json({ success: false, message: 'Upload a valid PDF, JPEG, or PNG document', errors: [] });
    return;
  }
  const application = await AdmissionApplication.findOne({
    where: { id: pathParam(request, 'id'), studentUserId: owned(request), applicationStatus: 'DRAFT' },
  });
  if (!application) {
    response.status(404).json({ success: false, message: 'Draft application not found', errors: [] });
    return;
  }

  const extensions: Record<string, string> = {
    'application/pdf': 'pdf',
    'image/jpeg': 'jpg',
    'image/png': 'png',
  };
  const filename = `${randomBytes(16).toString('hex')}.${extensions[file.mimetype]}`;
  const relativePath = `${application.id}/${filename}`;
  const baseDirectory = resolve(config.uploads.directory);
  const filePath = resolve(baseDirectory, relativePath);
  const fileRelativeToBase = relative(baseDirectory, filePath);
  if (isAbsolute(fileRelativeToBase) || fileRelativeToBase.startsWith('..')) {
    response.status(400).json({ success: false, message: 'Invalid upload path', errors: [] });
    return;
  }

  await mkdir(resolve(filePath, '..'), { recursive: true });
  await writeFile(filePath, file.buffer, { flag: 'wx' });
  try {
    const document = await ApplicationDocument.create({
      applicationId: application.id,
      documentType: request.body.documentType ?? 'ADDITIONAL',
      filePath: relativePath,
      originalFilename: file.originalname.slice(0, 255),
      mimeType: file.mimetype,
      fileSize: file.size,
      verificationStatus: 'PENDING',
    });
    response.status(201).json({
      success: true,
      message: 'Document uploaded',
      data: { id: document.id, documentType: document.documentType, verificationStatus: document.verificationStatus },
    });
  } catch (error) {
    await unlink(filePath);
    throw error;
  }
}

export async function submitApplication(request: Request, response: Response): Promise<void> {
  const transaction = await sequelize.transaction();
  let transactionOpen = true;
  const rollback = async () => {
    if (!transactionOpen) return;
    transactionOpen = false;
    await transaction.rollback();
  };
  try {
    const application = await AdmissionApplication.findOne({
      where: { id: pathParam(request, 'id'), studentUserId: owned(request), applicationStatus: 'DRAFT' },
      include: [{
        model: ProgramAdmissionSession,
        as: 'programAdmissionSession',
        where: { isAvailable: true },
        include: [{ model: AdmissionSession, as: 'admissionSession', where: { isActive: true, status: 'OPEN' } }],
      }],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await rollback();
      response.status(404).json({ success: false, message: 'Draft application not found or already submitted', errors: [] });
      return;
    }
    const studentId = owned(request);
    const [profile, guardian, academics, documents] = await Promise.all([
      StudentProfile.findOne({ where: { userId: studentId }, transaction }),
      StudentGuardian.findOne({ where: { studentUserId: studentId }, transaction }),
      AcademicRecord.findAll({ where: { applicationId: application.id }, transaction }),
      ApplicationDocument.count({ where: { applicationId: application.id }, transaction }),
    ]);
    const hasMatricAndIntermediate = academics.some((record) => record.get('qualificationLevel') === 'MATRIC')
      && academics.some((record) => record.get('qualificationLevel') === 'INTERMEDIATE');
    if (!profile?.dateOfBirth || !profile.cnic || !profile.address || !guardian?.guardianName || !guardian.phone || !hasMatricAndIntermediate || documents < 1) {
      await rollback();
      response.status(400).json({
        success: false,
        message: 'Complete personal and guardian information, Matric and Intermediate academic records, and upload at least one document before submitting',
        errors: [],
      });
      return;
    }

    const number = appNumber();
    await application.update({ applicationNumber: number, applicationStatus: 'SUBMITTED', submittedAt: new Date() }, { transaction });
    await AdmissionStatusHistory.create({
      applicationId: application.id,
      previousStatus: 'DRAFT',
      newStatus: 'SUBMITTED',
      changedBy: studentId,
      remarks: 'Student submitted online application',
    }, { transaction });
    const fee = Number((application.get('programAdmissionSession') as ProgramAdmissionSession).applicationFee);
    await AdmissionFeeVoucher.create({
      applicationId: application.id,
      voucherNumber: voucherNumber(),
      amount: fee,
      issueDate: new Date(),
      dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      status: 'UNPAID',
    }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    const submitted = await AdmissionApplication.findByPk(application.id, {
      include: [...applicationIncludes, { model: AcademicRecord, as: 'academicRecords' }, { model: AdmissionStatusHistory, as: 'statusHistory' }],
    });
    response.json({ success: true, message: 'Application submitted successfully', data: submitted });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function adminApplications(request: Request, response: Response): Promise<void> {
  const query = request.query;
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
  const page = typeof query.page === 'string' && /^\d+$/.test(query.page) ? Math.max(1, Number(query.page)) : 1;
  const pageSize = typeof query.pageSize === 'string' && /^\d+$/.test(query.pageSize) ? Math.min(100, Math.max(1, Number(query.pageSize))) : 20;
  const where: Record<string | symbol, unknown> = {};
  const validStatuses = ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'VERIFIED', 'ELIGIBLE', 'INELIGIBLE', 'ACCEPTED', 'REJECTED', 'WAITLISTED', 'WITHDRAWN', 'ENROLLED'];
  const validPayments = ['UNPAID', 'PENDING_VERIFICATION', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'];
  if (typeof query.applicationStatus === 'string' && query.applicationStatus !== '') {
    if (!validStatuses.includes(query.applicationStatus)) {
      response.status(400).json({ success: false, message: 'Invalid application status filter', errors: [] });
      return;
    }
    where.applicationStatus = query.applicationStatus;
  }
  if (typeof query.paymentStatus === 'string' && query.paymentStatus !== '') {
    if (!validPayments.includes(query.paymentStatus)) {
      response.status(400).json({ success: false, message: 'Invalid payment status filter', errors: [] });
      return;
    }
    where.paymentStatus = query.paymentStatus;
  }
  const programId = typeof query.programId === 'string' && query.programId !== '' && /^\d+$/.test(query.programId) ? Number(query.programId) : undefined;
  const sessionId = typeof query.sessionId === 'string' && query.sessionId !== '' && /^\d+$/.test(query.sessionId) ? Number(query.sessionId) : undefined;
  if ((typeof query.programId === 'string' && query.programId !== '' && !programId) || (typeof query.sessionId === 'string' && query.sessionId !== '' && !sessionId)) {
    response.status(400).json({ success: false, message: 'Invalid programme or session filter', errors: [] });
    return;
  }
  if (sessionId) where.admissionSessionId = sessionId;
  if ((typeof query.dateFrom === 'string' && query.dateFrom !== '') || (typeof query.dateTo === 'string' && query.dateTo !== '')) {
    const dateFrom = typeof query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom) ? new Date(`${query.dateFrom}T00:00:00.000Z`) : undefined;
    const dateTo = typeof query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo) ? new Date(`${query.dateTo}T23:59:59.999Z`) : undefined;
    if ((typeof query.dateFrom === 'string' && query.dateFrom !== '' && !dateFrom) || (typeof query.dateTo === 'string' && query.dateTo !== '' && !dateTo) || (dateFrom && dateTo && dateFrom > dateTo)) {
      response.status(400).json({ success: false, message: 'Invalid submission date range', errors: [] });
      return;
    }
    where.submittedAt = {
      ...(dateFrom ? { [Op.gte]: dateFrom } : {}),
      ...(dateTo ? { [Op.lte]: dateTo } : {}),
    };
  }
  if (search) {
    where[Op.or] = [
      { applicationNumber: { [Op.like]: `%${search}%` } },
      { '$student.name$': { [Op.like]: `%${search}%` } },
      { '$student.email$': { [Op.like]: `%${search}%` } },
      { '$programAdmissionSession.program.name$': { [Op.like]: `%${search}%` } },
    ];
  }
  const result = await AdmissionApplication.findAndCountAll({
    where,
    include: [
      { model: User, as: 'student', attributes: ['id', 'name', 'email', 'phone'] },
      { model: AdmissionSession, as: 'admissionSession' },
      {
        model: ProgramAdmissionSession,
        as: 'programAdmissionSession',
        where: programId ? { programId } : undefined,
        required: Boolean(programId),
        include: [{ model: Program, as: 'program' }],
      },
    ],
    distinct: true,
    order: [['createdAt', 'DESC']],
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });
  response.json({
    success: true,
    message: 'Admission applications retrieved',
    data: { items: result.rows, total: result.count, page, pageSize },
  });
}

export async function getAdminApplication(request: Request, response: Response): Promise<void> {
  const row = await AdmissionApplication.findByPk(pathParam(request, 'id'), {
    include: [
      ...applicationIncludes,
      { model: AcademicRecord, as: 'academicRecords' },
      { model: AdmissionStatusHistory, as: 'statusHistory' },
      { model: User, as: 'student', attributes: ['id', 'name', 'email', 'phone'], include: [{ model: StudentProfile, as: 'studentProfile' }, { model: StudentGuardian, as: 'guardians' }] },
      { model: Payment, as: 'payments' },
    ],
  });
  if (!row) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  response.json({ success: true, message: 'Application retrieved', data: row });
}

export async function getAdminDocument(request: Request, response: Response): Promise<void> {
  const document = await ApplicationDocument.findByPk(pathParam(request, 'documentId'));
  if (!document) {
    response.status(404).json({ success: false, message: 'Document not found', errors: [] });
    return;
  }
  if (document.verificationStatus !== 'PENDING') {
    response.status(409).json({ success: false, message: 'Only pending documents can be reviewed', errors: [] });
    return;
  }
  const baseDirectory = resolve(config.uploads.directory);
  const filePath = resolve(baseDirectory, String(document.get('filePath')));
  const pathFromBase = relative(baseDirectory, filePath);
  if (isAbsolute(pathFromBase) || pathFromBase.startsWith('..')) {
    response.status(400).json({ success: false, message: 'Invalid document path', errors: [] });
    return;
  }
  response.type(String(document.get('mimeType')));
  response.setHeader('Content-Disposition', 'inline');
  response.sendFile(filePath, (error) => {
    if (error && !response.headersSent) {
      const statusCode = 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
      response.status(statusCode).json({ success: false, message: statusCode === 404 ? 'Document file not found' : 'Document could not be retrieved', errors: [] });
    }
  });
}

export async function adminApplicationAction(request: Request, response: Response): Promise<void> {
  const transitions: Record<string, string[]> = {
    SUBMITTED: ['UNDER_REVIEW', 'NEEDS_CORRECTION'],
    UNDER_REVIEW: ['NEEDS_CORRECTION', 'VERIFIED'],
    NEEDS_CORRECTION: ['UNDER_REVIEW'],
    VERIFIED: ['ELIGIBLE', 'INELIGIBLE'],
    ELIGIBLE: ['ACCEPTED', 'REJECTED', 'WAITLISTED'],
  };
  const action = pathParam(request, 'action').toUpperCase();
  const reason = z.string().trim().max(2000).optional().safeParse(request.body?.reason);
  if (!reason.success) {
    response.status(400).json({ success: false, message: 'Invalid action reason', errors: reason.error.issues });
    return;
  }
  const transaction = await sequelize.transaction();
  let transactionOpen = true;
  const rollback = async () => {
    if (!transactionOpen) return;
    transactionOpen = false;
    await transaction.rollback();
  };
  try {
    const application = await AdmissionApplication.findByPk(pathParam(request, 'id'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!application) {
      await rollback();
      response.status(404).json({ success: false, message: 'Application not found', errors: [] });
      return;
    }
    if (!transitions[application.applicationStatus]?.includes(action)) {
      await rollback();
      response.status(400).json({ success: false, message: 'Invalid application status transition', errors: [] });
      return;
    }
    const previousStatus = application.applicationStatus;
    await application.update({ applicationStatus: action }, { transaction });
    await AdmissionStatusHistory.create({
      applicationId: application.id,
      previousStatus,
      newStatus: action,
      changedBy: owned(request),
      remarks: reason.data,
    }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.json({ success: true, message: 'Application status updated', data: application });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function reviewDocument(request: Request, response: Response): Promise<void> {
  const action = pathParam(request, 'action').toLowerCase();
  const parsed = z.object({ reason: z.string().trim().max(2000).optional() }).safeParse(request.body);
  if (!parsed.success || !['verify', 'reject'].includes(action)) {
    response.status(400).json({ success: false, message: 'Invalid document review action', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const document = await ApplicationDocument.findByPk(pathParam(request, 'documentId'));
  if (!document) {
    response.status(404).json({ success: false, message: 'Document not found', errors: [] });
    return;
  }
  await document.update({
    verificationStatus: action === 'verify' ? 'VERIFIED' : 'REJECTED',
    verificationRemarks: parsed.data.reason ?? null,
    verifiedAt: new Date(),
  });
  response.json({ success: true, message: 'Document review saved', data: document });
}

export async function verifyPayment(request: Request, response: Response): Promise<void> {
  const transaction = await sequelize.transaction();
  let transactionOpen = true;
  const rollback = async () => {
    if (!transactionOpen) return;
    transactionOpen = false;
    await transaction.rollback();
  };
  try {
    const payment = await Payment.findByPk(pathParam(request, 'paymentId'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!payment) {
      await rollback();
      response.status(404).json({ success: false, message: 'Payment not found', errors: [] });
      return;
    }
    if (payment.paymentStatus !== 'PENDING_VERIFICATION') {
      await rollback();
      response.status(409).json({ success: false, message: 'Only pending payments can be verified', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findByPk(payment.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    const voucher = await AdmissionFeeVoucher.findByPk(payment.voucherId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application || !voucher || Number(payment.amount) !== Number(voucher.amount)) {
      await rollback();
      response.status(409).json({ success: false, message: 'Payment does not match an available application voucher', errors: [] });
      return;
    }
    await payment.update({ paymentStatus: 'PAID', paymentDate: new Date(), verifiedBy: owned(request), verifiedAt: new Date() }, { transaction });
    await voucher.update({ status: 'PAID' }, { transaction });
    await application.update({ paymentStatus: 'PAID' }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.json({ success: true, message: 'Payment verified', data: payment });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function recordPayment(request: Request, response: Response): Promise<void> {
  const studentId = owned(request);
  const parsed = paymentSchema.safeParse(request.body);
  if (!studentId || !parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid payment details', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const transaction = await sequelize.transaction();
  let transactionOpen = true;
  const rollback = async () => {
    if (!transactionOpen) return;
    transactionOpen = false;
    await transaction.rollback();
  };
  try {
    const application = await AdmissionApplication.findOne({
      where: { id: pathParam(request, 'id'), studentUserId: studentId, applicationStatus: { [Op.ne]: 'DRAFT' } },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await rollback();
      response.status(404).json({ success: false, message: 'Application voucher not found', errors: [] });
      return;
    }
    const voucher = await AdmissionFeeVoucher.findOne({
      where: { applicationId: application.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!voucher) {
      await rollback();
      response.status(404).json({ success: false, message: 'Application voucher not found', errors: [] });
      return;
    }
    if (application.paymentStatus !== 'UNPAID' || voucher.status !== 'UNPAID') {
      await rollback();
      response.status(409).json({ success: false, message: 'This application payment is not available for submission', errors: [] });
      return;
    }
    const payment = await Payment.create({
      applicationId: application.id,
      voucherId: voucher.id,
      amount: voucher.amount,
      paymentMethod: parsed.data.paymentMethod,
      transactionReference: parsed.data.transactionReference,
      paymentStatus: 'PENDING_VERIFICATION',
    }, { transaction });
    await application.update({ paymentStatus: 'PENDING_VERIFICATION' }, { transaction });
    await voucher.update({ status: 'PENDING_VERIFICATION' }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.status(201).json({ success: true, message: 'Payment recorded for administrator verification', data: payment });
  } catch (error) {
    await rollback();
    throw error;
  }
}
