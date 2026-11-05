import { randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { config } from '../config/env.js';
import {
  AcademicRecord,
  AdmissionAccount,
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
  StudentsUser,
  User,
} from '../models/index.js';

const appNumber = () => `APP-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
const voucherNumber = () => `VCH-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
const pct = (obtained: number, total: number) => Math.round((obtained / total) * 10000) / 100;
const owned = (request: Request) => request.authenticatedUser?.id;
const portalPassword = () => `NB-${randomBytes(6).toString('hex').toUpperCase()}!`;
const pathParam = (request: Request, name: string): string => {
  const value = request.params[name];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
};

const draftSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  admissionSessionId: z.coerce.number().int().positive().optional(),
  programAdmissionSessionId: z.coerce.number().int().positive().optional(),
  profile: z.object({
    firstName: z.string().trim().max(80).optional(),
    middleName: z.string().trim().max(80).optional(),
    lastName: z.string().trim().max(80).optional(),
    fatherName: z.string().trim().max(150).optional(),
    email: z.string().trim().email().optional(),
    phone: z.string().trim().max(30).optional(),
    dateOfBirth: z.string().date().optional(),
    cnic: z.string().trim().min(5).max(30).optional(),
    gender: z.string().trim().max(30).optional(),
    nationality: z.string().trim().max(80).optional(),
    address: z.string().trim().max(2000).optional(),
    permanentAddress: z.string().trim().max(2000).optional(),
    city: z.string().trim().max(100).optional(),
    stateProvince: z.string().trim().max(100).optional(),
    postalCode: z.string().trim().max(20).optional(),
    country: z.string().trim().max(80).optional(),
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
    rollNumber: z.string().trim().max(80).optional(),
    passingYear: z.coerce.number().int().min(1900).max(2100),
    obtainedMarks: z.coerce.number().min(0),
    totalMarks: z.coerce.number().positive(),
    grade: z.string().trim().max(30).optional(),
    subjectGroup: z.string().trim().max(100).optional(),
  })).max(10).optional(),
});

const paymentSchema = z.object({
  paymentMethod: z.string().trim().min(2).max(40),
  transactionReference: z.string().trim().min(1).max(120),
});

const manualSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  admissionSessionId: z.coerce.number().int().positive(),
  programAdmissionSessionId: z.coerce.number().int().positive(),
  profile: draftSchema.shape.profile.unwrap().extend({ email: z.string().trim().email().optional(), phone: z.string().trim().max(30).optional() }),
  guardian: draftSchema.shape.guardian,
  academics: draftSchema.shape.academics,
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
  const today = new Date().toISOString().slice(0, 10);
  const sessions = await AdmissionSession.findAll({
    where: {
      isActive: true,
      status: 'OPEN',
      applicationStartDate: { [Op.lte]: today },
      applicationEndDate: { [Op.gte]: today },
    },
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
    include: [
      ...applicationIncludes,
      { model: AcademicRecord, as: 'academicRecords' },
      { model: AdmissionStatusHistory, as: 'statusHistory' },
      {
        model: User,
        as: 'student',
        attributes: ['id', 'name', 'email', 'phone'],
        include: [{ model: StudentProfile, as: 'studentProfile' }, { model: StudentGuardian, as: 'guardians' }],
      },
    ],
  });
  if (!row) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  response.json({ success: true, message: 'Application retrieved', data: row });
}

async function ownedApplication(request: Request): Promise<AdmissionApplication | null> {
  return AdmissionApplication.findOne({ where: { id: pathParam(request, 'id'), studentUserId: owned(request) } });
}

