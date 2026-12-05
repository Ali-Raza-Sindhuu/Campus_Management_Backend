import { randomBytes } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Request, Response } from 'express';
import { Op, type Transaction } from 'sequelize';
import { z } from 'zod';
import { ensureDatabaseConnection, sequelize } from '../../../../db/connection.js';
import {
  isTransientDatabaseConnectionError,
  retryDatabaseOperation,
} from '../../../../db/connectionErrors.js';
import { config } from '../../../../config/env.js';
import {
  canAdvanceApplicationToReview,
  evaluateDirectAdmissionReadiness,
  isApplicationActionBlockedByFee,
} from '../../student-records/services/admissionReadiness.js';
import { assertApplicationEligibleForCurrentRules, latestApplicationEligibility } from '../services/admissionEligibilityService.js';
import { AdmissionEligibilityError } from '../services/admissionEligibilityService.js';
import { assertReapplicationAllowed } from '../services/admissionApplicationService.js';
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
  User,
} from '../../../../models/index.js';
import {
  AdmissionDocumentReviewHistory,
  AdmissionPaymentVerificationHistory,
  DirectAdmissionDecision,
} from '../models/admissionWorkflow.js';

const appNumber = () =>
  `APP-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
const voucherNumber = () =>
  `VCH-${new Date().getFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;
const pct = (obtained: number, total: number) => Math.round((obtained / total) * 10000) / 100;
const owned = (request: Request) => request.authenticatedUser?.id;
const ownedAdmissionAccount = (request: Request) => request.admissionAccount?.id;
const pathParam = (request: Request, name: string): string => {
  const value = request.params[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
};

async function advanceApplicationToReviewIfReady(
  application: AdmissionApplication,
  actorId: number | undefined,
  transaction: Transaction,
): Promise<boolean> {
  if (application.applicationStatus !== 'SUBMITTED') return false;

  const offering = await ProgramAdmissionSession.findByPk(
    application.programAdmissionSessionId,
    { transaction },
  );
  if (!offering) {
    throw new Error(`Admission offering not found for application ${application.id}`);
  }

  const requiredDocumentTypes = [
    ...new Set([
      'PHOTOGRAPH',
      'SIGNATURE',
      ...(offering.requiredDocuments ?? [])
        .filter((requirement) => requirement.required)
        .map((requirement) => requirement.documentType),
    ]),
  ];
  const documents = await ApplicationDocument.findAll({
    where: {
      applicationId: application.id,
      documentType: { [Op.in]: requiredDocumentTypes },
    },
    transaction,
  });
  if (
    !canAdvanceApplicationToReview({
      applicationStatus: application.applicationStatus,
      applicationFee: offering.applicationFee,
      paymentStatus: application.paymentStatus,
      requiredDocumentTypes,
      documents: documents.map((document) => ({
        documentType: document.documentType,
        verificationStatus: document.verificationStatus,
      })),
    })
  ) {
    return false;
  }

  await application.update({ applicationStatus: 'UNDER_REVIEW' }, { transaction });
  await AdmissionStatusHistory.create(
    {
      applicationId: application.id,
      previousStatus: 'SUBMITTED',
      newStatus: 'UNDER_REVIEW',
      changedBy: actorId ?? null,
      remarks: 'Payment and required documents verified; application moved to review',
    },
    { transaction },
  );
  return true;
}

const draftSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  admissionSessionId: z.coerce.number().int().positive().optional(),
  programAdmissionSessionId: z.coerce.number().int().positive().optional(),
  profile: z
    .object({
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
    })
    .optional(),
  guardian: z
    .object({
      guardianName: z.string().trim().min(2).max(150),
      relationship: z.string().trim().min(2).max(60),
      phone: z.string().trim().min(5).max(30),
      occupation: z.string().trim().max(100).optional(),
      address: z.string().trim().max(2000).optional(),
    })
    .optional(),
  academics: z
    .array(
      z.object({
        qualificationLevel: z.string().trim().min(1).max(40),
        institutionName: z.string().trim().min(1).max(180),
        board: z.string().trim().max(120).optional(),
        rollNumber: z.string().trim().max(80).optional(),
        passingYear: z.coerce.number().int().min(1900).max(2100),
        obtainedMarks: z.coerce.number().min(0),
        totalMarks: z.coerce.number().positive(),
        cgpa: z.number().min(0).max(4).nullable().optional(),
        subjects: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
        grade: z.string().trim().max(30).optional(),
        subjectGroup: z.string().trim().max(100).optional(),
      })
    )
    .max(10)
    .optional(),
});

const manualSchema = z.object({
  id: z.coerce.number().int().positive().optional(),
  admissionSessionId: z.coerce.number().int().positive(),
  programAdmissionSessionId: z.coerce.number().int().positive(),
  profile: draftSchema.shape.profile
    .unwrap()
    .extend({
      email: z.string().trim().email().optional(),
      phone: z.string().trim().max(30).optional(),
    }),
  guardian: draftSchema.shape.guardian,
  academics: draftSchema.shape.academics,
});

const isValidFile = (mimeType: string, buffer: Buffer): boolean => {
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).toString() === '%PDF-';
  if (mimeType === 'image/jpeg')
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mimeType === 'image/png')
    return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return false;
};

const applicationIncludes = [
  { model: AdmissionSession, as: 'admissionSession' },
  {
    model: ProgramAdmissionSession,
    as: 'programAdmissionSession',
    include: [
      {
        model: Program,
        as: 'program',
        include: [
          { model: Department, as: 'department' },
          { model: Degree, as: 'degree' },
        ],
      },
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
    include: [
      {
        model: ProgramAdmissionSession,
        as: 'programs',
        where: { isAvailable: true },
        required: true,
        include: [{ model: Program, as: 'program', where: { isActive: true, isPublic: true, programmeStatus: 'ACTIVE' }, required: true }],
      },
    ],
    order: [['applicationStartDate', 'ASC']],
  });
  response.json({
    success: true,
    message: 'Available admission options retrieved',
    data: sessions,
  });
}

export async function listStudentApplications(request: Request, response: Response): Promise<void> {
  const rows = await AdmissionApplication.findAll({
    where: { admissionAccountId: ownedAdmissionAccount(request), applicationSource: 'ONLINE' },
    include: [
      ...applicationIncludes,
      { model: AcademicRecord, as: 'academicRecords' },
      {
        model: User,
        as: 'student',
        attributes: ['id'],
        include: [
          { model: StudentProfile, as: 'studentProfile' },
          { model: StudentGuardian, as: 'guardians' },
        ],
      },
      { model: AdmissionStatusHistory, as: 'statusHistory' },
    ],
    order: [['createdAt', 'DESC']],
  });
  response.json({ success: true, message: 'Applications retrieved', data: rows });
}

export async function getStudentApplication(request: Request, response: Response): Promise<void> {
  const row = await AdmissionApplication.findOne({
    where: {
      id: request.params.id,
      admissionAccountId: ownedAdmissionAccount(request),
      applicationSource: 'ONLINE',
    },
    include: [
      ...applicationIncludes,
      { model: AcademicRecord, as: 'academicRecords' },
      { model: AdmissionStatusHistory, as: 'statusHistory' },
      {
        model: User,
        as: 'student',
        attributes: ['id', 'name', 'email', 'phone'],
        include: [
          { model: StudentProfile, as: 'studentProfile' },
          { model: StudentGuardian, as: 'guardians' },
        ],
      },
    ],
  });
  if (!row) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  const offering = row.get('programAdmissionSession') as ProgramAdmissionSession;
  const documents = row.get('documents') as ApplicationDocument[];
  const eligibilityEvaluation = await latestApplicationEligibility(row.id);
  const evaluationResult = eligibilityEvaluation?.snapshot as { result?: { rules?: Array<{ passed: boolean; message: string }> } } | undefined;
  const readiness = evaluateDirectAdmissionReadiness({
    applicationStatus: row.applicationStatus,
    paymentStatus: row.paymentStatus,
    paymentTiming: offering.paymentTiming,
    offeringAvailable: offering.isAvailable,
    eligibilityPassed: eligibilityEvaluation?.outcome === 'PASS',
    eligibilityMessages: evaluationResult?.result?.rules?.filter((rule) => !rule.passed).map((rule) => rule.message) ?? [],
    requiredDocuments: (offering.requiredDocuments ?? []).map((requirement) => ({
      documentType: requirement.documentType,
      required: requirement.required,
      verificationStatus:
        documents.find((document) => document.documentType === requirement.documentType)
          ?.verificationStatus ?? 'MISSING',
    })),
  });
  response.json({
    success: true,
    message: 'Application retrieved',
    data: { ...row.toJSON(), readiness, eligibilityEvaluation },
  });
}

