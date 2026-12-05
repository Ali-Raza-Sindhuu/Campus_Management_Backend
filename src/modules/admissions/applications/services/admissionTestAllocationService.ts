import { createHash } from 'node:crypto';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { groupAccommodationFlags } from './specialCasesPolicy.js';

export class AdmissionTestError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

interface CandidateRow {
  applicationId: number;
  name: string;
  gender: string | null;
  specialNeeds: unknown;
  programAdmissionSessionId: number;
  programName: string;
}

interface PlanRow {
  applicationId: number;
  name: string;
  venueRoomId: number;
  roomCode: string;
  seatNumber: number;
  rollNumber: string;
  specialNeeds: unknown;
}

export async function eligibleCandidates(testId: number, sessionId: number, transaction?: Transaction): Promise<CandidateRow[]> {
  const rows = await sequelize.query<CandidateRow & { candidateId: number }>(
    `SELECT a.id AS applicationId,
            COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.applicant_profile,'$.fullName')),
                     JSON_UNQUOTE(JSON_EXTRACT(a.applicant_profile,'$.name')),
                     applicant.name,
                     'Unknown') AS name,
            COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.applicant_profile,'$.gender')), applicant.gender) AS gender,
            COALESCE(JSON_EXTRACT(a.applicant_profile,'$.specialNeeds'), JSON_ARRAY()) AS specialNeeds,
            a.program_admission_session_id AS programAdmissionSessionId,
            p.name AS programName
       FROM admission_applications a
       JOIN admission_entry_tests test ON test.id = :testId
       JOIN admission_entry_test_program_scopes scope
         ON scope.test_id = test.id
        AND scope.program_admission_session_id = a.program_admission_session_id
       LEFT JOIN admission_applicants applicant ON applicant.id = a.applicant_id
       JOIN program_admission_sessions pas ON pas.id = a.program_admission_session_id
       JOIN programs p ON p.id = pas.program_id
       WHERE a.application_status = 'VERIFIED'
         AND test.cycle_id = a.admission_session_id
         AND (test.negative_marking IS NULL OR test.negative_marking IS NOT NULL)
         AND (a.payment_status IN ('PAID','WAIVED')
              OR EXISTS (
                SELECT 1 FROM program_admission_sessions offering
                WHERE offering.id = a.program_admission_session_id
                  AND (offering.application_fee IS NULL OR offering.application_fee = 0)
              ))
         AND EXISTS (
           SELECT 1
             FROM admission_eligibility_evaluations evaluation
             JOIN admission_eligibility_rule_sets rule_set
               ON rule_set.id = evaluation.rule_set_id
            WHERE evaluation.application_id = a.id
              AND rule_set.program_id = pas.program_id
              AND evaluation.outcome = 'PASS'
              AND evaluation.evaluated_at = (
                SELECT MAX(latest.evaluated_at)
                  FROM admission_eligibility_evaluations latest
                 WHERE latest.application_id = a.id
                   AND latest.rule_set_id = rule_set.id
              )
         )
       ORDER BY p.name, name`,
    { replacements: { testId, sessionId }, type: QueryTypes.SELECT, transaction },
  );
  return rows;
}

