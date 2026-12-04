import { QueryTypes } from 'sequelize';
import { config } from '../../../../config/env.js';
import { sequelize } from '../../../../db/connection.js';

type OfferingRow = Record<string, unknown>;
type ApplyDisabledReason =
  | 'NO_PUBLISHED_INTAKE'
  | 'APPLICATION_WINDOW_NOT_OPEN'
  | 'APPLICATION_WINDOW_CLOSED'
  | 'NO_SEATS_AVAILABLE'
  | 'INTAKE_CLOSED';

function isDatabaseTrue(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function createApplyUrl(programId: number, offeringId: number): string {
  const origin = config.frontendOrigin.replace(/\/+$/, '');
  const params = new URLSearchParams({
    programId: String(programId),
    offeringId: String(offeringId),
  });
  return `${origin}/admissions/apply?${params.toString()}`;
}

export async function publicAdmissionApplyTarget(programId: number): Promise<{
  applyTarget: { url: string; programId: number; offeringId: number; intakeId: number } | null;
  applyDisabledReason: ApplyDisabledReason | null;
}> {
  const seats = `COALESCE((
    SELECT SUM(pas.available_seats)
    FROM program_admission_sessions pas
    WHERE pas.program_id = apo.program_id
      AND pas.admission_session_id = COALESCE(
        apo.admission_session_id,
        (SELECT MIN(cycle.id) FROM admission_sessions cycle
         WHERE cycle.intake_semester_id = apo.intake_semester_id
         HAVING COUNT(*) = 1)
      )
  ), 0)`;
  const offerings = await sequelize.query<OfferingRow>(
    `SELECT id, intake_semester_id AS intakeSemesterId, status, ${seats} AS seats,
            (COALESCE(cycle.application_open_at, apo.application_open_date) <= CURRENT_TIMESTAMP()) AS windowStarted,
            (COALESCE(cycle.late_close_at, cycle.application_close_at, apo.application_close_date) >= CURRENT_DATE()) AS windowNotClosed,
            (${seats} > 0) AS hasSeats
     FROM academic_program_offerings apo
     LEFT JOIN admission_sessions cycle
       ON cycle.id = COALESCE(apo.admission_session_id,
         (SELECT MIN(cycle_lookup.id) FROM admission_sessions cycle_lookup
          WHERE cycle_lookup.intake_semester_id = apo.intake_semester_id
          HAVING COUNT(*) = 1))
     WHERE apo.program_id = :programId AND apo.status IN ('PUBLISHED', 'CLOSED')
     ORDER BY apo.application_close_date ASC, apo.id ASC`,
    { replacements: { programId }, type: QueryTypes.SELECT }
  );

  const available = offerings.find(
    (offering) =>
      offering.status === 'PUBLISHED' &&
      isDatabaseTrue(offering.windowStarted) &&
      isDatabaseTrue(offering.windowNotClosed) &&
      isDatabaseTrue(offering.hasSeats)
  );
  if (available) {
    return {
      applyTarget: {
        url: createApplyUrl(programId, Number(available.id)),
        programId,
        offeringId: Number(available.id),
        intakeId: Number(available.intakeSemesterId),
      },
      applyDisabledReason: null,
    };
  }

  if (offerings.length === 0)
    return { applyTarget: null, applyDisabledReason: 'NO_PUBLISHED_INTAKE' };
  if (
    offerings.some(
      (offering) =>
        isDatabaseTrue(offering.windowStarted) &&
        isDatabaseTrue(offering.windowNotClosed) &&
        !isDatabaseTrue(offering.hasSeats)
    )
  ) {
    return { applyTarget: null, applyDisabledReason: 'NO_SEATS_AVAILABLE' };
  }
  if (
    offerings.some(
      (offering) => !isDatabaseTrue(offering.windowStarted) && offering.status === 'PUBLISHED'
    )
  ) {
    return { applyTarget: null, applyDisabledReason: 'APPLICATION_WINDOW_NOT_OPEN' };
  }
  if (offerings.some((offering) => !isDatabaseTrue(offering.windowNotClosed))) {
    return { applyTarget: null, applyDisabledReason: 'APPLICATION_WINDOW_CLOSED' };
  }
  return { applyTarget: null, applyDisabledReason: 'INTAKE_CLOSED' };
}
