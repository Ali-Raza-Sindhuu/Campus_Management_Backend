import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { withTransaction } from '../../../../lib/concurrency.js';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const problem = (message: string, status = 400, errors: unknown[] = []): Error & { status: number; errors: unknown[] } => Object.assign(new Error(message), { status, errors });
const read = async <T extends Row>(sql: string, replacements: Record<string, unknown> = {}, transaction?: Transaction): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });

const projectedSeats = (alias: string): string => `COALESCE((
  SELECT SUM(pas.available_seats)
  FROM program_admission_sessions pas
  WHERE pas.program_id = ${alias}.program_id
    AND pas.admission_session_id = COALESCE(
      ${alias}.admission_session_id,
      (SELECT MIN(cycle.id) FROM admission_sessions cycle
       WHERE cycle.intake_semester_id = ${alias}.intake_semester_id
       HAVING COUNT(*) = 1)
    )
), 0)`;

const selectOffering = (where: string): string => `SELECT apo.*, ${projectedSeats('apo')} AS derived_seats
  FROM academic_program_offerings apo ${where}`;

async function offeringById(id: number, transaction?: Transaction): Promise<Row | undefined> {
  const row = (await read<Row>(selectOffering('WHERE apo.id = :id'), { id }, transaction))[0];
  return row ? { ...row, seats: Number(row.derived_seats) } : undefined;
}

async function resolveCycleId(intakeSemesterId: number, requestedId: number | null | undefined, transaction: Transaction): Promise<number | null> {
  if (requestedId) {
    const [cycle] = await read<Row>(
      'SELECT id FROM admission_sessions WHERE id = :id AND intake_semester_id = :intakeSemesterId',
      { id: requestedId, intakeSemesterId },
      transaction,
    );
    if (!cycle) throw problem('The selected admission cycle does not belong to this intake term', 422, [{ field: 'admissionSessionId', message: 'Select a cycle for the selected intake term.' }]);
    return Number(cycle.id);
  }
  const cycles = await read<Row>(
    'SELECT id FROM admission_sessions WHERE intake_semester_id = :intakeSemesterId ORDER BY id',
    { intakeSemesterId },
    transaction,
  );
  if (cycles.length > 1) throw problem('More than one admission cycle is linked to this intake term', 409, [{ field: 'admissionSessionId', message: 'Specify the admission cycle explicitly.' }]);
  return cycles.length ? Number(cycles[0].id) : null;
}

async function closeExpiredOfferings(transaction?: Transaction): Promise<void> {
  await sequelize.query(
    `UPDATE academic_program_offerings apo
     SET apo.status = 'CLOSED', apo.updated_at = NOW()
     WHERE apo.status = 'PUBLISHED'
       AND (apo.application_close_date < CURRENT_DATE() OR ${projectedSeats('apo')} = 0)`,
    { type: QueryTypes.UPDATE, transaction },
  );
}

export async function listProjectedOfferings(filters: { status?: string; programId?: number; intakeSemesterId?: number }): Promise<Row[]> {
  await closeExpiredOfferings();
  return (await read<Row>(
    selectOffering(`WHERE (:status IS NULL OR apo.status = :status)
      AND (:programId IS NULL OR apo.program_id = :programId)
      AND (:intakeSemesterId IS NULL OR apo.intake_semester_id = :intakeSemesterId)
      ORDER BY apo.id DESC`),
    { status: filters.status ?? null, programId: filters.programId ?? null, intakeSemesterId: filters.intakeSemesterId ?? null },
  )).map((row) => ({ ...row, seats: Number(row.derived_seats) }));
}

export async function getProjectedOffering(id: number): Promise<Row> {
  await closeExpiredOfferings();
  const row = await offeringById(id);
  if (!row) throw problem('Program offering not found', 404);
  return row;
}

