import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';

export type AdmissionReportName =
  | 'applications-by-program'
  | 'applications-by-status'
  | 'applications-by-source'
  | 'applications-by-quota'
  | 'funnel'
  | 'test-attendance-scores'
  | 'merit-cutoffs'
  | 'seat-utilization'
  | 'fee-collection'
  | 'refunds'
  | 'lead-pipeline'
  | 'reviewer-workload'
  | 'geography';

export interface AdmissionReportFilters {
  cycleId?: number;
  programId?: number;
  from?: string;
  to?: string;
  quotaCode?: string;
  source?: string;
  limit?: number;
}

export interface AdmissionReportResult {
  rows: Record<string, unknown>[];
  totals: Record<string, number>;
  filters: AdmissionReportFilters;
  rowLimit: number;
  truncated: boolean;
}

function n(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function reportFilters(filters: AdmissionReportFilters): AdmissionReportFilters {
  return {
    ...(filters.cycleId ? { cycleId: filters.cycleId } : {}),
    ...(filters.programId ? { programId: filters.programId } : {}),
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...(filters.quotaCode ? { quotaCode: filters.quotaCode } : {}),
    ...(filters.source ? { source: filters.source } : {}),
  };
}

function safeWhere(filters: AdmissionReportFilters, alias = 'application'): { sql: string; replacements: Record<string, unknown> } {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = {};
  if (filters.cycleId) { conditions.push(`${alias}.admission_session_id = :cycleId`); replacements.cycleId = filters.cycleId; }
  if (filters.programId) { conditions.push(`${alias}.program_admission_session_id IN (SELECT id FROM program_admission_sessions WHERE program_id = :programId)`); replacements.programId = filters.programId; }
  if (filters.quotaCode) { conditions.push(`${alias}.admission_category = :quotaCode`); replacements.quotaCode = filters.quotaCode; }
  if (filters.source) { conditions.push(`${alias}.application_source = :source`); replacements.source = filters.source; }
  if (filters.from) { conditions.push(`${alias}.created_at >= :fromDate`); replacements.fromDate = filters.from; }
  if (filters.to) { conditions.push(`${alias}.created_at < DATE_ADD(:toDate, INTERVAL 1 DAY)`); replacements.toDate = filters.to; }
  return { sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', replacements };
}

export async function runAdmissionReport(name: AdmissionReportName, filters: AdmissionReportFilters): Promise<AdmissionReportResult> {
  const rowLimit = Math.min(5000, Math.max(1, Number(filters.limit ?? 1000)));
  const filtersApplied = reportFilters(filters);
  let rows: Record<string, unknown>[] = [];
  let totals: Record<string, number> = {};

  if (name === 'applications-by-program') {
    const { sql, replacements } = safeWhere(filters, 'application');
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT p.id AS programId,p.code AS programCode,p.name AS programName,COUNT(application.id) AS applications
         FROM admission_applications application
         JOIN program_admission_sessions pas ON pas.id=application.program_admission_session_id
         JOIN programs p ON p.id=pas.program_id
         ${sql} GROUP BY p.id,p.code,p.name ORDER BY applications DESC,p.name LIMIT :rowLimit`,
      { replacements: { ...replacements, rowLimit }, type: QueryTypes.SELECT },
    );
    totals = { applications: rows.reduce((sum, row) => sum + n(row.applications), 0) };
  } else if (name === 'applications-by-status') {
    const { sql, replacements } = safeWhere(filters);
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT application_status AS status,COUNT(*) AS applications FROM admission_applications application ${sql} GROUP BY application_status ORDER BY applications DESC`,
      { replacements: { ...replacements, rowLimit }, type: QueryTypes.SELECT },
    );
    totals = { applications: rows.reduce((sum, row) => sum + n(row.applications), 0) };
  } else if (name === 'applications-by-source') {
    const { sql, replacements } = safeWhere(filters);
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT application_source AS source,COUNT(*) AS applications FROM admission_applications application ${sql} GROUP BY application_source ORDER BY applications DESC`,
      { replacements, type: QueryTypes.SELECT },
    );
    totals = { applications: rows.reduce((sum, row) => sum + n(row.applications), 0) };
  } else if (name === 'applications-by-quota') {
    const { sql, replacements } = safeWhere(filters);
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT admission_category AS quotaCode,COUNT(*) AS applications FROM admission_applications application ${sql} GROUP BY admission_category ORDER BY applications DESC`,
      { replacements, type: QueryTypes.SELECT },
    );
    totals = { applications: rows.reduce((sum, row) => sum + n(row.applications), 0) };
  } else if (name === 'funnel') {
    const { sql, replacements } = safeWhere(filters);
    const [counts] = await sequelize.query<Record<string, unknown>>(
      `SELECT
         COUNT(*) AS registered,
         SUM(application_status<> 'DRAFT' OR submitted_at IS NOT NULL) AS started,
         SUM(submitted_at IS NOT NULL) AS submitted,
         SUM(application_status IN ('VERIFIED','ELIGIBLE','ACCEPTED','ENROLLED')) AS verified,
         SUM(offer_stage IS NOT NULL AND offer_stage<> 'NOT_OFFERED') AS offered,
         SUM(offer_stage IN ('CONFIRMED','ACCEPTED','ENROLLED')) AS accepted,
         SUM(payment_status='PAID') AS paid,
         SUM(application_status='ENROLLED') AS enrolled
       FROM admission_applications application ${sql}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const stages = [
      ['registered', 'Registered'], ['started', 'Started'], ['submitted', 'Submitted'], ['verified', 'Verified'],
      ['offered', 'Offered'], ['accepted', 'Accepted'], ['paid', 'Paid'], ['enrolled', 'Enrolled'],
    ] as const;
    let previous = 0;
    rows = stages.map(([key, stage]) => {
      const count = n(counts?.[key]);
      const conversion = previous === 0 ? 0 : Math.round((count / previous) * 10000) / 100;
      previous = count;
      return { stage, count, conversionPercent: conversion };
    });
    totals = { stages: stages.length, registered: n(counts?.registered), enrolled: n(counts?.enrolled) };
  } else if (name === 'test-attendance-scores') {
    const where = filters.cycleId ? 'WHERE test.cycle_id=:cycleId' : '';
    const replacements: Record<string, unknown> = { ...(filters.cycleId ? { cycleId: filters.cycleId } : {}), rowLimit };
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT candidate.attendance_status AS attendanceStatus,
              COUNT(*) AS candidates,
              AVG(mark.marks_obtained) AS averageMarks,
              MAX(mark.marks_obtained) AS highestMarks,
              MIN(mark.marks_obtained) AS lowestMarks
         FROM admission_test_candidates candidate
         JOIN admission_test_sessions session ON session.id=candidate.session_id
         JOIN admission_entry_tests test ON test.id=session.test_id
         LEFT JOIN admission_test_marks mark ON mark.candidate_id=candidate.id
         ${where}
         GROUP BY candidate.attendance_status
         ORDER BY candidate.attendance_status
         LIMIT :rowLimit`,
      { replacements, type: QueryTypes.SELECT },
    );
    totals = { candidates: rows.reduce((sum, row) => sum + n(row.candidates), 0) };
  } else if (name === 'merit-cutoffs') {
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT run_id AS runId,program_admission_session_id AS offeringId,quota_code AS quotaCode,
              MIN(CASE WHEN outcome='SELECTED' THEN merit_score END) AS cutoff,
              SUM(outcome='SELECTED') AS selectedCount,
              SUM(outcome='WAITLISTED') AS waitlistedCount
         FROM admission_merit_list_entries
         WHERE (:cycleId IS NULL OR run_id IN (SELECT id FROM admission_merit_runs WHERE cycle_id=:cycleId))
           AND (:quotaCode IS NULL OR quota_code=:quotaCode)
         GROUP BY run_id,program_admission_session_id,quota_code
         ORDER BY run_id DESC,offeringId,quotaCode
         LIMIT :rowLimit`,
      { replacements: { cycleId: filters.cycleId ?? null, quotaCode: filters.quotaCode ?? null, rowLimit }, type: QueryTypes.SELECT },
    );
    totals = { cutoffs: rows.length, selected: rows.reduce((sum, row) => sum + n(row.selectedCount), 0) };
  } else if (name === 'seat-utilization') {
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT offering.id AS offeringId,offering.available_seats AS totalSeats,
              COALESCE(SUM(CASE WHEN event.seat_delta>0 THEN event.quantity ELSE 0 END),0) AS heldOrOffered,
              COALESCE(SUM(CASE WHEN event.event_type='RELEASED' THEN event.quantity ELSE 0 END),0) AS released,
              COALESCE(SUM(event.seat_delta),0) AS occupied
         FROM program_admission_sessions offering
         LEFT JOIN admission_seat_events event ON event.program_admission_session_id=offering.id
         WHERE (:cycleId IS NULL OR offering.admission_session_id=:cycleId)
           AND (:programId IS NULL OR offering.program_id=:programId)
         GROUP BY offering.id,offering.available_seats
         ORDER BY offering.id LIMIT :rowLimit`,
      { replacements: { cycleId: filters.cycleId ?? null, programId: filters.programId ?? null, rowLimit }, type: QueryTypes.SELECT },
    );
    totals = { seats: rows.reduce((sum, row) => sum + n(row.totalSeats), 0), occupied: rows.reduce((sum, row) => sum + n(row.occupied), 0) };
  } else if (name === 'fee-collection') {
    const conditions: string[] = [];
    const replacements: Record<string, unknown> = { rowLimit };
    if (filters.cycleId) { conditions.push('application.admission_session_id=:cycleId'); replacements.cycleId = filters.cycleId; }
    if (filters.from) { conditions.push('payment.paid_at>=:fromDate'); replacements.fromDate = filters.from; }
    if (filters.to) { conditions.push('payment.paid_at<DATE_ADD(:toDate,INTERVAL 1 DAY)'); replacements.toDate = filters.to; }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT challan.challan_type AS purpose,payment.method,
              DATE(payment.paid_at) AS paymentDate,COUNT(*) AS payments,SUM(payment.amount) AS amount
         FROM fee_payments payment
         LEFT JOIN fee_challans challan ON challan.id=payment.challan_id
         LEFT JOIN admission_applications application ON application.id=payment.application_id
         ${where || 'WHERE 1=1'}
         GROUP BY challan.challan_type,payment.method,DATE(payment.paid_at)
         ORDER BY paymentDate DESC,purpose,method LIMIT :rowLimit`,
      { replacements, type: QueryTypes.SELECT },
    );
    totals = { amount: rows.reduce((sum, row) => sum + n(row.amount), 0), payments: rows.reduce((sum, row) => sum + n(row.payments), 0) };
  } else if (name === 'refunds') {
    const replacements: Record<string, unknown> = { rowLimit };
    if (filters.cycleId) replacements.cycleId = filters.cycleId;
    const cycleJoin = filters.cycleId ? 'JOIN admission_applications application ON application.id=refund.application_id AND application.admission_session_id=:cycleId' : '';
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT refund.status,COUNT(*) AS refunds,SUM(refund.refundable_amount) AS amount
         FROM refund_requests refund ${cycleJoin}
         GROUP BY refund.status ORDER BY refund.status LIMIT :rowLimit`,
      { replacements, type: QueryTypes.SELECT },
    );
    totals = { refunds: rows.reduce((sum, row) => sum + n(row.refunds), 0), amount: rows.reduce((sum, row) => sum + n(row.amount), 0) };
  } else if (name === 'lead-pipeline') {
    const replacements: Record<string, unknown> = { rowLimit };
    const conditions: string[] = [];
    if (filters.cycleId) { conditions.push('cycle_id=:cycleId'); replacements.cycleId = filters.cycleId; }
    if (filters.source) { conditions.push('source=:source'); replacements.source = filters.source; }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT status,source,COUNT(*) AS leads FROM admission_leads ${where}
         GROUP BY status,source ORDER BY leads DESC LIMIT :rowLimit`,
      { replacements, type: QueryTypes.SELECT },
    );
    totals = { leads: rows.reduce((sum, row) => sum + n(row.leads), 0) };
  } else if (name === 'reviewer-workload') {
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT reviewer_id AS reviewerId,COUNT(*) AS assignedCount,
              AVG(TIMESTAMPDIFF(MINUTE,assigned_at,reviewed_at)) AS averageTurnaroundMinutes
         FROM application_documents
         WHERE reviewer_id IS NOT NULL
           AND (:cycleId IS NULL OR application_id IN (SELECT id FROM admission_applications WHERE admission_session_id=:cycleId))
         GROUP BY reviewer_id ORDER BY assignedCount DESC LIMIT :rowLimit`,
      { replacements: { cycleId: filters.cycleId ?? null, rowLimit }, type: QueryTypes.SELECT },
    );
    totals = { assigned: rows.reduce((sum, row) => sum + n(row.assignedCount), 0) };
  } else if (name === 'geography') {
    const { sql, replacements } = safeWhere(filters);
    rows = await sequelize.query<Record<string, unknown>>(
      `SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile,'$.address.city')),
                      JSON_UNQUOTE(JSON_EXTRACT(application.applicant_profile,'$.city')),'Unknown') AS location,
              COUNT(*) AS applicants
         FROM admission_applications application ${sql}
         GROUP BY location ORDER BY applicants DESC LIMIT :rowLimit`,
      { replacements: { ...replacements, rowLimit }, type: QueryTypes.SELECT },
    );
    totals = { applicants: rows.reduce((sum, row) => sum + n(row.applicants), 0) };
  }

  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'number' && !Number.isInteger(value)) row[key] = Math.round(value * 100) / 100;
    }
  }
  return { rows, totals, filters: filtersApplied, rowLimit, truncated: rows.length >= rowLimit };
}

export function admissionReportCsv(result: AdmissionReportResult): string {
  if (!result.rows.length) return '';
  const headers = Object.keys(result.rows[0]);
  const escape = (value: unknown): string => {
    const text = value == null ? '' : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers.join(','), ...result.rows.map((row) => headers.map((header) => escape(row[header])).join(','))].join('\r\n');
}