async function ownedApplication(request: Request): Promise<AdmissionApplication | null> {
  return AdmissionApplication.findOne({
    where: {
      id: pathParam(request, 'id'),
      admissionAccountId: ownedAdmissionAccount(request),
      applicationSource: 'ONLINE',
    },
  });
}

export async function studentApplicationProgress(
  request: Request,
  response: Response
): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  const [academicCount, documentCount] = await Promise.all([
    AcademicRecord.count({ where: { applicationId: application.id } }),
    ApplicationDocument.count({ where: { applicationId: application.id } }),
  ]);
  response.json({
    success: true,
    message: 'Application progress retrieved',
    data: {
      applicationId: application.id,
      applicationStatus: application.applicationStatus,
      paymentStatus: application.paymentStatus,
      steps: {
        programmeSelected: Boolean(application.programAdmissionSessionId),
        personalInformation: true,
        academicRecords: academicCount > 0,
        documents: documentCount > 0,
        submitted: application.applicationStatus !== 'DRAFT',
        voucherGenerated: Boolean(
          await AdmissionFeeVoucher.count({ where: { applicationId: application.id } })
        ),
      },
    },
  });
}

export async function listStudentDocuments(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  response.json({
    success: true,
    message: 'Application documents retrieved',
    data: await ApplicationDocument.findAll({
      where: { applicationId: application.id },
      attributes: { exclude: ['filePath'] },
      order: [['createdAt', 'ASC']],
    }),
  });
}

export async function getStudentDocument(request: Request, response: Response): Promise<void> {
  const document = await ApplicationDocument.findByPk(pathParam(request, 'documentId'));
  if (!document) {
    response.status(404).json({ success: false, message: 'Document not found', errors: [] });
    return;
  }
  const application = await AdmissionApplication.findOne({
    where: {
      id: document.applicationId,
      admissionAccountId: ownedAdmissionAccount(request),
      applicationSource: 'ONLINE',
    },
  });
  if (!application) {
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
  response.type(String(document.get('mimeType'))).setHeader('Content-Disposition', 'inline');
  response.sendFile(filePath, (error) => {
    if (error && !response.headersSent)
      response.status(404).json({ success: false, message: 'Document file not found', errors: [] });
  });
}

export async function listStudentVouchers(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  response.json({
    success: true,
    message: 'Application vouchers retrieved',
    data: await AdmissionFeeVoucher.findAll({
      where: { applicationId: application.id },
      order: [['createdAt', 'DESC']],
    }),
  });
}

export async function listStudentPayments(request: Request, response: Response): Promise<void> {
  const application = await ownedApplication(request);
  if (!application) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  response.json({
    success: true,
    message: 'Application payments retrieved',
    data: await Payment.findAll({
      where: { applicationId: application.id },
      attributes: { exclude: ['verifiedBy'] },
      order: [['createdAt', 'DESC']],
    }),
  });
}

export async function saveDraft(request: Request, response: Response): Promise<void> {
  const studentId = request.admissionAccount?.userId;
  const admissionAccountId = ownedAdmissionAccount(request);
  const parsed = draftSchema.safeParse(request.body);
  if (!studentId || !parsed.success) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Invalid application draft',
        errors: parsed.success ? [] : parsed.error.issues,
      });
    return;
  }
  const input = parsed.data;
  try {
    await ensureDatabaseConnection();
  } catch (error) {
    response
      .status(503)
      .json({
        success: false,
        message: 'The database is temporarily unavailable. Please try saving again.',
        errors: [],
      });
    console.error('Admission draft database health check failed.', error);
    return;
  }
  if (!input.id && (!input.admissionSessionId || !input.programAdmissionSessionId)) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Admission session and programme are required to start a draft',
        errors: [],
      });
    return;
  }
  const option =
    input.admissionSessionId && input.programAdmissionSessionId
      ? await ProgramAdmissionSession.findOne({
          where: {
            id: input.programAdmissionSessionId,
            admissionSessionId: input.admissionSessionId,
            isAvailable: true,
          },
          include: [
            {
              model: AdmissionSession,
              as: 'admissionSession',
              where: {
                isActive: true,
                status: 'OPEN',
                applicationStartDate: { [Op.lte]: new Date().toISOString().slice(0, 10) },
                applicationEndDate: { [Op.gte]: new Date().toISOString().slice(0, 10) },
              },
            },
          ],
        })
      : true;
  if (!option) {
    response
      .status(400)
      .json({
        success: false,
        message: 'The selected admission option is unavailable',
        errors: [],
      });
    return;
  }
  if (!input.id) {
    const existing = await AdmissionApplication.findOne({
      where: {
        admissionAccountId,
        admissionSessionId: input.admissionSessionId,
        programAdmissionSessionId: input.programAdmissionSessionId,
        applicationStatus: { [Op.ne]: 'DRAFT' },
      },
    });
    if (existing) {
      response
        .status(409)
        .json({
          success: false,
          message: 'An application already exists for this programme and session',
          errors: [],
        });
      return;
    }
  }

  const saveDraftTransaction = async (): Promise<AdmissionApplication | undefined> => {
    const transaction = await sequelize.transaction();
    let transactionOpen = true;
    const rollback = async () => {
      if (!transactionOpen) return;
      transactionOpen = false;
      try {
        await transaction.rollback();
      } catch (rollbackError) {
        console.error('Admission draft rollback could not complete.', {
          message: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        });
      }
    };
    try {
      let application = input.id
        ? await AdmissionApplication.findOne({
            where: {
              id: input.id,
              admissionAccountId,
              applicationSource: 'ONLINE',
              applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] },
            },
            transaction,
            lock: transaction.LOCK.UPDATE,
          })
        : await AdmissionApplication.findOne({
            where: {
              admissionAccountId,
              admissionSessionId: input.admissionSessionId,
              programAdmissionSessionId: input.programAdmissionSessionId,
              applicationStatus: 'DRAFT',
            },
            transaction,
            lock: transaction.LOCK.UPDATE,
          });

      if (input.id && !application) {
        await rollback();
        response
          .status(404)
          .json({ success: false, message: 'Draft application not found', errors: [] });
        return undefined;
      }

      if (!application) {
        application = await AdmissionApplication.create(
          {
            admissionAccountId,
            studentUserId: studentId,
            admissionSessionId: input.admissionSessionId as number,
            programAdmissionSessionId: input.programAdmissionSessionId as number,
            applicationSource: 'ONLINE',
            applicationStatus: 'DRAFT',
            paymentStatus: 'UNPAID',
            applicantProfile: {},
            applicantGuardian: {},
          },
          { transaction }
        );
        const offering = await ProgramAdmissionSession.findByPk(
          application.programAdmissionSessionId,
          { transaction }
        );
        if (offering?.paymentTiming === 'BEFORE_SUBMISSION') {
          const now = new Date();
          await AdmissionFeeVoucher.create(
            {
              applicationId: application.id,
              voucherNumber: voucherNumber(),
              amount: offering.applicationFee,
              issueDate: now,
              dueDate: new Date(now.getTime() + 14 * 86400000),
              status: 'UNPAID',
            },
            { transaction }
          );
        }
      } else if (
        (input.admissionSessionId && application.admissionSessionId !== input.admissionSessionId) ||
        (input.programAdmissionSessionId &&
          application.programAdmissionSessionId !== input.programAdmissionSessionId)
      ) {
        await rollback();
        response
          .status(409)
          .json({
            success: false,
            message:
              'A saved draft cannot change its programme or session. Start a new draft instead.',
            errors: [],
          });
        return undefined;
      }

      if (input.profile) {
        const { firstName, middleName, lastName, fatherName, email, phone, ...profileFields } =
          input.profile;
        const currentProfile = (application.applicantProfile ?? {}) as Record<string, unknown>;
        await application.update(
          {
            applicantProfile: {
              ...currentProfile,
              firstName,
              middleName,
              lastName,
              fatherName,
              email,
              phone,
              ...profileFields,
            },
          },
          { transaction }
        );
        const userFields = {
          ...(firstName !== undefined || middleName !== undefined || lastName !== undefined
            ? { name: [firstName, middleName, lastName].filter(Boolean).join(' ') }
            : {}),
          ...(email !== undefined ? { email } : {}),
          ...(phone !== undefined ? { phone } : {}),
        };
        if (userFields.name)
          await AdmissionAccount.update(
            { name: userFields.name },
            { where: { id: admissionAccountId }, transaction }
          );
        if (email)
          await AdmissionAccount.update(
            { email: email.toLowerCase() },
            { where: { id: admissionAccountId }, transaction }
          );
      }
      if (input.guardian) {
        await application.update({ applicantGuardian: input.guardian }, { transaction });
      }
      if (input.academics) {
        await AcademicRecord.destroy({ where: { applicationId: application.id }, transaction });
        for (const record of input.academics) {
          if (record.obtainedMarks > record.totalMarks) {
            await rollback();
            response
              .status(400)
              .json({
                success: false,
                message: 'Obtained marks cannot exceed total marks',
                errors: [],
              });
            return undefined;
          }
          await AcademicRecord.create(
            {
              ...record,
              applicationId: application.id,
              percentage: pct(record.obtainedMarks, record.totalMarks),
            },
            { transaction }
          );
        }
      }
      const offeringForVoucher = await ProgramAdmissionSession.findByPk(
        application.programAdmissionSessionId,
        { transaction }
      );
      if (
        offeringForVoucher?.paymentTiming === 'BEFORE_SUBMISSION' &&
        !(await AdmissionFeeVoucher.findOne({
          where: { applicationId: application.id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        }))
      ) {
        const now = new Date();
        await AdmissionFeeVoucher.create(
          {
            applicationId: application.id,
            voucherNumber: voucherNumber(),
            amount: offeringForVoucher.applicationFee,
            issueDate: now,
            dueDate: new Date(now.getTime() + 14 * 86400000),
            status: 'UNPAID',
          },
          { transaction }
        );
      }
      await transaction.commit();
      transactionOpen = false;
      const saved = await AdmissionApplication.findByPk(application.id, {
        include: [
          ...applicationIncludes,
          { model: AcademicRecord, as: 'academicRecords' },
          {
            model: User,
            as: 'student',
            attributes: ['id'],
            include: [
              { model: StudentProfile, as: 'studentProfile' },
              { model: StudentGuardian, as: 'guardians' },
            ],
          },
        ],
      });
      if (!saved) throw new Error('Saved application draft could not be loaded after commit.');
      return saved;
    } catch (error) {
      await rollback();
      throw error;
    }
  };

  try {
    const saved = await retryDatabaseOperation(saveDraftTransaction, ensureDatabaseConnection);
    if (!saved) return;
    response.status(201).json({ success: true, message: 'Application draft saved', data: saved });
  } catch (error) {
    if ((error as { name?: string }).name === 'SequelizeUniqueConstraintError') {
      response
        .status(409)
        .json({
          success: false,
          message: 'An application already exists for this programme and session',
          errors: [],
        });
      return;
    }
    if (isTransientDatabaseConnectionError(error)) {
      console.error('Admission draft could not be saved after reconnecting to the database.', {
        message: error instanceof Error ? error.message : String(error),
      });
      response
        .status(503)
        .json({
          success: false,
          message: 'The database is temporarily unavailable. Please try saving again.',
          errors: [],
        });
      return;
    }
    throw error;
  }
}