export async function studentApplicationProgress(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  const [academicCount, documentCount] = await Promise.all([
    AcademicRecord.count({ where: { applicationId: application.id } }),
    ApplicationDocument.count({ where: { applicationId: application.id } }),
  ]);
  response.json({ success: true, message: 'Application progress retrieved', data: {
    applicationId: application.id,
    applicationStatus: application.applicationStatus,
    paymentStatus: application.paymentStatus,
    steps: {
      programmeSelected: Boolean(application.programAdmissionSessionId),
      personalInformation: true,
      academicRecords: academicCount > 0,
      documents: documentCount > 0,
      submitted: application.applicationStatus !== 'DRAFT',
      voucherGenerated: Boolean(await AdmissionFeeVoucher.count({ where: { applicationId: application.id } })),
    },
  } });
}

export async function listStudentDocuments(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  response.json({ success: true, message: 'Application documents retrieved', data: await ApplicationDocument.findAll({ where: { applicationId: application.id }, attributes: { exclude: ['filePath'] }, order: [['createdAt', 'ASC']] }) });
}

export async function getStudentDocument(request: Request, response: Response): Promise<void> {
  const document = await ApplicationDocument.findByPk(pathParam(request, 'documentId'));
  if (!document) { response.status(404).json({ success: false, message: 'Document not found', errors: [] }); return; }
  const application = await AdmissionApplication.findOne({ where: { id: document.applicationId, studentUserId: owned(request) } });
  if (!application) { response.status(404).json({ success: false, message: 'Document not found', errors: [] }); return; }
  const baseDirectory = resolve(config.uploads.directory);
  const filePath = resolve(baseDirectory, String(document.get('filePath')));
  const pathFromBase = relative(baseDirectory, filePath);
  if (isAbsolute(pathFromBase) || pathFromBase.startsWith('..')) { response.status(400).json({ success: false, message: 'Invalid document path', errors: [] }); return; }
  response.type(String(document.get('mimeType'))).setHeader('Content-Disposition', 'inline');
  response.sendFile(filePath, (error) => { if (error && !response.headersSent) response.status(404).json({ success: false, message: 'Document file not found', errors: [] }); });
}

export async function listStudentVouchers(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  response.json({ success: true, message: 'Application vouchers retrieved', data: await AdmissionFeeVoucher.findAll({ where: { applicationId: application.id }, order: [['createdAt', 'DESC']] }) });
}

export async function listStudentPayments(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) { response.status(404).json({ success: false, message: 'Application not found', errors: [] }); return; }
  response.json({ success: true, message: 'Application payments retrieved', data: await Payment.findAll({ where: { applicationId: application.id }, attributes: { exclude: ['verifiedBy'] }, order: [['createdAt', 'DESC']] }) });
}

