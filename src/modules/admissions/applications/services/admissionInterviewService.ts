import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';

export class AdmissionInterviewError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export async function previewShortlist(cycleId: number, programOfferingId: number, rule: { testId: number | null; minimumTestMarks: number | null; topN: number | null }) {
  if (rule.testId == null) throw new AdmissionInterviewError(422, 'A test is required for interview shortlisting.', [{ field: 'testId', message: 'Select the entry test.' }]);
  const rows = await sequelize.query<{ applicationId: number; testMarks: number }>(
    `SELECT c.application_id AS applicationId,m.marks_obtained AS testMarks
       FROM admission_test_candidates c
       JOIN admission_test_marks m ON m.candidate_id=c.id
       JOIN admission_test_sessions s ON s.id=c.session_id
      WHERE s.test_id=:testId
        AND c.application_id IN (
          SELECT id FROM admission_applications WHERE admission_session_id=:cycleId
            AND program_admission_session_id=:programOfferingId
            AND application_status='VERIFIED'
        )
        AND m.is_absent=0 AND m.marks_obtained IS NOT NULL
        AND (:minimum IS NULL OR m.marks_obtained>=:minimum)
      ORDER BY m.marks_obtained DESC,c.application_id ASC`,
    { replacements: { testId: rule.testId, cycleId, programOfferingId, minimum: rule.minimumTestMarks }, type: QueryTypes.SELECT },
  );
  const selected = rule.topN == null ? rows : rows.slice(0, rule.topN);
  return selected.map((row, index) => ({ ...row, rankPosition: index + 1 }));
}