export async function previewAllocation(testId: number, sessionId: number) {
  const testRows = await sequelize.query<{ id: number; cycleId: number; name: string; allocationOrder: string; randomSeed: string | null; rollNumberFormat: string }>(
    `SELECT id, cycle_id AS cycleId, name, allocation_order AS allocationOrder,
            random_seed AS randomSeed, roll_number_format AS rollNumberFormat
       FROM admission_entry_tests WHERE id = :testId`,
    { replacements: { testId }, type: QueryTypes.SELECT },
  );
  const test = testRows[0];
  if (!test) throw new AdmissionTestError(404, 'Entry test not found');
  const session = await sequelize.query<{ id: number; publishedSlips: number }>(
    'SELECT id, published_slips AS publishedSlips FROM admission_test_sessions WHERE id = :sessionId AND test_id = :testId',
    { replacements: { sessionId, testId }, type: QueryTypes.SELECT },
  );
  if (!session[0]) throw new AdmissionTestError(404, 'Test session not found');

  const rooms = await sequelize.query<{ venueRoomId: number; roomId: number; testCapacity: number; genderRestriction: string | null; roomCode: string }>(
    `SELECT vr.id AS venueRoomId, vr.room_id AS roomId, vr.test_capacity AS testCapacity,
            vr.gender_restriction AS genderRestriction, r.code AS roomCode
       FROM admission_test_venue_rooms vr
       JOIN academic_rooms r ON r.id = vr.room_id
       WHERE vr.session_id = :sessionId
       ORDER BY r.code, vr.id`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
  let candidates = await eligibleCandidates(testId, sessionId);
  const applicationIds = candidates.map((candidate) => candidate.applicationId);
  if (applicationIds.length) {
    const accommodations = await sequelize.query<{
      applicationId: number;
      accommodationType: string;
      details: string | null;
    }>(
      `SELECT application_id AS applicationId, accommodation_type AS accommodationType, details
         FROM admission_accommodation_requests
        WHERE application_id IN (:applicationIds) AND status='APPROVED'
        ORDER BY id`,
      { replacements: { applicationIds }, type: QueryTypes.SELECT },
    );
    const byApplication = groupAccommodationFlags(accommodations.map((accommodation) => ({
      applicationId: Number(accommodation.applicationId),
      type: accommodation.accommodationType,
      details: accommodation.details,
    })));
    candidates = candidates.map((candidate) => ({
      ...candidate,
      specialNeeds: byApplication.get(candidate.applicationId) ?? [],
    }));
  }
  if (test.allocationOrder === 'RANDOM') {
    const seed = test.randomSeed ?? createHash('sha256').update(String(testId)).digest('hex');
    candidates = [...candidates].sort((left, right) => {
      const a = createHash('sha256').update(`${seed}:${left.applicationId}`).digest('hex');
      const b = createHash('sha256').update(`${seed}:${right.applicationId}`).digest('hex');
      return a.localeCompare(b);
    });
  }

  const plan: PlanRow[] = [];
  const remaining = new Map(rooms.map((room) => [room.venueRoomId, room.testCapacity]));
  const seatUsed = new Map(rooms.map((room) => [room.venueRoomId, 0]));
  let sequence = 0;
  for (const candidate of candidates) {
    const restrictedRoom = rooms.find((room) => {
      if ((remaining.get(room.venueRoomId) ?? 0) <= 0) return false;
      if (room.genderRestriction && candidate.gender) return room.genderRestriction.toUpperCase() === String(candidate.gender).toUpperCase();
      if (room.genderRestriction && !candidate.gender) return false;
      return true;
    });
    if (!restrictedRoom) throw new AdmissionTestError(409, 'Venue capacity overflow.', [{ field: 'capacity', applicationId: candidate.applicationId, message: 'No eligible venue room has remaining capacity.' }]);
    sequence += 1;
    const seatNumber = (seatUsed.get(restrictedRoom.venueRoomId) ?? 0) + 1;
    seatUsed.set(restrictedRoom.venueRoomId, seatNumber);
    remaining.set(restrictedRoom.venueRoomId, (remaining.get(restrictedRoom.venueRoomId) ?? 0) - 1);
    plan.push({
      applicationId: candidate.applicationId,
      name: candidate.name,
      venueRoomId: restrictedRoom.venueRoomId,
      roomCode: restrictedRoom.roomCode,
      seatNumber,
      specialNeeds: candidate.specialNeeds,
      rollNumber: test.rollNumberFormat
        .replace('{year}', String(new Date().getUTCFullYear()).slice(-2))
        .replace('{sequence}', String(sequence).padStart(6, '0')),
    });
  }
  return { testId, sessionId, plan, capacity: rooms.reduce((sum, room) => sum + room.testCapacity, 0), candidates: candidates.length };
}

export async function commitAllocation(testId: number, sessionId: number, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    const session = await sequelize.query<{ id: number; publishedSlips: number }>(
      'SELECT id, published_slips AS publishedSlips FROM admission_test_sessions WHERE id = :sessionId AND test_id = :testId FOR UPDATE',
      { replacements: { sessionId, testId }, type: QueryTypes.SELECT, transaction },
    );
    if (!session[0]) throw new AdmissionTestError(404, 'Test session not found');
    if (session[0].publishedSlips) throw new AdmissionTestError(409, 'Allocation cannot change after slips are published.');

    const preview = await previewAllocation(testId, sessionId);
    await sequelize.query(
      'SELECT id FROM admission_test_venue_rooms WHERE session_id = :sessionId ORDER BY id FOR UPDATE',
      { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
    );
    await sequelize.query(
      'INSERT INTO admission_test_roll_sequences (test_id,last_value,updated_at) VALUES (:testId,0,NOW()) ON DUPLICATE KEY UPDATE updated_at=updated_at',
      { replacements: { testId }, type: QueryTypes.UPDATE, transaction },
    );
    const sequenceRows = await sequelize.query<{ lastValue: number }>(
      'SELECT last_value AS lastValue FROM admission_test_roll_sequences WHERE test_id=:testId FOR UPDATE',
      { replacements: { testId }, type: QueryTypes.SELECT, transaction },
    );
    let lastValue = Number(sequenceRows[0]?.lastValue ?? 0);
    for (const row of preview.plan) {
      lastValue += 1;
      const cycleRows = await sequelize.query<{ rollNumberFormat: string }>(
        'SELECT roll_number_format AS rollNumberFormat FROM admission_entry_tests WHERE id=:testId',
        { replacements: { testId }, type: QueryTypes.SELECT, transaction },
      );
      const rollNumber = (cycleRows[0]?.rollNumberFormat ?? 'T{year}-{sequence}')
        .replace('{year}', String(new Date().getUTCFullYear()).slice(-2))
        .replace('{sequence}', String(lastValue).padStart(6, '0'));
      await sequelize.query(
        `INSERT INTO admission_test_candidates
           (test_id,session_id,application_id,venue_room_id,roll_number,seat_number,attendance_status,special_needs,allocated_by,allocated_at,created_at,updated_at)
         VALUES (:testId,:sessionId,:applicationId,:venueRoomId,:rollNumber,:seatNumber,'NOT_RECORDED',:specialNeeds,:actorId,NOW(),NOW(),NOW())
         ON DUPLICATE KEY UPDATE session_id=:sessionId, venue_room_id=:venueRoomId, roll_number=:rollNumber,
                                 seat_number=:seatNumber, special_needs=:specialNeeds, allocated_by=:actorId, allocated_at=NOW(), updated_at=NOW()`,
        { replacements: { testId, sessionId, applicationId: row.applicationId, venueRoomId: row.venueRoomId, rollNumber, seatNumber: row.seatNumber, specialNeeds: JSON.stringify(row.specialNeeds ?? []), actorId }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await sequelize.query('UPDATE admission_test_roll_sequences SET last_value=:lastValue,updated_at=NOW() WHERE test_id=:testId', { replacements: { lastValue, testId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADMISSION_TEST_ALLOCATION_COMMITTED', 'AdmissionTestSession', sessionId, { testId, candidateCount: preview.plan.length }, transaction);
    await transaction.commit();
    return preview.plan;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function moveCandidate(candidateId: number, venueRoomId: number, seatNumber: number, actorId: number | null, note: string | null) {
  const transaction = await sequelize.transaction();
  try {
    const candidates = await sequelize.query<{ id: number; sessionId: number; venueRoomId: number | null; seatNumber: number | null; rollNumber: string | null }>(
      'SELECT id,session_id AS sessionId,venue_room_id AS venueRoomId,seat_number AS seatNumber,roll_number AS rollNumber FROM admission_test_candidates WHERE id=:candidateId FOR UPDATE',
      { replacements: { candidateId }, type: QueryTypes.SELECT, transaction },
    );
    const candidate = candidates[0];
    if (!candidate) throw new AdmissionTestError(404, 'Candidate not found');
    await sequelize.query('SELECT id FROM admission_test_venue_rooms WHERE id=:venueRoomId AND session_id=:sessionId FOR UPDATE', { replacements: { venueRoomId, sessionId: candidate.sessionId }, type: QueryTypes.SELECT, transaction });
    const occupied = await sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM admission_test_candidates WHERE session_id=:sessionId AND venue_room_id=:venueRoomId AND seat_number=:seatNumber AND id<>:candidateId',
      { replacements: { sessionId: candidate.sessionId, venueRoomId, seatNumber, candidateId }, type: QueryTypes.SELECT, transaction },
    );
    if (Number(occupied[0]?.count ?? 0) > 0) throw new AdmissionTestError(409, 'The target seat is occupied.');
    await sequelize.query('UPDATE admission_test_candidates SET venue_room_id=:venueRoomId,seat_number=:seatNumber,updated_at=NOW() WHERE id=:candidateId', { replacements: { venueRoomId, seatNumber, candidateId }, type: QueryTypes.UPDATE, transaction });
    await sequelize.query(
      `INSERT INTO admission_test_allocation_events
       (session_id,candidate_id,event_type,previous_venue_room_id,new_venue_room_id,previous_seat_number,new_seat_number,actor_id,note,occurred_at)
       VALUES (:sessionId,:candidateId,'MOVE',:previousRoom,:venueRoomId,:previousSeat,:seatNumber,:actorId,:note,NOW())`,
      { replacements: { sessionId: candidate.sessionId, candidateId, previousRoom: candidate.venueRoomId, venueRoomId, previousSeat: candidate.seatNumber, seatNumber, actorId, note }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'ADMISSION_TEST_CANDIDATE_MOVED', 'AdmissionTestCandidate', candidateId, { venueRoomId, seatNumber }, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}
