import type { Request, Response } from 'express';
import { Op, QueryTypes } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import {
  AdmissionApplication,
  AdmissionSession,
  ApplicationDocument,
  Department,
  Payment,
  Program,
  ProgramAdmissionSession,
  User,
} from '../../../../models/index.js';

export async function dashboard(_request: Request, response: Response): Promise<void> {
  const [
    total,
    online,
    physical,
    paid,
    pending,
    underReview,
    pendingOnlineApplications,
    eligible,
    selected,
    rejected,
    enrolled,
    recent,
    byProgram,
    bySession,
    pendingDocuments,
    pendingPaymentVerifications,
  ] = await Promise.all([
    AdmissionApplication.count(),
    AdmissionApplication.count({ where: { applicationSource: 'ONLINE' } }),
    AdmissionApplication.count({ where: { applicationSource: { [Op.ne]: 'ONLINE' } } }),
    AdmissionApplication.count({ where: { paymentStatus: ['PAID', 'WAIVED'] } }),
    AdmissionApplication.count({ where: { paymentStatus: ['UNPAID', 'PENDING_VERIFICATION'] } }),
    AdmissionApplication.count({ where: { applicationStatus: ['SUBMITTED', 'UNDER_REVIEW'] } }),
    AdmissionApplication.count({ where: { applicationSource: 'ONLINE', applicationStatus: 'SUBMITTED' } }),
    AdmissionApplication.count({ where: { applicationStatus: 'ELIGIBLE' } }),
    AdmissionApplication.count({ where: { applicationStatus: ['ACCEPTED', 'WAITLISTED'] } }),
    AdmissionApplication.count({ where: { applicationStatus: 'REJECTED' } }),
    AdmissionApplication.count({ where: { applicationStatus: 'ENROLLED' } }),
    AdmissionApplication.findAll({
      limit: 8,
      order: [['createdAt', 'DESC']],
      include: [
        { model: User, as: 'student' },
        { model: ProgramAdmissionSession, as: 'programAdmissionSession', include: [{ model: Program, as: 'program' }] },
        { model: AdmissionSession, as: 'admissionSession' },
      ],
    }),
    sequelize.query<{ name: string; count: number }>(
      `SELECT p.name AS name, COUNT(a.id) AS count
       FROM admission_applications a
       INNER JOIN program_admission_sessions pas ON pas.id = a.program_admission_session_id
       INNER JOIN programs p ON p.id = pas.program_id
       GROUP BY p.id, p.name
       ORDER BY count DESC
       LIMIT 10`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<{ name: string; count: number }>(
      `SELECT s.name AS name, COUNT(a.id) AS count
       FROM admission_applications a
       INNER JOIN admission_sessions s ON s.id = a.admission_session_id
       GROUP BY s.id, s.name
       ORDER BY count DESC
       LIMIT 10`,
      { type: QueryTypes.SELECT },
    ),
    ApplicationDocument.count({ where: { verificationStatus: 'PENDING' } }),
    Payment.count({ where: { paymentStatus: 'PENDING_VERIFICATION' } }),
  ]);

  response.json({
    success: true,
    message: 'Dashboard retrieved',
    data: {
      metrics: {
        totalApplications: total,
        onlineApplications: online,
        physicalApplications: physical,
        paidApplications: paid,
        pendingPayments: pending,
        underReview,
        pendingOnlineApplications,
        eligibleApplicants: eligible,
        selectedApplicants: selected,
        rejectedApplicants: rejected,
        enrolledStudents: enrolled,
      },
      recentApplications: recent,
      pendingTasks: { documents: pendingDocuments, payments: pendingPaymentVerifications },
      trends: [],
      byProgram: byProgram.map((row) => ({ ...row, count: Number(row.count) })),
      bySession: bySession.map((row) => ({ ...row, count: Number(row.count) })),
      bySource: [],
    },
  });
}

const listQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  applicationSource: z.enum(['ONLINE', 'MANUAL']).optional(),
  applicationStatus: z.enum(['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'VERIFIED', 'ELIGIBLE', 'INELIGIBLE', 'ACCEPTED', 'REJECTED', 'WAITLISTED', 'WITHDRAWN', 'ENROLLED']).optional(),
  paymentStatus: z.enum(['UNPAID', 'PENDING_VERIFICATION', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED']).optional(),
  programId: z.coerce.number().int().positive().optional(),
  sessionId: z.coerce.number().int().positive().optional(),
  dateFrom: z.string().date().optional(),
  dateTo: z.string().date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function adminApplications(request: Request, response: Response): Promise<void> {
  const parsed = listQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid application filters', errors: parsed.error.issues });
    return;
  }

  const { search, applicationSource, applicationStatus, paymentStatus, programId, sessionId, dateFrom, dateTo, page, pageSize } = parsed.data;
  const where: Record<string | symbol, unknown> = {};
  if (applicationSource) where.applicationSource = applicationSource;
  if (applicationStatus) where.applicationStatus = applicationStatus;
  if (paymentStatus) where.paymentStatus = paymentStatus;
  if (sessionId) where.admissionSessionId = sessionId;
  if (dateFrom || dateTo) {
    where.submittedAt = {
      ...(dateFrom ? { [Op.gte]: new Date(`${dateFrom}T00:00:00.000Z`) } : {}),
      ...(dateTo ? { [Op.lte]: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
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

export async function adminMasterSummary(_request: Request, response: Response): Promise<void> {
  response.json({
    success: true,
    message: 'Master data summary retrieved',
    data: {
      departments: await Department.count(),
      programs: await Program.count(),
      admissionSessions: await AdmissionSession.count(),
      payments: await Payment.count(),
    },
  });
}