export async function uploadDocument(request: Request, response: Response): Promise<void> {
  const file = request.file;
  if (!file || !isValidFile(file.mimetype, file.buffer)) {
    response
      .status(400)
      .json({ success: false, message: 'Upload a valid PDF, JPEG, or PNG document', errors: [] });
    return;
  }
  const isStaffManualUpload = ['ADMIN', 'SUPER_ADMIN'].includes(
    request.authenticatedRole?.name ?? ''
  );
  const application = await AdmissionApplication.findOne({
    where: isStaffManualUpload
      ? {
          id: pathParam(request, 'id'),
          applicationSource: 'MANUAL',
          applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] },
        }
      : {
          id: pathParam(request, 'id'),
          admissionAccountId: ownedAdmissionAccount(request),
          applicationSource: 'ONLINE',
          applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] },
        },
  });
  if (!application) {
    response
      .status(404)
      .json({ success: false, message: 'Draft application not found', errors: [] });
    return;
  }
  const documentType = z
    .string()
    .trim()
    .min(1)
    .max(80)
    .safeParse(request.body.documentType ?? 'ADDITIONAL');
  const allowedDocumentTypes = new Set([
    'PHOTOGRAPH',
    'SIGNATURE',
    'IDENTITY',
    'CNIC',
    'GUARDIAN_CNIC',
    'MATRIC_CERTIFICATE',
    'MATRIC_TRANSCRIPT',
    'INTERMEDIATE_CERTIFICATE',
    'INTERMEDIATE_TRANSCRIPT',
    'PREVIOUS_DEGREE',
    'STATEMENT_OF_PURPOSE',
    'RESEARCH_PROPOSAL',
    'PORTFOLIO',
    'REFEREE_LETTER',
    'ADDITIONAL',
  ]);
  if (!documentType.success || !allowedDocumentTypes.has(documentType.data)) {
    response.status(400).json({ success: false, message: 'Invalid document type', errors: [] });
    return;
  }
  const extension = file.originalname.toLowerCase().split('.').pop();
  const allowedExtensions = new Set(['pdf', 'jpg', 'jpeg', 'png']);
  if (!extension || !allowedExtensions.has(extension)) {
    response
      .status(400)
      .json({
        success: false,
        message: 'The file extension does not match an allowed document format',
        errors: [],
      });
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
      data: {
        id: document.id,
        documentType: document.documentType,
        verificationStatus: document.verificationStatus,
      },
    });
  } catch (error) {
    await unlink(filePath);
    throw error;
  }
}

