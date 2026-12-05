import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export interface AdmissionDashboard {
  cycle: Record<string, unknown> | null;
  kpis: Record<string, number>;
  funnel: Record<string, unknown>[];
  dailyTrend: Record<string, unknown>[];
  applicationsVsSeats: Record<string, unknown>[];
  quotaUtilization: Record<string, unknown>[];
  testScoreDistribution: Record<string, unknown>[];
  actionQueue: Record<string, number>;
  alerts: Record<string, unknown>[];
  recentActivity: Record<string, unknown>[];
}

export async function getAdmissionDashboard(cycleId?: number): Promise<AdmissionDashboard> {
  const cycleRows = cycleId
    ? await sequelize.query<Record<string, unknown>>(
        'SELECT id,name,status,application_open_at AS applicationOpenAt,application_close_at AS applicationCloseAt FROM admission_sessions WHERE id=:cycleId',
        { replacements: { cycleId }, type: QueryTypes.SELECT },
      )
    : await sequelize.query<Record<string, unknown>>(
        `SELECT id,name,status,application_open_at AS applicationOpenAt,application_close_at AS applicationCloseAt
           FROM admission_sessions
          WHERE status IN ('ACTIVE','OPEN','PUBLISHED')
          ORDER BY application_close_at DESC,id DESC LIMIT 1`,
        { type: QueryTypes.SELECT },
      );
  const cycle = cycleRows[0] ?? null;
  const resolvedCycleId = cycle ? Number(cycle.id) : null;
  const replacements = { cycleId: resolvedCycleId };

  const [
    kpiRows,
    funnelRows,
    trendRows,
    programRows,
    quotaRows,
    scoreRows,
    scrutinyRows,
    correctionRows,
    marksRows,
    expiringRows,
    reconcileRows,
    grievanceRows,
    alertProgramRows,
    alertOfferRows,
    alertPaymentRows,
    recentRows,
  ] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS applications,
         SUM(submitted_at IS NOT NULL) AS submitted,
         SUM(application_status IN ('VERIFIED','ELIGIBLE','ACCEPTED','ENROLLED')) AS verified,
         SUM(offer_stage IS NOT NULL AND offer_stage<> 'NOT_OFFERED') AS offersIssued,
         SUM(offer_stage IN ('CONFIRMED','ACCEPTED','ENROLLED')) AS accepted,
         SUM(application_status='ENROLLED') AS enrolled
       FROM admission_applications WHERE (:cycleId IS NULL OR admission_session_id=:cycleId)`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT application_status AS stage,COUNT(*) AS count
         FROM admission_applications
        WHERE (:cycleId IS NULL OR admission_session_id=:cycleId)
        GROUP BY application_status ORDER BY count DESC`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT DATE(created_at) AS date,COUNT(*) AS applications
         FROM admission_applications
        WHERE (:cycleId IS NULL OR admission_session_id=:cycleId)
        GROUP BY DATE(created_at) ORDER BY date DESC LIMIT 60`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT p.id AS programId,p.name AS programName,
              offering.available_seats AS seats,
              COUNT(application.id) AS applications
         FROM program_admission_sessions offering
         JOIN programs p ON p.id=offering.program_id
         LEFT JOIN admission_applications application ON application.program_admission_session_id=offering.id
        WHERE (:cycleId IS NULL OR offering.admission_session_id=:cycleId)
        GROUP BY p.id,p.name,offering.id,offering.available_seats
        ORDER BY p.name LIMIT 500`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT offering.id AS offeringId,quota.quota_code AS quotaCode,quota.seats AS reserved,
              COALESCE(SUM(CASE WHEN event.seat_delta>0 THEN event.quantity ELSE 0 END),0) AS used
         FROM program_seat_quotas quota
         JOIN program_admission_sessions offering ON offering.id=quota.program_admission_session_id
         LEFT JOIN admission_seat_events event ON event.program_admission_session_id=offering.id AND event.quota_code=quota.quota_code
        WHERE (:cycleId IS NULL OR offering.admission_session_id=:cycleId)
        GROUP BY offering.id,quota.quota_code,quota.seats
        ORDER BY offering.id,quota.quota_code LIMIT 500`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT FLOOR(marks_obtained/10)*10 AS scoreBand,COUNT(*) AS candidates
         FROM admission_test_marks
        WHERE marks_obtained IS NOT NULL
          AND (:cycleId IS NULL OR session_id IN (
            SELECT session.id FROM admission_test_sessions session
            JOIN admission_entry_tests test ON test.id=session.test_id
            WHERE test.cycle_id=:cycleId
          ))
        GROUP BY FLOOR(marks_obtained/10)*10
        ORDER BY scoreBand LIMIT 500`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM application_documents WHERE verification_status='PENDING'
       AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM admission_applications WHERE application_status='NEEDS_CORRECTION'
       AND (:cycleId IS NULL OR admission_session_id=:cycleId)`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM admission_test_sessions WHERE marks_status IN ('ENTRY1','ENTRY2','MISMATCH')
       AND (:cycleId IS NULL OR test_id IN (SELECT id FROM admission_entry_tests WHERE cycle_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM admission_offers WHERE status IN ('ISSUED','ACCEPTED_PENDING_FEE')
       AND valid_until BETWEEN NOW() AND DATE_ADD(NOW(),INTERVAL 48 HOUR)
       AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM fee_payments WHERE status='PENDING_VERIFICATION'
       AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM admission_grievances WHERE status IN ('OPEN','UNDER_REVIEW','ESCALATED')
       AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT p.id AS programId,p.name AS programName,offering.available_seats AS seats,
              COUNT(application.id) AS applications
         FROM program_admission_sessions offering
         JOIN programs p ON p.id=offering.program_id
         JOIN admission_sessions cycle ON cycle.id=offering.admission_session_id
         LEFT JOIN admission_applications application ON application.program_admission_session_id=offering.id
        WHERE (:cycleId IS NULL OR offering.admission_session_id=:cycleId)
          AND cycle.application_close_at BETWEEN NOW() AND DATE_ADD(NOW(),INTERVAL 14 DAY)
        GROUP BY p.id,p.name,offering.available_seats
        HAVING applications=0 LIMIT 100`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM admission_offers WHERE status='EXPIRED'
       AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count FROM fee_payments
       WHERE status='PENDING_VERIFICATION' AND created_at<DATE_SUB(NOW(),INTERVAL 3 DAY)
       AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<Record<string, unknown>>(
      `SELECT id,actor_user_id AS actorId,action,entity_type AS entityType,entity_id AS entityId,metadata,created_at AS createdAt
         FROM audit_logs
        WHERE action LIKE 'ADMISSION_%' OR action LIKE 'SCHOLARSHIP_%'
        ORDER BY created_at DESC,id DESC LIMIT 20`,
      { type: QueryTypes.SELECT },
    ),
  ]);

  const kpisRow = kpiRows[0] ?? {};
  const number = (value: unknown): number => Number(value ?? 0);
  let seats = 0;
  let occupied = 0;
  for (const row of quotaRows) {
    seats += number(row.reserved);
    occupied += number(row.used);
  }
  let feesCollected = 0;
  const feeRows = await sequelize.query<{ amount: number }>(
    `SELECT COALESCE(SUM(payment.amount),0) AS amount
       FROM fee_payments payment
       LEFT JOIN admission_applications application ON application.id=payment.application_id
      WHERE payment.status='VERIFIED'
        AND (:cycleId IS NULL OR application.admission_session_id=:cycleId)`,
    { replacements, type: QueryTypes.SELECT },
  );
  feesCollected = number(feeRows[0]?.amount);

  const alerts: Record<string, unknown>[] = [
    ...alertProgramRows.map((row) => ({ type: 'NO_APPLICATIONS_NEAR_DEADLINE', programId: row.programId, programName: row.programName })),
  ];
  if (number(alertOfferRows[0]?.count) > 0) alerts.push({ type: 'EXPIRED_OFFERS', count: number(alertOfferRows[0]?.count) });
  if (number(alertPaymentRows[0]?.count) > 0) alerts.push({ type: 'UNRECONCILED_PAYMENTS', count: number(alertPaymentRows[0]?.count) });

  const now = new Date();
  const openAt = cycle?.applicationOpenAt ? new Date(String(cycle.applicationOpenAt)) : null;
  const closeAt = cycle?.applicationCloseAt ? new Date(String(cycle.applicationCloseAt)) : null;
  const cycleBanner = cycle ? {
    name: cycle.name,
    status: cycle.status,
    daysToDeadline: closeAt ? Math.ceil((closeAt.getTime() - now.getTime()) / 86_400_000) : null,
    progressPercent: openAt && closeAt && closeAt > openAt
      ? Math.max(0, Math.min(100, Math.round(((now.getTime() - openAt.getTime()) / (closeAt.getTime() - openAt.getTime())) * 100)))
      : null,
  } : null;

  return {
    cycle: cycleBanner,
    kpis: {
      applications: number(kpisRow.applications),
      submitted: number(kpisRow.submitted),
      verified: number(kpisRow.verified),
      offersIssued: number(kpisRow.offersIssued),
      accepted: number(kpisRow.accepted),
      enrolled: number(kpisRow.enrolled),
      seatFillPercent: seats === 0 ? 0 : Math.round((occupied / seats) * 10000) / 100,
      feesCollected,
    },
    funnel: funnelRows,
    dailyTrend: trendRows,
    applicationsVsSeats: programRows,
    quotaUtilization: quotaRows,
    testScoreDistribution: scoreRows,
    actionQueue: {
      scrutinyPending: number(scrutinyRows[0]?.count),
      correctionsWaiting: number(correctionRows[0]?.count),
      marksToVerify: number(marksRows[0]?.count),
      offersExpiring48Hours: number(expiringRows[0]?.count),
      paymentsToReconcile: number(reconcileRows[0]?.count),
      grievancesOpen: number(grievanceRows[0]?.count),
    },
    alerts,
    recentActivity: recentRows,
  };
}