export async function saveDraft(request: Request, response: Response): Promise<void> {
  const studentId = owned(request);
  const parsed = draftSchema.safeParse(request.body);
  if (!studentId || !parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid application draft', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const input = parsed.data;
  if (!input.id && (!input.admissionSessionId || !input.programAdmissionSessionId)) {
    response.status(400).json({ success: false, message: 'Admission session and programme are required to start a draft', errors: [] });
    return;
  }
  const option = input.admissionSessionId && input.programAdmissionSessionId ? await ProgramAdmissionSession.findOne({
    where: {
      id: input.programAdmissionSessionId,
      admissionSessionId: input.admissionSessionId,
      isAvailable: true,
    },
    include: [{
      model: AdmissionSession,
      as: 'admissionSession',
      where: {
        isActive: true,
        status: 'OPEN',
        applicationStartDate: { [Op.lte]: new Date().toISOString().slice(0, 10) },
        applicationEndDate: { [Op.gte]: new Date().toISOString().slice(0, 10) },
      },
    }],
  }) : true;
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
        where: { id: input.id, studentUserId: studentId, applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] } },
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
        admissionSessionId: input.admissionSessionId as number,
        programAdmissionSessionId: input.programAdmissionSessionId as number,
        applicationSource: 'ONLINE',
        applicationStatus: 'DRAFT',
        paymentStatus: 'UNPAID',
      applicantProfile: {},
      applicantGuardian: {},
      }, { transaction });
    } else if ((input.admissionSessionId && application.admissionSessionId !== input.admissionSessionId) || (input.programAdmissionSessionId && application.programAdmissionSessionId !== input.programAdmissionSessionId)) {
      await rollback();
      response.status(409).json({ success: false, message: 'A saved draft cannot change its programme or session. Start a new draft instead.', errors: [] });
      return;
    }

    if (input.profile) {
      const { firstName, middleName, lastName, fatherName, email, phone, ...profileFields } = input.profile;
      const currentProfile = (application.applicantProfile ?? {}) as Record<string, unknown>;
      await application.update({ applicantProfile: { ...currentProfile, firstName, middleName, lastName, fatherName, email, phone, ...profileFields } }, { transaction });
      const userFields = {
        ...(firstName !== undefined || middleName !== undefined || lastName !== undefined ? { name: [firstName, middleName, lastName].filter(Boolean).join(' ') } : {}),
        ...(email !== undefined ? { email } : {}),
        ...(phone !== undefined ? { phone } : {}),
      };
      if (userFields.name) await User.update(userFields, { where: { id: studentId }, transaction });
      if (email) await AdmissionAccount.update({ email: email.toLowerCase() }, { where: { userId: studentId }, transaction });
    }
    if (input.guardian) {
      await application.update({ applicantGuardian: input.guardian }, { transaction });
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
  const isStaffManualUpload = ['ADMIN', 'SUPER_ADMIN'].includes(request.authenticatedRole?.name ?? '');
  const application = await AdmissionApplication.findOne({
    where: isStaffManualUpload
      ? { id: pathParam(request, 'id'), applicationSource: 'MANUAL', applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] } }
      : { id: pathParam(request, 'id'), studentUserId: owned(request), applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] } },
  });
  if (!application) {
    response.status(404).json({ success: false, message: 'Draft application not found', errors: [] });
    return;
  }
  const documentType = z.string().trim().min(1).max(80).safeParse(request.body.documentType ?? 'ADDITIONAL');
  const allowedDocumentTypes = new Set(['PHOTOGRAPH', 'SIGNATURE', 'CNIC', 'GUARDIAN_CNIC', 'MATRIC_CERTIFICATE', 'MATRIC_TRANSCRIPT', 'INTERMEDIATE_CERTIFICATE', 'INTERMEDIATE_TRANSCRIPT', 'PREVIOUS_DEGREE', 'ADDITIONAL']);
  if (!documentType.success || !allowedDocumentTypes.has(documentType.data)) {
    response.status(400).json({ success: false, message: 'Invalid document type', errors: [] });
    return;
  }
  const extension = file.originalname.toLowerCase().split('.').pop();
  const allowedExtensions = new Set(['pdf', 'jpg', 'jpeg', 'png']);
  if (!extension || !allowedExtensions.has(extension)) {
    response.status(400).json({ success: false, message: 'The file extension does not match an allowed document format', errors: [] });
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
      documentType: documentType.data,
      filePath: relativePath,
      originalFilename: file.originalname.slice(0, 255),
      mimeType: file.mimetype,
      fileSize: file.size,
      verificationStatus: 'PENDING',
      uploadedBy: isStaffManualUpload ? owned(request) : null,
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

export async function saveManualApplication(request: Request, response: Response): Promise<void> {
  const staffId = owned(request);
  const parsed = manualSchema.safeParse(request.body);
  if (!staffId || !parsed.success) { response.status(400).json({ success: false, message: 'Invalid manual application', errors: parsed.success ? [] : parsed.error.issues }); return; }
  const input = parsed.data;
  const option = await ProgramAdmissionSession.findOne({ where: { id: input.programAdmissionSessionId, admissionSessionId: input.admissionSessionId }, include: [{ model: AdmissionSession, as: 'admissionSession' }] });
  if (!option) { response.status(400).json({ success: false, message: 'The selected programme and session are unavailable', errors: [] }); return; }
  const transaction = await sequelize.transaction();
  try {
    let application = input.id ? await AdmissionApplication.findOne({ where: { id: input.id, applicationSource: 'MANUAL', applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] } }, transaction, lock: transaction.LOCK.UPDATE }) : null;
    if (!application) application = await AdmissionApplication.create({ admissionSessionId: input.admissionSessionId, programAdmissionSessionId: input.programAdmissionSessionId, applicationSource: 'MANUAL', applicationStatus: 'DRAFT', paymentStatus: 'UNPAID', applicantProfile: input.profile, applicantGuardian: input.guardian, createdBy: staffId, updatedBy: staffId }, { transaction });
    else await application.update({ applicantProfile: input.profile, applicantGuardian: input.guardian, updatedBy: staffId }, { transaction });
    await AcademicRecord.destroy({ where: { applicationId: application.id }, transaction });
    for (const record of input.academics ?? []) await AcademicRecord.create({ ...record, applicationId: application.id, percentage: pct(record.obtainedMarks, record.totalMarks) }, { transaction });
    await transaction.commit();
    response.status(201).json({ success: true, message: 'Manual application draft saved', data: await AdmissionApplication.findByPk(application.id, { include: [...applicationIncludes, { model: AcademicRecord, as: 'academicRecords' }] }) });
  } catch (error) { await transaction.rollback(); throw error; }
}