export async function submitBankPaymentEvidence(
  request: Request,
  response: Response
): Promise<void> {
  const file = request.file;
  if (!file || !isValidFile(file.mimetype, file.buffer)) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Upload a valid bank payment receipt (PDF, JPEG, or PNG)',
        errors: [],
      });
    return;
  }
  const reference = z.string().trim().min(4).max(120).safeParse(request.body.bankReference);
  if (!reference.success) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Enter the bank transaction reference',
        errors: reference.error.issues,
      });
    return;
  }
  const isStaff = ['ADMIN', 'SUPER_ADMIN'].includes(request.authenticatedRole?.name ?? '');
  const transaction = await sequelize.transaction();
  let writtenFile: string | null = null;
  try {
    const application = await AdmissionApplication.findOne({
      where: isStaff
        ? { id: pathParam(request, 'id'), applicationSource: 'MANUAL' }
        : {
            id: pathParam(request, 'id'),
            admissionAccountId: ownedAdmissionAccount(request),
            applicationSource: 'ONLINE',
          },
      include: [{ model: ProgramAdmissionSession, as: 'programAdmissionSession' }],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await transaction.rollback();
      response.status(404).json({ success: false, message: 'Application not found', errors: [] });
      return;
    }
    const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
    const canResubmitRejectedManualPayment =
      isStaff &&
      application.applicationSource === 'MANUAL' &&
      application.paymentStatus === 'UNPAID' &&
      ['SUBMITTED', 'UNDER_REVIEW'].includes(application.applicationStatus);
    if (
      offering.paymentTiming === 'BEFORE_SUBMISSION' &&
      !['DRAFT', 'NEEDS_CORRECTION'].includes(application.applicationStatus) &&
      !canResubmitRejectedManualPayment
    ) {
      await transaction.rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'This voucher is not available for pre-submission payment',
          errors: [],
        });
      return;
    }
    if (
      offering.paymentTiming === 'AFTER_SUBMISSION' &&
      ['DRAFT', 'NEEDS_CORRECTION'].includes(application.applicationStatus)
    ) {
      await transaction.rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'Submit the application before making this payment',
          errors: [],
        });
      return;
    }
    if (['PAID', 'WAIVED'].includes(application.paymentStatus)) {
      await transaction.rollback();
      response
        .status(409)
        .json({ success: false, message: 'This application fee is already satisfied', errors: [] });
      return;
    }
    const voucher = await AdmissionFeeVoucher.findOne({
      where: { applicationId: application.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!voucher || !['UNPAID', 'EXPIRED'].includes(voucher.status)) {
      await transaction.rollback();
      response
        .status(409)
        .json({ success: false, message: 'An available unpaid voucher is required', errors: [] });
      return;
    }
    const pending = await Payment.findOne({
      where: { voucherId: voucher.id, paymentStatus: 'PENDING_VERIFICATION' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (pending) {
      await transaction.rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'Payment evidence is already awaiting verification',
          errors: [],
        });
      return;
    }
    const extension = file.originalname.toLowerCase().split('.').pop();
    const extensionByMime: Record<string, string> = {
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/png': 'png',
    };
    if (
      !extension ||
      !['pdf', 'jpg', 'jpeg', 'png'].includes(extension) ||
      !extensionByMime[file.mimetype]
    ) {
      await transaction.rollback();
      response
        .status(400)
        .json({
          success: false,
          message: 'The file extension does not match an allowed document format',
          errors: [],
        });
      return;
    }
    const relativePath = `${application.id}/${randomBytes(16).toString('hex')}.${extensionByMime[file.mimetype]}`;
    const baseDirectory = resolve(config.uploads.directory);
    const filePath = resolve(baseDirectory, relativePath);
    const relativePathCheck = relative(baseDirectory, filePath);
    if (isAbsolute(relativePathCheck) || relativePathCheck.startsWith('..')) {
      await transaction.rollback();
      response.status(400).json({ success: false, message: 'Invalid upload path', errors: [] });
      return;
    }
    await mkdir(resolve(filePath, '..'), { recursive: true });
    await writeFile(filePath, file.buffer, { flag: 'wx' });
    writtenFile = filePath;
    const document = await ApplicationDocument.create(
      {
        applicationId: application.id,
        documentType: 'BANK_PAYMENT_PROOF',
        filePath: relativePath,
        originalFilename: file.originalname.slice(0, 255),
        mimeType: file.mimetype,
        fileSize: file.size,
        verificationStatus: 'PENDING',
        uploadedBy: isStaff ? owned(request) : null,
      },
      { transaction }
    );
    const payment = await Payment.create(
      {
        applicationId: application.id,
        voucherId: voucher.id,
        amount: voucher.amount,
        paymentMethod: 'BANK_TRANSFER',
        transactionReference: reference.data,
        paymentStatus: 'PENDING_VERIFICATION',
      },
      { transaction }
    );
    await voucher.update({ status: 'PENDING_VERIFICATION' }, { transaction });
    await application.update({ paymentStatus: 'PENDING_VERIFICATION' }, { transaction });
    await transaction.commit();
    response
      .status(201)
      .json({
        success: true,
        message: 'Bank payment evidence submitted for verification',
        data: {
          documentId: document.id,
          paymentId: payment.id,
          paymentStatus: payment.paymentStatus,
          voucherId: voucher.id,
        },
      });
  } catch (error) {
    await transaction.rollback();
    if (writtenFile) await unlink(writtenFile).catch(() => undefined);
    throw error;
  }
}

export async function saveManualApplication(request: Request, response: Response): Promise<void> {
  const staffId = owned(request);
  const parsed = manualSchema.safeParse(request.body);
  if (!staffId || !parsed.success) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Invalid manual application',
        errors: parsed.success ? [] : parsed.error.issues,
      });
    return;
  }
  const input = parsed.data;
  const option = await ProgramAdmissionSession.findOne({
    where: { id: input.programAdmissionSessionId, admissionSessionId: input.admissionSessionId },
    include: [{ model: AdmissionSession, as: 'admissionSession' }],
  });
  if (!option) {
    response
      .status(400)
      .json({
        success: false,
        message: 'The selected programme and session are unavailable',
        errors: [],
      });
    return;
  }
  const transaction = await sequelize.transaction();
  try {
    let application = input.id
      ? await AdmissionApplication.findOne({
          where: {
            id: input.id,
            applicationSource: 'MANUAL',
            applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] },
          },
          transaction,
          lock: transaction.LOCK.UPDATE,
        })
      : null;
    if (!application)
      application = await AdmissionApplication.create(
        {
          admissionSessionId: input.admissionSessionId,
          programAdmissionSessionId: input.programAdmissionSessionId,
          applicationSource: 'MANUAL',
          applicationStatus: 'DRAFT',
          paymentStatus: 'UNPAID',
          applicantProfile: input.profile,
          applicantGuardian: input.guardian,
          createdBy: staffId,
          updatedBy: staffId,
        },
        { transaction }
      );
    else
      await application.update(
        { applicantProfile: input.profile, applicantGuardian: input.guardian, updatedBy: staffId },
        { transaction }
      );
    await AcademicRecord.destroy({ where: { applicationId: application.id }, transaction });
    for (const record of input.academics ?? [])
      await AcademicRecord.create(
        {
          ...record,
          applicationId: application.id,
          percentage: pct(record.obtainedMarks, record.totalMarks),
        },
        { transaction }
      );
    if (
      option.paymentTiming === 'BEFORE_SUBMISSION' &&
      !(await AdmissionFeeVoucher.findOne({
        where: { applicationId: application.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      }))
    ) {
      const now = new Date();
      await AdmissionFeeVoucher.create(
        {
          applicationId: application.id,
          voucherNumber: voucherNumber(),
          amount: option.applicationFee,
          issueDate: now,
          dueDate: new Date(now.getTime() + 14 * 86400000),
          status: 'UNPAID',
        },
        { transaction }
      );
    }
    await transaction.commit();
    response
      .status(201)
      .json({
        success: true,
        message: 'Manual application draft saved',
        data: await AdmissionApplication.findByPk(application.id, {
          include: [...applicationIncludes, { model: AcademicRecord, as: 'academicRecords' }],
        }),
      });
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function submitManualApplication(request: Request, response: Response): Promise<void> {
  const staffId = owned(request);
  const transaction = await sequelize.transaction();
  try {
    const applicationWhere = {
      id: pathParam(request, 'id'),
      applicationSource: 'MANUAL',
      applicationStatus: 'DRAFT',
    };
    const draft = await AdmissionApplication.findOne({
      where: applicationWhere,
      attributes: ['id', 'programAdmissionSessionId'],
      transaction,
    });
    if (!draft) {
      await transaction.rollback();
      response.status(404).json({ success: false, message: 'Manual draft not found or already submitted', errors: [] });
      return;
    }
    const initialOffering = await ProgramAdmissionSession.findByPk(draft.programAdmissionSessionId, { transaction });
    const admissionSession = initialOffering
      ? await AdmissionSession.findByPk(initialOffering.admissionSessionId, { transaction, lock: transaction.LOCK.UPDATE })
      : null;
    const today = new Date().toISOString().slice(0, 10);
    if (
      !admissionSession ||
      !admissionSession.isActive ||
      admissionSession.status !== 'OPEN' ||
      admissionSession.applicationStartDate > today ||
      admissionSession.applicationEndDate < today
    ) {
      await transaction.rollback();
      response.status(409).json({ success: false, message: 'The selected admission session is not currently accepting submissions', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findOne({
      where: applicationWhere,
      include: [
        {
          model: ProgramAdmissionSession,
          as: 'programAdmissionSession',
          required: true,
          include: [{ model: AdmissionSession, as: 'admissionSession', required: true }],
        },
        { model: ApplicationDocument, as: 'documents' },
        { model: AcademicRecord, as: 'academicRecords' },
      ],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await transaction.rollback();
      response
        .status(404)
        .json({
          success: false,
          message: 'Manual draft not found or already submitted',
          errors: [],
        });
      return;
    }
    const profile = application.applicantProfile as Record<string, unknown> | null;
    const guardian = application.applicantGuardian as Record<string, unknown> | null;
    const academics = application.get('academicRecords') as AcademicRecord[] | undefined;
    const documents = application.get('documents') as ApplicationDocument[] | undefined;
    const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
    const applicationStartDate = admissionSession.applicationStartDate;
    const applicationEndDate = admissionSession.applicationEndDate;
    if (
      !offering?.isAvailable ||
      !admissionSession?.isActive ||
      admissionSession.status !== 'OPEN' ||
      !applicationStartDate ||
      !applicationEndDate ||
      applicationStartDate > today ||
      applicationEndDate < today
    ) {
      await transaction.rollback();
      response.status(409).json({
        success: false,
        message: 'The selected admission session is not currently accepting submissions',
        errors: [],
      });
      return;
    }
    if (
      offering.paymentTiming === 'BEFORE_SUBMISSION' &&
      !['PAID', 'WAIVED', 'PENDING_VERIFICATION'].includes(application.paymentStatus)
    ) {
      await transaction.rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'Pay the admission processing fee before submitting this application',
          errors: [],
        });
      return;
    }
    const requiredDocuments = (offering.requiredDocuments ?? [])
      .filter((item) => item.required)
      .map((item) => item.documentType);
    const missingDocuments = requiredDocuments.filter(
      (type) =>
        !documents?.some(
          (item) => item.documentType === type && item.verificationStatus !== 'REJECTED'
        )
    );
    if (
      !profile?.firstName ||
      !profile?.lastName ||
      !profile?.dateOfBirth ||
      !profile?.cnic ||
      !profile?.address ||
      !guardian?.guardianName ||
      !guardian?.phone ||
      !academics?.length ||
      !documents?.some((item) => item.documentType === 'PHOTOGRAPH') ||
      !documents?.some((item) => item.documentType === 'SIGNATURE') ||
      missingDocuments.length
    ) {
      await transaction.rollback();
      response
        .status(400)
        .json({
          success: false,
          message:
            'Complete required personal, guardian, academic, photograph, signature, and supporting document information before submitting',
          errors: [
            {
              path: ['documents'],
              message: `Missing documents: ${['PHOTOGRAPH', 'SIGNATURE', ...missingDocuments].join(', ')}`,
            },
          ],
        });
      return;
    }
    await assertReapplicationAllowed(application, transaction);
    const fee = Number(
      (application.get('programAdmissionSession') as ProgramAdmissionSession).applicationFee
    );
    await application.update(
      {
        applicationNumber: appNumber(),
        applicationStatus: 'SUBMITTED',
        submittedAt: new Date(),
        updatedBy: staffId,
      },
      { transaction }
    );
    await AdmissionStatusHistory.create(
      {
        applicationId: application.id,
        previousStatus: 'DRAFT',
        newStatus: 'SUBMITTED',
        changedBy: staffId,
        remarks: 'Manual application submitted by authorized staff',
      },
      { transaction }
    );
    const existingVoucher = await AdmissionFeeVoucher.findOne({
      where: { applicationId: application.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!existingVoucher) {
      await AdmissionFeeVoucher.create(
        {
          applicationId: application.id,
          voucherNumber: voucherNumber(),
          amount: fee,
          issueDate: new Date(),
          dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
          status: 'UNPAID',
        },
        { transaction }
      );
    }
    await transaction.commit();
    response.json({
      success: true,
      message: 'Manual application submitted',
      data: await AdmissionApplication.findByPk(application.id, {
        include: [
          ...applicationIncludes,
          { model: AcademicRecord, as: 'academicRecords' },
          { model: AdmissionStatusHistory, as: 'statusHistory' },
        ],
      }),
    });
  } catch (error) {
    await transaction.rollback();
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
    const today = new Date().toISOString().slice(0, 10);
    const applicationWhere = {
      id: pathParam(request, 'id'),
      admissionAccountId: ownedAdmissionAccount(request),
      applicationSource: 'ONLINE',
      applicationStatus: { [Op.in]: ['DRAFT', 'NEEDS_CORRECTION'] },
    };
    const draft = await AdmissionApplication.findOne({
      where: applicationWhere,
      attributes: ['id', 'programAdmissionSessionId'],
      transaction,
    });
    if (!draft) {
      await rollback();
      response.status(404).json({ success: false, message: 'Draft application not found or already submitted', errors: [] });
      return;
    }
    const initialOffering = await ProgramAdmissionSession.findByPk(draft.programAdmissionSessionId, { transaction });
    const admissionSession = initialOffering
      ? await AdmissionSession.findByPk(initialOffering.admissionSessionId, { transaction, lock: transaction.LOCK.UPDATE })
      : null;
    if (
      !admissionSession ||
      !initialOffering?.isAvailable ||
      !admissionSession.isActive ||
      admissionSession.status !== 'OPEN' ||
      admissionSession.applicationStartDate > today ||
      admissionSession.applicationEndDate < today
    ) {
      await rollback();
      response.status(409).json({ success: false, message: 'The selected admission session is not currently accepting submissions', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findOne({
      where: applicationWhere,
      include: [
        {
          model: ProgramAdmissionSession,
          as: 'programAdmissionSession',
          where: { isAvailable: true },
          include: [
            {
              model: AdmissionSession,
              as: 'admissionSession',
              where: {
                isActive: true,
                status: 'OPEN',
                applicationStartDate: { [Op.lte]: today },
                applicationEndDate: { [Op.gte]: today },
              },
            },
          ],
        },
      ],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await rollback();
      response
        .status(404)
        .json({
          success: false,
          message: 'Draft application not found or already submitted',
          errors: [],
        });
      return;
    }
    const offering = application.get('programAdmissionSession') as ProgramAdmissionSession;
    const studentId = request.admissionAccount?.userId;
    const [legacyProfile, legacyGuardian, academics, documents] = await Promise.all([
      StudentProfile.findOne({ where: { userId: studentId }, transaction }),
      StudentGuardian.findOne({ where: { studentUserId: studentId }, transaction }),
      AcademicRecord.findAll({ where: { applicationId: application.id }, transaction }),
      ApplicationDocument.findAll({ where: { applicationId: application.id }, transaction }),
    ]);
    const profile = (application.applicantProfile ?? legacyProfile?.toJSON() ?? {}) as Record<
      string,
      unknown
    >;
    const guardian = (application.applicantGuardian ?? legacyGuardian?.toJSON() ?? {}) as Record<
      string,
      unknown
    >;
    if (
      offering.paymentTiming === 'BEFORE_SUBMISSION' &&
      !['PAID', 'WAIVED'].includes(application.paymentStatus)
    ) {
      await rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'Pay the admission processing fee before submitting this application',
          errors: [],
        });
      return;
    }
    const requiredDocuments = offering.requiredDocuments ?? [];
    const requiredDocumentTypes = new Set([
      'PHOTOGRAPH',
      'SIGNATURE',
      ...requiredDocuments
        .filter((requirement) => requirement.required)
        .map((requirement) => requirement.documentType),
    ]);
    const missingDocuments = [...requiredDocumentTypes].filter(
      (documentType) =>
        !documents.some(
          (document) =>
            document.documentType === documentType &&
            document.verificationStatus !== 'REJECTED' &&
            document.verificationStatus !== 'CORRECTION_REQUIRED'
        )
    );
    const invalidMarks = academics.some(
      (record) => Number(record.get('obtainedMarks')) > Number(record.get('totalMarks'))
    );
    if (
      !profile.dateOfBirth ||
      !profile.cnic ||
      !profile.address ||
      !guardian.guardianName ||
      !guardian.phone ||
      missingDocuments.length > 0 ||
      invalidMarks
    ) {
      await rollback();
      response.status(400).json({
        success: false,
        message:
          'Complete the required personal, guardian, academic, and document information before submitting',
        errors: [
          ...(missingDocuments.length
            ? [
                {
                  path: ['documents'],
                  message: `Required documents missing: ${missingDocuments.join(', ')}`,
                },
              ]
            : []),
          ...(invalidMarks
            ? [{ path: ['academics'], message: 'Obtained marks cannot exceed total marks' }]
            : []),
        ],
      });
      return;
    }

    const isCorrectionSubmission = application.applicationStatus === 'NEEDS_CORRECTION';
    if (!isCorrectionSubmission) await assertReapplicationAllowed(application, transaction);
    const nextStatus = isCorrectionSubmission ? 'UNDER_REVIEW' : 'SUBMITTED';
    await application.update(
      {
        ...(isCorrectionSubmission
          ? {}
          : { applicationNumber: appNumber(), submittedAt: new Date() }),
        applicationStatus: nextStatus,
      },
      { transaction }
    );
    await AdmissionStatusHistory.create(
      {
        applicationId: application.id,
        previousStatus: isCorrectionSubmission ? 'NEEDS_CORRECTION' : 'DRAFT',
        newStatus: nextStatus,
        changedBy: studentId,
        remarks: isCorrectionSubmission
          ? 'Student resubmitted requested corrections'
          : 'Student submitted online application',
      },
      { transaction }
    );
    if (!isCorrectionSubmission) {
      const existingVoucher = await AdmissionFeeVoucher.findOne({
        where: { applicationId: application.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!existingVoucher) {
        const fee = Number(
          (application.get('programAdmissionSession') as ProgramAdmissionSession).applicationFee
        );
        await AdmissionFeeVoucher.create(
          {
            applicationId: application.id,
            voucherNumber: voucherNumber(),
            amount: fee,
            issueDate: new Date(),
            dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            status: 'UNPAID',
          },
          { transaction }
        );
      }
    }
    await transaction.commit();
    transactionOpen = false;
    const submitted = await AdmissionApplication.findByPk(application.id, {
      include: [
        ...applicationIncludes,
        { model: AcademicRecord, as: 'academicRecords' },
        { model: AdmissionStatusHistory, as: 'statusHistory' },
      ],
    });
    response.json({
      success: true,
      message: 'Application submitted successfully',
      data: submitted,
    });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function adminApplications(request: Request, response: Response): Promise<void> {
  const query = request.query;
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
  const page =
    typeof query.page === 'string' && /^\d+$/.test(query.page)
      ? Math.max(1, Number(query.page))
      : 1;
  const pageSize =
    typeof query.pageSize === 'string' && /^\d+$/.test(query.pageSize)
      ? Math.min(100, Math.max(1, Number(query.pageSize)))
      : 20;
  const where: Record<string | symbol, unknown> = {};
  const validStatuses = [
    'DRAFT',
    'SUBMITTED',
    'UNDER_REVIEW',
    'NEEDS_CORRECTION',
    'VERIFIED',
    'ELIGIBLE',
    'INELIGIBLE',
    'ACCEPTED',
    'REJECTED',
    'WAITLISTED',
    'WITHDRAWN',
    'ENROLLED',
  ];
  const validPayments = ['UNPAID', 'PENDING_VERIFICATION', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'];
  if (typeof query.applicationSource === 'string' && query.applicationSource !== '') {
    if (!['ONLINE', 'MANUAL'].includes(query.applicationSource)) {
      response
        .status(400)
        .json({ success: false, message: 'Invalid application source filter', errors: [] });
      return;
    }
    where.applicationSource = query.applicationSource;
  }
  if (typeof query.applicationStatus === 'string' && query.applicationStatus !== '') {
    if (!validStatuses.includes(query.applicationStatus)) {
      response
        .status(400)
        .json({ success: false, message: 'Invalid application status filter', errors: [] });
      return;
    }
    where.applicationStatus = query.applicationStatus;
  }
  if (typeof query.paymentStatus === 'string' && query.paymentStatus !== '') {
    if (!validPayments.includes(query.paymentStatus)) {
      response
        .status(400)
        .json({ success: false, message: 'Invalid payment status filter', errors: [] });
      return;
    }
    where.paymentStatus = query.paymentStatus;
  }
  const programId =
    typeof query.programId === 'string' && query.programId !== '' && /^\d+$/.test(query.programId)
      ? Number(query.programId)
      : undefined;
  const sessionId =
    typeof query.sessionId === 'string' && query.sessionId !== '' && /^\d+$/.test(query.sessionId)
      ? Number(query.sessionId)
      : undefined;
  if (
    (typeof query.programId === 'string' && query.programId !== '' && !programId) ||
    (typeof query.sessionId === 'string' && query.sessionId !== '' && !sessionId)
  ) {
    response
      .status(400)
      .json({ success: false, message: 'Invalid programme or session filter', errors: [] });
    return;
  }
  if (sessionId) where.admissionSessionId = sessionId;
  if (
    (typeof query.dateFrom === 'string' && query.dateFrom !== '') ||
    (typeof query.dateTo === 'string' && query.dateTo !== '')
  ) {
    const dateFrom =
      typeof query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom)
        ? new Date(`${query.dateFrom}T00:00:00.000Z`)
        : undefined;
    const dateTo =
      typeof query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo)
        ? new Date(`${query.dateTo}T23:59:59.999Z`)
        : undefined;
    if (
      (typeof query.dateFrom === 'string' && query.dateFrom !== '' && !dateFrom) ||
      (typeof query.dateTo === 'string' && query.dateTo !== '' && !dateTo) ||
      (dateFrom && dateTo && dateFrom > dateTo)
    ) {
      response
        .status(400)
        .json({ success: false, message: 'Invalid submission date range', errors: [] });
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
      { model: AdmissionFeeVoucher, as: 'voucher' },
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
    meta: { page, pageSize, total: result.count },
  });
}

export async function getAdminApplication(request: Request, response: Response): Promise<void> {
  const row = await AdmissionApplication.findByPk(pathParam(request, 'id'), {
    include: [
      ...applicationIncludes,
      { model: AcademicRecord, as: 'academicRecords' },
      { model: AdmissionStatusHistory, as: 'statusHistory' },
      {
        model: User,
        as: 'student',
        attributes: ['id', 'name', 'email', 'phone'],
        include: [
          { model: StudentProfile, as: 'studentProfile' },
          { model: StudentGuardian, as: 'guardians' },
        ],
      },
      { model: Payment, as: 'payments' },
    ],
  });
  if (!row) {
    response.status(404).json({ success: false, message: 'Application not found', errors: [] });
    return;
  }
  const offering = row.get('programAdmissionSession') as ProgramAdmissionSession;
  const documents = row.get('documents') as ApplicationDocument[];
  const eligibilityEvaluation = await latestApplicationEligibility(row.id);
  const evaluationResult = eligibilityEvaluation?.snapshot as { result?: { rules?: Array<{ passed: boolean; message: string }> } } | undefined;
  const readiness = evaluateDirectAdmissionReadiness({
    applicationStatus: row.applicationStatus,
    paymentStatus: row.paymentStatus,
    paymentTiming: offering.paymentTiming,
    offeringAvailable: offering.isAvailable,
    eligibilityPassed: eligibilityEvaluation?.outcome === 'PASS',
    eligibilityMessages: evaluationResult?.result?.rules?.filter((rule) => !rule.passed).map((rule) => rule.message) ?? [],
    requiredDocuments: (offering.requiredDocuments ?? []).map((requirement) => ({
      documentType: requirement.documentType,
      required: requirement.required,
      verificationStatus:
        documents.find((document) => document.documentType === requirement.documentType)
          ?.verificationStatus ?? 'MISSING',
    })),
  });
  const directAdmissionDecision = await DirectAdmissionDecision.findOne({
    where: { applicationId: row.id },
    attributes: ['decision', 'decidedAt'],
    order: [['decidedAt', 'DESC']],
  });
  response.json({
    success: true,
    message: 'Application retrieved',
    data: { ...row.toJSON(), readiness, eligibilityEvaluation, directAdmissionDecision: directAdmissionDecision?.toJSON() ?? null },
  });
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
      const statusCode =
        'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
      response
        .status(statusCode)
        .json({
          success: false,
          message:
            statusCode === 404 ? 'Document file not found' : 'Document could not be retrieved',
          errors: [],
        });
    }
  });
}

export async function adminApplicationAction(request: Request, response: Response): Promise<void> {
  const transitions: Record<string, string[]> = {
    SUBMITTED: ['UNDER_REVIEW', 'NEEDS_CORRECTION'],
    UNDER_REVIEW: ['NEEDS_CORRECTION', 'VERIFIED'],
    NEEDS_CORRECTION: ['UNDER_REVIEW'],
    VERIFIED: ['ELIGIBLE', 'INELIGIBLE'],
  };
  const action = pathParam(request, 'action').toUpperCase();
  const reason = z.string().trim().max(2000).optional().safeParse(request.body?.reason);
  const reasonRequired = ['NEEDS_CORRECTION', 'INELIGIBLE'].includes(action);
  if (!reason.success || (reasonRequired && !reason.data)) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Invalid action reason',
        errors: reason.success ? [] : reason.error.issues,
      });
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
    const application = await AdmissionApplication.findByPk(pathParam(request, 'id'), {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await rollback();
      response.status(404).json({ success: false, message: 'Application not found', errors: [] });
      return;
    }
    if (!transitions[application.applicationStatus]?.includes(action)) {
      await rollback();
      response
        .status(400)
        .json({ success: false, message: 'Invalid application status transition', errors: [] });
      return;
    }
    if (action === 'ELIGIBLE') {
      try {
        await assertApplicationEligibleForCurrentRules(application.id, transaction);
      } catch (error) {
        await rollback();
        if (error instanceof AdmissionEligibilityError) {
          response.status(error.status).json({ success: false, message: error.message, errors: error.errors });
          return;
        }
        throw error;
      }
    }
    if (['UNDER_REVIEW', 'VERIFIED', 'ELIGIBLE'].includes(action)) {
      const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, {
        transaction,
      });
      if (
        offering &&
        isApplicationActionBlockedByFee(action, offering.applicationFee, application.paymentStatus)
      ) {
        await rollback();
        response.status(409).json({
          success: false,
          message: 'Verify the application fee payment before progressing admission review',
          errors: [],
        });
        return;
      }
    }
    const previousStatus = application.applicationStatus;
    await application.update({ applicationStatus: action }, { transaction });
    await AdmissionStatusHistory.create(
      {
        applicationId: application.id,
        previousStatus,
        newStatus: action,
        changedBy: owned(request),
        remarks: reason.data,
      },
      { transaction }
    );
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
  const parsed = z
    .object({ reason: z.string().trim().max(2000).optional() })
    .safeParse(request.body);
  if (!parsed.success) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Invalid document review action',
        errors: parsed.error.issues,
      });
    return;
  }
  if (action !== 'verify') {
    response
      .status(400)
      .json({ success: false, message: 'Invalid document review action', errors: [] });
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
      response
        .status(409)
        .json({ success: false, message: 'Only pending documents can be reviewed', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findByPk(document.applicationId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await rollback();
      response
        .status(404)
        .json({ success: false, message: 'Application not found for this document', errors: [] });
      return;
    }
    const documentStatus = 'VERIFIED';
    await document.update(
      {
        verificationStatus: documentStatus,
        verificationRemarks: parsed.data.reason ?? null,
        verifiedBy: owned(request),
        verifiedAt: new Date(),
      },
      { transaction }
    );
    await AdmissionDocumentReviewHistory.create(
      {
        documentId: document.id,
        previousStatus: 'PENDING',
        newStatus: documentStatus,
        remarks: parsed.data.reason ?? null,
        changedBy: owned(request),
        changedAt: new Date(),
      },
      { transaction }
    );
    const advancedToReview = await advanceApplicationToReviewIfReady(
      application,
      owned(request),
      transaction,
    );
    await transaction.commit();
    transactionOpen = false;
    response.json({
      success: true,
      message: advancedToReview
        ? 'Document review saved; payment and required documents are complete, so the application moved to review'
        : 'Document review saved',
      data: document,
    });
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
    const payment = await Payment.findByPk(pathParam(request, 'paymentId'), {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!payment) {
      await rollback();
      response.status(404).json({ success: false, message: 'Payment not found', errors: [] });
      return;
    }
    if (payment.paymentStatus !== 'PENDING_VERIFICATION') {
      await rollback();
      response
        .status(409)
        .json({ success: false, message: 'Only pending payments can be verified', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findByPk(payment.applicationId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const voucher = await AdmissionFeeVoucher.findByPk(payment.voucherId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application || !voucher || Number(payment.amount) !== Number(voucher.amount)) {
      await rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'Payment does not match an available application voucher',
          errors: [],
        });
      return;
    }
    if (payment.paymentMethod === 'BANK_TRANSFER') {
      const evidence = await ApplicationDocument.findOne({
        where: {
          applicationId: application.id,
          documentType: 'BANK_PAYMENT_PROOF',
          verificationStatus: 'PENDING',
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!evidence) {
        await rollback();
        response
          .status(409)
          .json({
            success: false,
            message: 'Pending bank payment evidence is required before verification',
            errors: [],
          });
        return;
      }
      await evidence.update(
        { verificationStatus: 'VERIFIED', verifiedBy: owned(request), verifiedAt: new Date() },
        { transaction }
      );
      await AdmissionDocumentReviewHistory.create(
        {
          documentId: evidence.id,
          previousStatus: 'PENDING',
          newStatus: 'VERIFIED',
          remarks: 'Bank payment verified',
          changedBy: owned(request),
          changedAt: new Date(),
        },
        { transaction }
      );
    }
    await payment.update(
      {
        paymentStatus: 'PAID',
        paymentDate: new Date(),
        verifiedBy: owned(request),
        verifiedAt: new Date(),
      },
      { transaction }
    );
    await AdmissionPaymentVerificationHistory.create(
      {
        paymentId: payment.id,
        previousStatus: 'PENDING_VERIFICATION',
        newStatus: 'PAID',
        changedBy: owned(request),
        changedAt: new Date(),
        remarks: null,
      },
      { transaction }
    );
    await voucher.update({ status: 'PAID' }, { transaction });
    await application.update({ paymentStatus: 'PAID' }, { transaction });
    const advancedToReview = await advanceApplicationToReviewIfReady(
      application,
      owned(request),
      transaction,
    );
    await transaction.commit();
    transactionOpen = false;
    response.json({
      success: true,
      message: advancedToReview
        ? 'Payment verified; required documents are complete, so the application moved to review'
        : 'Payment verified',
      data: payment,
    });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function rejectPayment(request: Request, response: Response): Promise<void> {
  const parsed = z.object({ reason: z.string().trim().min(1).max(2000) }).safeParse(request.body);
  if (!parsed.success) {
    response
      .status(400)
      .json({
        success: false,
        message: 'A payment rejection reason is required',
        errors: parsed.error.issues,
      });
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
    const payment = await Payment.findByPk(pathParam(request, 'paymentId'), {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!payment) {
      await rollback();
      response.status(404).json({ success: false, message: 'Payment not found', errors: [] });
      return;
    }
    if (payment.paymentStatus !== 'PENDING_VERIFICATION') {
      await rollback();
      response
        .status(409)
        .json({ success: false, message: 'Only pending payments can be rejected', errors: [] });
      return;
    }
    const application = await AdmissionApplication.findByPk(payment.applicationId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const voucher = await AdmissionFeeVoucher.findByPk(payment.voucherId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application || !voucher || Number(payment.amount) !== Number(voucher.amount)) {
      await rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'Payment does not match an available application voucher',
          errors: [],
        });
      return;
    }
    await payment.update(
      {
        paymentStatus: 'FAILED',
        verificationRemarks: parsed.data.reason,
        verifiedBy: owned(request),
        verifiedAt: new Date(),
      },
      { transaction }
    );
    await AdmissionPaymentVerificationHistory.create(
      {
        paymentId: payment.id,
        previousStatus: 'PENDING_VERIFICATION',
        newStatus: 'FAILED',
        changedBy: owned(request),
        changedAt: new Date(),
        remarks: parsed.data.reason,
      },
      { transaction }
    );
    if (payment.paymentMethod === 'BANK_TRANSFER') {
      const evidence = await ApplicationDocument.findAll({
        where: {
          applicationId: application.id,
          documentType: 'BANK_PAYMENT_PROOF',
          verificationStatus: 'PENDING',
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      for (const document of evidence) {
        await document.update(
          {
            verificationStatus: 'REJECTED',
            verificationRemarks: parsed.data.reason,
            verifiedBy: owned(request),
            verifiedAt: new Date(),
          },
          { transaction }
        );
        await AdmissionDocumentReviewHistory.create(
          {
            documentId: document.id,
            previousStatus: 'PENDING',
            newStatus: 'REJECTED',
            remarks: parsed.data.reason,
            changedBy: owned(request),
            changedAt: new Date(),
          },
          { transaction }
        );
      }
    }
    await voucher.update({ status: 'UNPAID' }, { transaction });
    await application.update({ paymentStatus: 'UNPAID' }, { transaction });
    await transaction.commit();
    transactionOpen = false;
    response.json({
      success: true,
      message: 'Payment rejected; the voucher is now unpaid',
      data: payment,
    });
  } catch (error) {
    await rollback();
    throw error;
  }
}

export async function simulateCardPayment(request: Request, response: Response): Promise<void> {
  if (!['development', 'test'].includes(config.nodeEnv) || config.payment.provider !== 'none') {
    response
      .status(403)
      .json({
        success: false,
        message: 'Simulated card payments are unavailable in this environment',
        errors: [],
      });
    return;
  }

  const admissionAccountId = ownedAdmissionAccount(request);
  if (!admissionAccountId) {
    response
      .status(401)
      .json({ success: false, message: 'Admission account authentication required', errors: [] });
    return;
  }

  const cardInput = z
    .object({
      option: z.enum(['DEMO_CARD_SUCCESS', 'DEMO_CARD_FAILURE', 'DEMO_CARD_ERROR', 'DEMO_CARD_PENDING_REVIEW']),
    })
    .strict()
    .safeParse(request.body);
  if (!cardInput.success) {
    response
      .status(400)
      .json({
        success: false,
        message: 'Select one of the configured demo payment options',
        errors: cardInput.error.issues,
      });
    return;
  }
  const simulationOutcome = cardInput.data.option === 'DEMO_CARD_SUCCESS'
    ? 'PAID'
    : cardInput.data.option === 'DEMO_CARD_PENDING_REVIEW'
      ? 'PENDING_VERIFICATION'
      : 'FAILED';

  const transaction = await sequelize.transaction();
  let transactionOpen = true;
  const rollback = async () => {
    if (!transactionOpen) return;
    transactionOpen = false;
    await transaction.rollback();
  };
  try {
    const application = await AdmissionApplication.findOne({
      where: {
        id: pathParam(request, 'id'),
        admissionAccountId,
        applicationSource: 'ONLINE',
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!application) {
      await rollback();
      response
        .status(404)
        .json({ success: false, message: 'Application payment is unavailable', errors: [] });
      return;
    }

    const voucher = await AdmissionFeeVoucher.findOne({
      where: { applicationId: application.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (application.paymentStatus === 'PAID' && voucher?.status === 'PAID') {
      const existingPayment = await Payment.findOne({
        where: { applicationId: application.id, paymentStatus: 'PAID' },
        transaction,
      });
      if (existingPayment) {
        await advanceApplicationToReviewIfReady(application, undefined, transaction);
        await transaction.commit();
        transactionOpen = false;
        response.json({
          success: true,
          message: 'Simulated payment was already recorded',
          data: existingPayment,
        });
        return;
      }
    }
    if (application.paymentStatus === 'PENDING_VERIFICATION' && voucher?.status === 'PENDING_VERIFICATION') {
      const existingPayment = await Payment.findOne({
        where: { applicationId: application.id, paymentStatus: 'PENDING_VERIFICATION' },
        transaction,
      });
      if (existingPayment) {
        await transaction.commit();
        transactionOpen = false;
        response.json({
          success: true,
          message: 'Demo payment is already awaiting administrator verification',
          data: existingPayment,
        });
        return;
      }
    }
    if (!['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION'].includes(application.applicationStatus)) {
      await rollback();
      response.status(409).json({ success: false, message: 'This application is not in a payable state', errors: [] });
      return;
    }
    if (application.paymentStatus !== 'UNPAID' || (voucher && voucher.status !== 'UNPAID')) {
      await rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'This application payment is not available for simulation',
          errors: [],
        });
      return;
    }

    const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, {
      transaction,
    });
    if (
      offering?.paymentTiming === 'AFTER_SUBMISSION' &&
      application.applicationStatus === 'DRAFT'
    ) {
      await rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'This programme requires payment after application submission',
          errors: [],
        });
      return;
    }

    if (!offering) {
      await rollback();
      response
        .status(409)
        .json({
          success: false,
          message: 'The application programme is no longer available',
          errors: [],
        });
      return;
    }

    const now = new Date();
    const paidVoucher =
      voucher ??
      (await AdmissionFeeVoucher.create(
        {
          applicationId: application.id,
          voucherNumber: voucherNumber(),
          amount: offering.applicationFee,
          issueDate: now,
          dueDate: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000),
          status: 'UNPAID',
        },
        { transaction }
      ));
    const payment = await Payment.create(
      {
        applicationId: application.id,
        voucherId: paidVoucher.id,
        amount: paidVoucher.amount,
        paymentMethod: 'CARD_SIMULATION',
        transactionReference: `SIM-${randomBytes(12).toString('hex').toUpperCase()}`,
        paymentStatus: simulationOutcome,
        paymentDate: simulationOutcome === 'PAID' ? now : null,
        verificationRemarks: `DEMO/SIMULATED transaction. Backend-defined outcome: ${simulationOutcome}; no funds were transferred.${simulationOutcome === 'PENDING_VERIFICATION' ? ' Awaiting administrator approval.' : ''}`,
      },
      { transaction }
    );
    if (simulationOutcome === 'PAID') {
      await paidVoucher.update({ status: 'PAID' }, { transaction });
      await application.update({ paymentStatus: 'PAID' }, { transaction });
      await advanceApplicationToReviewIfReady(application, undefined, transaction);
    } else if (simulationOutcome === 'PENDING_VERIFICATION') {
      await paidVoucher.update({ status: 'PENDING_VERIFICATION' }, { transaction });
      await application.update({ paymentStatus: 'PENDING_VERIFICATION' }, { transaction });
    }

    await transaction.commit();
    transactionOpen = false;
    response.status(simulationOutcome === 'PENDING_VERIFICATION' ? 202 : simulationOutcome === 'PAID' ? 201 : 402).json({
      success: simulationOutcome !== 'FAILED',
      message: simulationOutcome === 'PAID'
        ? 'Demo payment recorded as paid; no funds were transferred'
        : simulationOutcome === 'PENDING_VERIFICATION'
          ? 'Demo card payment submitted for administrator verification; no funds were transferred'
          : 'Demo payment recorded as failed; no enrollment or receipt was created',
      data: payment,
    });
  } catch (error) {
    await rollback();
    throw error;
  }
}
