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
  const offerings = await sequelize.query<OfferingRow>(
    `SELECT id, intake_semester_id AS intakeSemesterId, status, seats,
            (application_open_date <= CURRENT_DATE()) AS windowStarted,
            (application_close_date >= CURRENT_DATE()) AS windowNotClosed,
            (seats > 0) AS hasSeats
     FROM academic_program_offerings
     WHERE program_id=:programId AND status IN ('PUBLISHED', 'CLOSED')
     ORDER BY application_close_date ASC, id ASC`,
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