export async function saveProjectedOffering(input: Row, actorId: number, id?: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const programId = Number(input.programId);
    const intakeSemesterId = Number(input.intakeSemesterId);
    if (id) {
      const current = (await read<Row>('SELECT * FROM academic_program_offerings WHERE id = :id FOR UPDATE', { id }, transaction))[0];
      if (!current) throw problem('Program offering not found', 404);
      if (current.status !== 'DRAFT') throw problem('Only draft offerings can be edited', 409);
      const nextProgramId = input.programId ?? current.program_id;
      const nextTermId = input.intakeSemesterId ?? current.intake_semester_id;
      const requestedCycleId = input.admissionSessionId ?? (Number(nextTermId) === Number(current.intake_semester_id) ? current.admission_session_id : null);
      const nextCycleId = await resolveCycleId(nextTermId, requestedCycleId, transaction);
      await sequelize.query(
        `UPDATE academic_program_offerings
         SET program_id = :programId, intake_semester_id = :intakeSemesterId, admission_session_id = :cycleId,
             application_open_date = COALESCE(:applicationOpenDate, application_open_date),
             application_close_date = COALESCE(:applicationCloseDate, application_close_date),
             fee_amount = :feeAmount, mode = COALESCE(:mode, mode), eligibility_text = :eligibilityText, updated_at = NOW()
         WHERE id = :id`,
        {
          replacements: {
            id,
            programId: nextProgramId,
            intakeSemesterId: nextTermId,
            cycleId: nextCycleId,
            applicationOpenDate: input.applicationOpenDate ?? null,
            applicationCloseDate: input.applicationCloseDate ?? null,
            feeAmount: input.feeAmount ?? current.fee_amount ?? null,
            mode: input.mode ?? null,
            eligibilityText: input.eligibilityText ?? current.eligibility_text ?? null,
          },
          type: QueryTypes.UPDATE,
          transaction,
        },
      );
      const updated = await offeringById(id, transaction);
      if (!updated) throw problem('Program offering not found after update', 404);
      await sequelize.query(
        `INSERT INTO academic_publishing_events (entity_type, entity_id, from_status, to_status, actor_id, note, created_at)
         VALUES ('PROGRAM_OFFERING', :id, :status, :status, :actorId, 'Offering details updated; seat capacity is managed by Admission Setup.', NOW())`,
        { replacements: { id, status: current.status, actorId }, type: QueryTypes.INSERT, transaction },
      );
      return updated;
    }

    const existing = await read<Row>(
      'SELECT id FROM academic_program_offerings WHERE program_id = :programId AND intake_semester_id = :intakeSemesterId',
      { programId, intakeSemesterId },
      transaction,
    );
    if (existing.length) throw problem('An offering already exists for this program and intake term', 409);
    const cycleId = await resolveCycleId(intakeSemesterId, input.admissionSessionId, transaction);
    const [idResult] = await sequelize.query(
      `INSERT INTO academic_program_offerings
       (program_id, intake_semester_id, admission_session_id, seats, application_open_date, application_close_date, fee_amount, mode, eligibility_text, status, created_at, updated_at)
       VALUES (:programId, :intakeSemesterId, :cycleId, 0, :applicationOpenDate, :applicationCloseDate, :feeAmount, :mode, :eligibilityText, 'DRAFT', NOW(), NOW())`,
      {
        replacements: {
          programId,
          intakeSemesterId,
          cycleId,
          applicationOpenDate: input.applicationOpenDate,
          applicationCloseDate: input.applicationCloseDate,
          feeAmount: input.feeAmount ?? null,
          mode: input.mode ?? 'ON_CAMPUS',
          eligibilityText: input.eligibilityText ?? null,
        },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
    const newId = Number((idResult as { insertId?: number }).insertId ?? idResult);
    const created = await offeringById(newId, transaction);
    if (!created) throw problem('Program offering was not available after creation', 500);
    await sequelize.query(
      `INSERT INTO academic_publishing_events (entity_type, entity_id, from_status, to_status, actor_id, note, created_at)
       VALUES ('PROGRAM_OFFERING', :id, NULL, 'DRAFT', :actorId, 'Offering created; seat capacity is managed by Admission Setup.', NOW())`,
      { replacements: { id: newId, actorId }, type: QueryTypes.INSERT, transaction },
    );
    return created;
  });
}

export async function transitionProjectedOffering(id: number, next: string, actorId: number): Promise<Row> {
  return withTransaction(async (transaction) => {
    const item = (await read<Row>(selectOffering('WHERE apo.id = :id FOR UPDATE'), { id }, transaction))[0];
    if (!item) throw problem('Program offering not found', 404);
    const transitions: Record<string, string[]> = { DRAFT: ['ACADEMIC_REVIEW'], ACADEMIC_REVIEW: ['MARKETING_REVIEW'], MARKETING_REVIEW: ['PUBLISHED'], PUBLISHED: ['CLOSED'] };
    if (next !== 'ARCHIVED' && !transitions[item.status]?.includes(next)) {
      throw problem(`Invalid offering transition from ${item.status} to ${next}`, 409);
    }
    if (next === 'PUBLISHED') {
      const program = (await read<Row>('SELECT is_active FROM programs WHERE id = :programId', { programId: item.program_id }, transaction))[0];
      const curriculum = await read<Row>(
        "SELECT cv.id FROM curricula c JOIN curriculum_versions cv ON cv.curriculum_id = c.id WHERE c.program_id = :programId AND c.is_active = 1 AND cv.status IN ('APPROVED','PUBLISHED') LIMIT 1",
        { programId: item.program_id },
        transaction,
      );
      const page = await read<Row>(
        "SELECT id FROM academic_catalog_pages WHERE target_type = 'PROGRAM' AND target_id = :programId AND status = 'PUBLISHED'",
        { programId: item.program_id },
        transaction,
      );
      const guardErrors = [
        ...(!program?.is_active ? [{ field: 'program', message: 'The program must be active.' }] : []),
        ...(!curriculum.length ? [{ field: 'curriculum', message: 'An approved active curriculum is required.' }] : []),
        ...(!page.length ? [{ field: 'catalogPage', message: 'A published program catalog page is required.' }] : []),
        ...(Number(item.derived_seats) <= 0 ? [{ field: 'seats', message: 'The linked admission cycle must have available seats.' }] : []),
        ...(new Date(item.application_close_date) < new Date() ? [{ field: 'applicationCloseDate', message: 'The application close date must be in the future.' }] : []),
      ];
      if (guardErrors.length) throw problem('Program offering cannot be published until all guard conditions pass', 409, guardErrors);
    }
    await sequelize.query('UPDATE academic_program_offerings SET status = :next, updated_at = NOW() WHERE id = :id', {
      replacements: { id, next }, type: QueryTypes.UPDATE, transaction,
    });
    await sequelize.query(
      `INSERT INTO academic_publishing_events (entity_type, entity_id, from_status, to_status, actor_id, note, created_at)
       VALUES ('PROGRAM_OFFERING', :id, :fromStatus, :next, :actorId, NULL, NOW())`,
      { replacements: { id, fromStatus: item.status, next, actorId }, type: QueryTypes.INSERT, transaction },
    );
    const updated = await offeringById(id, transaction);
    if (!updated) throw problem('Program offering not found after transition', 404);
    return updated;
  });
}
