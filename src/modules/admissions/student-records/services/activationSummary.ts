import type { Transaction } from 'sequelize';
import { AdmissionEmailOutbox } from '../../applications/models/admissionWorkflow.js';
import { StudentActivationToken } from '../../../../models/studentSIS.js';

export type ActivationEmailStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'NOT_CONFIGURED';

export interface StudentActivationSummary {
  tokenIssued: boolean;
  tokenExpiresAt: Date | null;
  emailStatus: ActivationEmailStatus;
  activatedAt: Date | null;
}

export async function getStudentActivationSummary(
  studentUserId: number,
  enrollmentId: number | null,
  transaction?: Transaction,
): Promise<StudentActivationSummary> {
  const [token, email] = await Promise.all([
    StudentActivationToken.findOne({
      where: { studentUserId },
      order: [['createdAt', 'DESC']],
      transaction,
    }),
    enrollmentId
      ? AdmissionEmailOutbox.findOne({
          where: { eventKey: `student-credentials:${enrollmentId}` },
          transaction,
        })
      : Promise.resolve(null),
  ]);

  const emailStatus: ActivationEmailStatus = email?.status === 'PENDING'
    ? 'QUEUED'
    : email?.status === 'SENT' || email?.status === 'FAILED'
      ? email.status
      : 'NOT_CONFIGURED';

  return {
    tokenIssued: Boolean(token),
    tokenExpiresAt: token?.expiresAt ?? null,
    emailStatus,
    activatedAt: token?.usedAt ?? null,
  };
}