export async function commitShortlist(cycleId: number, programOfferingId: number, ruleInput: { testId: number | null; minimumTestMarks: number | null; topN: number | null }, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    const existing = await sequelize.query<{ id: number }>(
      'SELECT id FROM admission_interview_shortlist_rules WHERE cycle_id=:cycleId AND program_admission_session_id=:programOfferingId FOR UPDATE',
      { replacements: { cycleId, programOfferingId }, type: QueryTypes.SELECT, transaction },
    );
    let ruleId: number;
    if (existing[0]) {
      ruleId = existing[0].id;
      await sequelize.query(
        'UPDATE admission_interview_shortlist_rules SET minimum_test_marks=:minimumTestMarks,top_n=:topN,test_id=:testId,updated_by=:actorId,updated_at=NOW() WHERE id=:ruleId',
        { replacements: { ruleId, minimumTestMarks: ruleInput.minimumTestMarks, topN: ruleInput.topN, testId: ruleInput.testId, actorId }, type: QueryTypes.UPDATE, transaction },
      );
      await sequelize.query('DELETE FROM admission_interview_shortlists WHERE rule_id=:ruleId', { replacements: { ruleId }, type: QueryTypes.DELETE, transaction });
    } else {
      await sequelize.query(
        'INSERT INTO admission_interview_shortlist_rules (cycle_id,program_admission_session_id,minimum_test_marks,top_n,test_id,created_by,updated_by,created_at,updated_at) VALUES (:cycleId,:programOfferingId,:minimumTestMarks,:topN,:testId,:actorId,:actorId,NOW(),NOW())',
        { replacements: { cycleId, programOfferingId, minimumTestMarks: ruleInput.minimumTestMarks, topN: ruleInput.topN, testId: ruleInput.testId, actorId }, type: QueryTypes.INSERT, transaction },
      );
      const created = await sequelize.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id', { type: QueryTypes.SELECT, transaction });
      ruleId = Number(created[0].id);
    }
    const preview = await previewShortlist(cycleId, programOfferingId, ruleInput);
    for (const row of preview) {
      await sequelize.query(
        'INSERT INTO admission_interview_shortlists (rule_id,application_id,rank_position,test_marks,status,committed_by,committed_at) VALUES (:ruleId,:applicationId,:rankPosition,:testMarks,\'COMMITTED\',:actorId,NOW())',
        { replacements: { ruleId, applicationId: row.applicationId, rankPosition: row.rankPosition, testMarks: row.testMarks, actorId }, type: QueryTypes.INSERT, transaction },
      );
    }
    await audit(actorId, 'ADMISSION_INTERVIEW_SHORTLIST_COMMITTED', 'AdmissionInterviewShortlistRule', ruleId, { candidateCount: preview.length }, transaction);
    await transaction.commit();
    return preview;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function generateSlots(roundId: number, startsAt: string, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    const rounds = await sequelize.query<{ id: number; cycleId: number; programOfferingId: number; roomId: number | null; onlineLink: string | null; slotLength: number; breaks: string }>(
      'SELECT id,cycle_id AS cycleId,program_admission_session_id AS programOfferingId,room_id AS roomId,online_link AS onlineLink,slot_length_minutes AS slotLength,breaks FROM admission_interview_rounds WHERE id=:roundId FOR UPDATE',
      { replacements: { roundId }, type: QueryTypes.SELECT, transaction },
    );
    const round = rounds[0];
    if (!round) throw new AdmissionInterviewError(404, 'Interview round not found');
    if (round.roomId) {
      await sequelize.query('SELECT id FROM academic_rooms WHERE id=:roomId AND status=\'AVAILABLE\' FOR UPDATE', { replacements: { roomId: round.roomId }, type: QueryTypes.SELECT, transaction });
    }
    const candidates = await sequelize.query<{ applicationId: number }>(
      `SELECT s.application_id AS applicationId
         FROM admission_interview_shortlists s
         JOIN admission_interview_shortlist_rules r ON r.id=s.rule_id
        WHERE r.cycle_id=:cycleId AND r.program_admission_session_id=:programOfferingId
          AND s.status='COMMITTED'
        ORDER BY s.rank_position ASC,s.application_id ASC`,
      { replacements: { cycleId: round.cycleId, programOfferingId: round.programOfferingId }, type: QueryTypes.SELECT, transaction },
    );
    let cursor = new Date(startsAt);
    let breaks: Array<{ start: string; end: string }> = [];
    try { breaks = typeof round.breaks === 'string' ? JSON.parse(round.breaks) : (round.breaks as unknown as Array<{ start: string; end: string }>); } catch { breaks = []; }
    const generated: Array<Record<string, unknown>> = [];
    for (const candidate of candidates) {
      const end = new Date(cursor.getTime() + round.slotLength * 60000);
      const clashes = await sequelize.query<{ id: number; applicationId: number; startAt: Date; endAt: Date }>(
        `SELECT id,application_id AS applicationId,start_at AS startAt,end_at AS endAt
           FROM admission_interview_slots
          WHERE status='SCHEDULED'
            AND start_at<:endAt AND end_at>:startAt
            AND (:roomId = 0 OR room_id=:roomId)
          LIMIT 1`,
        { replacements: { startAt: cursor, endAt: end, roomId: round.roomId ?? 0 }, type: QueryTypes.SELECT, transaction },
      );
      if (clashes[0]) throw new AdmissionInterviewError(409, 'Slot conflicts with an existing interview.', [{ field: 'schedule', clashingSlotId: clashes[0].id, applicationId: clashes[0].applicationId }]);
      await sequelize.query(
        'INSERT INTO admission_interview_slots (round_id,application_id,start_at,end_at,room_id,online_link,status) VALUES (:roundId,:applicationId,:startAt,:endAt,:roomId,:onlineLink,\'SCHEDULED\')',
        { replacements: { roundId, applicationId: candidate.applicationId, startAt: cursor, endAt: end, roomId: round.roomId, onlineLink: round.onlineLink }, type: QueryTypes.INSERT, transaction },
      );
      generated.push({ applicationId: candidate.applicationId, startAt: cursor.toISOString(), endAt: end.toISOString() });
      cursor = new Date(end.getTime());
      for (const breakItem of breaks) {
        const breakStart = new Date(`${cursor.toISOString().slice(0, 10)}T${breakItem.start}:00`);
        const breakEnd = new Date(`${cursor.toISOString().slice(0, 10)}T${breakItem.end}:00`);
        if (cursor < breakStart) cursor = breakStart;
        if (cursor >= breakStart && cursor < breakEnd) cursor = breakEnd;
      }
    }
    await audit(actorId, 'ADMISSION_INTERVIEW_SLOTS_GENERATED', 'AdmissionInterviewRound', roundId, { count: generated.length }, transaction);
    await transaction.commit();
    return generated;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function savePanelScore(slotId: number, panelistEmployeeId: number, actorEmployeeId: number | null, criteriaScores: Array<{ name: string; score: number; maximumMarks: number }>, recommendation: 'SELECT' | 'HOLD' | 'REJECT', remarks: string | null) {
  if (panelistEmployeeId !== actorEmployeeId) throw new AdmissionInterviewError(403, 'Only the assigned panelist may save this score.');
  const transaction = await sequelize.transaction();
  try {
    const slotRows = await sequelize.query<{ roundId: number; status: string }>(
      'SELECT s.round_id AS roundId,r.status AS status FROM admission_interview_slots s JOIN admission_interview_rounds r ON r.id=s.round_id WHERE s.id=:slotId FOR UPDATE',
      { replacements: { slotId }, type: QueryTypes.SELECT, transaction },
    );
    if (!slotRows[0]) throw new AdmissionInterviewError(404, 'Interview slot not found');
    if (slotRows[0].status === 'LOCKED') throw new AdmissionInterviewError(409, 'The interview round is locked.');
    const panelist = await sequelize.query<{ id: number }>(
      'SELECT id FROM admission_interview_panelists WHERE round_id=:roundId AND employee_id=:panelistEmployeeId',
      { replacements: { roundId: slotRows[0].roundId, panelistEmployeeId }, type: QueryTypes.SELECT, transaction },
    );
    if (!panelist[0]) throw new AdmissionInterviewError(403, 'Employee is not assigned to this interview round.');
    const totalScore = criteriaScores.reduce((sum, item) => sum + (item.maximumMarks > 0 ? item.score / item.maximumMarks * 100 : 0), 0) / Math.max(criteriaScores.length, 1);
    await sequelize.query(
      `INSERT INTO admission_interview_scores (slot_id,panelist_employee_id,criteria_scores,total_score,recommendation,remarks,submitted_at)
       VALUES (:slotId,:panelistEmployeeId,:criteriaScores,:totalScore,:recommendation,:remarks,NOW())
       ON DUPLICATE KEY UPDATE criteria_scores=:criteriaScores,total_score=:totalScore,recommendation=:recommendation,remarks=:remarks,submitted_at=NOW()`,
      { replacements: { slotId, panelistEmployeeId, criteriaScores: JSON.stringify(criteriaScores), totalScore, recommendation, remarks }, type: QueryTypes.INSERT, transaction },
    );
    await audit(panelistEmployeeId, 'ADMISSION_INTERVIEW_SCORE_SAVED', 'AdmissionInterviewSlot', slotId, { totalScore, recommendation }, transaction);
    await transaction.commit();
    return { totalScore, recommendation };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function consolidatedResults(roundId: number) {
  const scores = await sequelize.query<{ slotId: number; applicationId: number; panelistEmployeeId: number; totalScore: number; recommendation: string }>(
    `SELECT s.id AS slotId,s.application_id AS applicationId,x.panelist_employee_id AS panelistEmployeeId,x.total_score AS totalScore,x.recommendation
       FROM admission_interview_slots s
       LEFT JOIN admission_interview_scores x ON x.slot_id=s.id
      WHERE s.round_id=:roundId ORDER BY s.start_at,s.application_id`,
    { replacements: { roundId }, type: QueryTypes.SELECT },
  );
  const grouped = new Map<number, typeof scores>();
  for (const row of scores) {
    const list = grouped.get(row.slotId) ?? [];
    list.push(row);
    grouped.set(row.slotId, list);
  }
  const rounds = await sequelize.query<{ dropHighLow: number }>('SELECT drop_high_low AS dropHighLow FROM admission_interview_rounds WHERE id=:roundId', { replacements: { roundId }, type: QueryTypes.SELECT });
  const drop = Number(rounds[0]?.dropHighLow ?? 1) === 1;
  return [...grouped.entries()].map(([slotId, rows]) => {
    const valid = rows.filter((row) => row.panelistEmployeeId != null).sort((a, b) => Number(a.totalScore) - Number(b.totalScore));
    const used = drop && valid.length >= 5 ? valid.slice(1, -1) : valid;
    const consolidated = used.length ? used.reduce((sum, row) => sum + Number(row.totalScore), 0) / used.length : null;
    return { slotId, applicationId: rows[0]?.applicationId ?? null, panelistScores: valid, consolidatedScore: consolidated == null ? null : Number(consolidated.toFixed(2)), droppedOutliers: valid.length >= 5 && drop };
  });
}