export async function submitManualApplication(request: Request, response: Response): Promise<void> {
  const staffId = owned(request);
  const transaction = await sequelize.transaction();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const application = await AdmissionApplication.findOne({ where: { id: pathParam(request, 'id'), applicationSource: 'MANUAL', applicationStatus: 'DRAFT' }, include: [{ model: ProgramAdmissionSession, as: 'programAdmissionSession', where: { isAvailable: true }, include: [{ model: AdmissionSession, as: 'admissionSession', where: { isActive: true, status: 'OPEN', applicationStartDate: { [Op.lte]: today }, applicationEndDate: { [Op.gte]: today } } }] }, { model: ApplicationDocument, as: 'documents' }, { model: AcademicRecord, as: 'academicRecords' }], transaction, lock: transaction.LOCK.UPDATE });
    const profile = application?.applicantProfile as Record<string, unknown> | null;
    const guardian = application?.applicantGuardian as Record<string, unknown> | null;
    const academics = application?.get('academicRecords') as AcademicRecord[] | undefined;
    if (!application) { await transaction.rollback(); response.status(404).json({ success: false, message: 'Manual draft not found or already submitted', errors: [] }); return; }
    const documents = application.get('documents') as ApplicationDocument[] | undefined;
    const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
    const requiredDocuments = (offering.requiredDocuments ?? []).filter((item) => item.required).map((item) => item.documentType);
    const missingDocuments = requiredDocuments.filter((type) => !documents?.some((item) => item.documentType === type && item.verificationStatus !== 'REJECTED'));
    if (!profile?.firstName || !profile?.lastName || !profile?.dateOfBirth || !profile?.cnic || !profile?.address || !guardian?.guardianName || !guardian?.phone || !academics?.length || !documents?.some((item) => item.documentType === 'PHOTOGRAPH') || !documents?.some((item) => item.documentType === 'SIGNATURE') || missingDocuments.length) { await transaction.rollback(); response.status(400).json({ success: false, message: 'Complete required personal, guardian, academic, photograph, signature, and supporting document information before submitting', errors: [{ path: ['documents'], message: `Missing documents: ${['PHOTOGRAPH', 'SIGNATURE', ...missingDocuments].join(', ')}` }] }); return; }
    const fee = Number((application.get('programAdmissionSession') as ProgramAdmissionSession).applicationFee);
    await application.update({ applicationNumber: appNumber(), applicationStatus: 'SUBMITTED', submittedAt: new Date(), updatedBy: staffId }, { transaction });
    await AdmissionStatusHistory.create({ applicationId: application.id, previousStatus: 'DRAFT', newStatus: 'SUBMITTED', changedBy: staffId, remarks: 'Manual application submitted by authorized staff' }, { transaction });
    await AdmissionFeeVoucher.create({ applicationId: application.id, voucherNumber: voucherNumber(), amount: fee, issueDate: new Date(), dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000), status: 'UNPAID' }, { transaction });
    await transaction.commit();
    response.json({ success: true, message: 'Manual application submitted', data: await AdmissionApplication.findByPk(application.id, { include: [...applicationIncludes, { model: AcademicRecord, as: 'academicRecords' }, { model: AdmissionStatusHistory, as: 'statusHistory' }] }) });
  } catch (error) { await transaction.rollback(); throw error; }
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
    const today = new Date().toISOString().slice(0, 10);
    const application = await AdmissionApplication.findOne({
      where: { id: pathParam(request, 'id'), studentUserId: owned(request), applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] } },
      include: [{
        model: ProgramAdmissionSession,
        as: 'programAdmissionSession',
        where: { isAvailable: true },
        include: [{
          model: AdmissionSession,
          as: 'admissionSession',
          where: {
            isActive: true,
            status: 'OPEN',
            applicationStartDate: { [Op.lte]: today },
            applicationEndDate: { [Op.gte]: today },
          },
        }],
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
    const [legacyProfile, legacyGuardian, academics, documents] = await Promise.all([
      StudentProfile.findOne({ where: { userId: studentId }, transaction }),
      StudentGuardian.findOne({ where: { studentUserId: studentId }, transaction }),
      AcademicRecord.findAll({ where: { applicationId: application.id }, transaction }),
      ApplicationDocument.findAll({ where: { applicationId: application.id }, transaction }),
    ]);
    const profile = (application.applicantProfile ?? legacyProfile?.toJSON() ?? {}) as Record<string, unknown>;
    const guardian = (application.applicantGuardian ?? legacyGuardian?.toJSON() ?? {}) as Record<string, unknown>;
    const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
    const requiredQualifications = offering.requiredQualifications ?? [];
    const requiredDocuments = offering.requiredDocuments ?? [];
    if (!requiredQualifications.length) {
      await rollback();
      response.status(409).json({
        success: false,
        message: 'Admission requirements have not been configured for this programme and session',
        errors: [],
      });
      return;
    }
    const recordsByQualification = new Map(academics.map((record) => [String(record.get('qualificationLevel')), record]));
    const missingQualifications = requiredQualifications.filter((level) => !recordsByQualification.has(level));
    const minimumPercentage = Number(offering.minimumPercentage ?? 0);
    const belowMinimum = requiredQualifications.some((level) => {
      const record = recordsByQualification.get(level);
      return record && Number(record.get('percentage')) < minimumPercentage;
    });
    const missingDocuments = requiredDocuments
      .filter((requirement) => requirement.required)
      .filter((requirement) => !documents.some((document) => document.documentType === requirement.documentType
        && document.verificationStatus !== 'REJECTED'
        && document.verificationStatus !== 'CORRECTION_REQUIRED'));
    const invalidMarks = academics.some((record) => Number(record.get('obtainedMarks')) > Number(record.get('totalMarks')));
    if (!profile.dateOfBirth || !profile.cnic || !profile.address || !guardian.guardianName || !guardian.phone
      || missingQualifications.length > 0 || belowMinimum || missingDocuments.length > 0 || invalidMarks) {
      await rollback();
      response.status(400).json({
        success: false,
        message: 'Complete the required personal, guardian, academic, and document information before submitting',
        errors: [
          ...(missingQualifications.length ? [{ path: ['academics'], message: `Required qualifications missing: ${missingQualifications.join(', ')}` }] : []),
          ...(belowMinimum ? [{ path: ['academics'], message: `Required academic records must meet the minimum percentage of ${minimumPercentage}` }] : []),
          ...(missingDocuments.length ? [{ path: ['documents'], message: `Required documents missing: ${missingDocuments.map((item) => item.documentType).join(', ')}` }] : []),
          ...(invalidMarks ? [{ path: ['academics'], message: 'Obtained marks cannot exceed total marks' }] : []),
        ],
      });
      return;
    }

    const isCorrectionSubmission = application.applicationStatus === 'NEEDS_CORRECTION';
    const nextStatus = isCorrectionSubmission ? 'UNDER_REVIEW' : 'SUBMITTED';
    await application.update({
      ...(isCorrectionSubmission ? {} : { applicationNumber: appNumber(), submittedAt: new Date() }),
      applicationStatus: nextStatus,
    }, { transaction });
    await AdmissionStatusHistory.create({
      applicationId: application.id,
      previousStatus: isCorrectionSubmission ? 'NEEDS_CORRECTION' : 'DRAFT',
      newStatus: nextStatus,
      changedBy: studentId,
      remarks: isCorrectionSubmission ? 'Student resubmitted requested corrections' : 'Student submitted online application',
    }, { transaction });
    if (!isCorrectionSubmission) {
      const fee = Number((application.get('programAdmissionSession') as ProgramAdmissionSession).applicationFee);
      await AdmissionFeeVoucher.create({
        applicationId: application.id,
        voucherNumber: voucherNumber(),
        amount: fee,
        issueDate: new Date(),
        dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        status: 'UNPAID',
      }, { transaction });
    }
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
  if (typeof query.applicationSource === 'string' && query.applicationSource !== '') {
    if (!['ONLINE', 'MANUAL'].includes(query.applicationSource)) { response.status(400).json({ success: false, message: 'Invalid application source filter', errors: [] }); return; }
    where.applicationSource = query.applicationSource;
  }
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
  const reasonRequired = ['NEEDS_CORRECTION', 'INELIGIBLE', 'REJECTED'].includes(action);
  if (!reason.success || (reasonRequired && !reason.data)) {
    response.status(400).json({ success: false, message: 'Invalid action reason', errors: reason.success ? [] : reason.error.issues });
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
    let portalCredentials: { email: string | null; studentNumber: string; temporaryPassword: string } | null = null;
    if (action === 'ACCEPTED' && application.studentUserId) {
      const student = await User.findByPk(application.studentUserId, { transaction, lock: transaction.LOCK.UPDATE });
      if (student) {
        const applicantProfile = (application.applicantProfile ?? {}) as Record<string, unknown>;
        const applicantGuardian = (application.applicantGuardian ?? {}) as Record<string, unknown>;
        const existingProfile = await StudentProfile.findOne({ where: { userId: student.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (!existingProfile && Object.keys(applicantProfile).length) {
          await StudentProfile.create({
            userId: student.id,
            firstName: applicantProfile.firstName,
            middleName: applicantProfile.middleName,
            lastName: applicantProfile.lastName,
            fatherName: applicantProfile.fatherName,
            dateOfBirth: applicantProfile.dateOfBirth,
            gender: applicantProfile.gender,
            cnic: applicantProfile.cnic,
            nationality: applicantProfile.nationality,
            address: applicantProfile.address,
            permanentAddress: applicantProfile.permanentAddress,
            city: applicantProfile.city,
            stateProvince: applicantProfile.stateProvince,
            postalCode: applicantProfile.postalCode,
            country: applicantProfile.country,
          }, { transaction });
        }
        if (Object.keys(applicantGuardian).length && applicantGuardian.guardianName && applicantGuardian.relationship && applicantGuardian.phone) {
          await StudentGuardian.findOrCreate({
            where: { studentUserId: student.id },
            defaults: { studentUserId: student.id, guardianName: String(applicantGuardian.guardianName), relationship: String(applicantGuardian.relationship), phone: String(applicantGuardian.phone), occupation: applicantGuardian.occupation ? String(applicantGuardian.occupation) : null, address: applicantGuardian.address ? String(applicantGuardian.address) : null },
            transaction,
          });
        }
        const existingPortalAccount = await StudentsUser.findOne({ where: { userId: student.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (!existingPortalAccount) {
          const temporaryPassword = portalPassword();
          const studentNumber = `NB-${new Date().getFullYear()}-${String(student.id).padStart(5, '0')}`;
          await student.update({ passwordHash: await hash(temporaryPassword, 12) }, { transaction });
          await StudentsUser.create({ userId: student.id, studentNumber, accountStatus: 'ACTIVE' }, { transaction });
          portalCredentials = { email: student.email, studentNumber, temporaryPassword };
        }
      }
    }
    await AdmissionStatusHistory.create({
      applicationId: application.id,
      previousStatus,
      newStatus: action,
      changedBy: owned(request),
      remarks: reason.data,
    }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.json({ success: true, message: action === 'ACCEPTED' ? 'Application accepted and student portal account provisioned' : 'Application status updated', data: { application, portalCredentials } });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function reviewDocument(request: Request, response: Response): Promise<void> {
  const action = pathParam(request, 'action').toLowerCase();
  const parsed = z.object({ reason: z.string().trim().max(2000).optional() }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid document review action', errors: parsed.error.issues });
    return;
  }
  if (!['verify', 'reject'].includes(action) || (action === 'reject' && !parsed.data.reason)) {
    response.status(400).json({ success: false, message: 'Invalid document review action', errors: [] });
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
    const document = await ApplicationDocument.findByPk(pathParam(request, 'documentId'), {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!document) {
      await rollback();
      response.status(404).json({ success: false, message: 'Document not found', errors: [] });
      return;
    }
    if (document.verificationStatus !== 'PENDING') {
      await rollback();
      response.status(409).json({ success: false, message: 'Only pending documents can be reviewed', errors: [] });
      return;
    }
    await document.update({
      verificationStatus: action === 'verify' ? 'VERIFIED' : 'REJECTED',
      verificationRemarks: parsed.data.reason ?? null,
      verifiedBy: owned(request),
      verifiedAt: new Date(),
    }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.json({ success: true, message: 'Document review saved', data: document });
  } catch (error) {
    await rollback();
    throw error;
  }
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

export async function rejectPayment(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ reason: z.string().trim().min(1).max(2000) }).safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: 'A payment rejection reason is required', errors: parsed.error.issues });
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
    const payment = await Payment.findByPk(pathParam(request, 'paymentId'), { transaction, lock: transaction.LOCK.UPDATE });
    if (!payment) {
      await rollback();
      response.status(404).json({ success: false, message: 'Payment not found', errors: [] });
      return;
    }
    if (payment.paymentStatus !== 'PENDING_VERIFICATION') {
      await rollback();
      response.status(409).json({ success: false, message: 'Only pending payments can be rejected', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findByPk(payment.applicationId, { transaction, lock: transaction.LOCK.UPDATE });
    const voucher = await AdmissionFeeVoucher.findByPk(payment.voucherId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!application || !voucher || Number(payment.amount) !== Number(voucher.amount)) {
      await rollback();
      response.status(409).json({ success: false, message: 'Payment does not match an available application voucher', errors: [] });
      return;
    }
    await payment.update({
      paymentStatus: 'FAILED',
      verificationRemarks: parsed.data.reason,
      verifiedBy: owned(request),
      verifiedAt: new Date(),
    }, { transaction });
    await voucher.update({ status: 'UNPAID' }, { transaction });
    await application.update({ paymentStatus: 'UNPAID' }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.json({ success: true, message: 'Payment rejected; the voucher is available for a new payment reference', data: payment });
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
