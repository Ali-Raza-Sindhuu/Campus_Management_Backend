import { createHash, randomUUID } from 'node:crypto';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';

export class AdmissionTestMarksError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

async function sessionContext(sessionId: number, transaction?: Transaction) {
  const rows = await sequelize.query<{ testId: number; marksStatus: string; totalMarks: number; gridVersion: string | null }>(
    `SELECT s.test_id AS testId,s.marks_status AS marksStatus,t.total_marks AS totalMarks,v.grid_version AS gridVersion
       FROM admission_test_sessions s
       JOIN admission_entry_tests t ON t.id=s.test_id
       LEFT JOIN admission_test_mark_grid_versions v ON v.session_id=s.id
      WHERE s.id=:sessionId`,
    { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
  );
  if (!rows[0]) throw new AdmissionTestMarksError(404, 'Test session not found');
  return rows[0];
}

async function ensureGridVersion(sessionId: number, transaction: Transaction): Promise<string> {
  const rows = await sequelize.query<{ gridVersion: string }>(
    'SELECT grid_version AS gridVersion FROM admission_test_mark_grid_versions WHERE session_id=:sessionId',
    { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
  );
  if (rows[0]) return rows[0].gridVersion;
  const token = createHash('sha256').update(randomUUID()).digest('hex');
  await sequelize.query(
    'INSERT INTO admission_test_mark_grid_versions (session_id,grid_version,updated_at) VALUES (:sessionId,:token,NOW())',
    { replacements: { sessionId, token }, type: QueryTypes.INSERT, transaction },
  );
  return token;
}

async function rotateGridVersion(sessionId: number, transaction: Transaction): Promise<string> {
  const token = createHash('sha256').update(randomUUID()).digest('hex');
  await sequelize.query(
    'UPDATE admission_test_mark_grid_versions SET grid_version=:token,updated_at=NOW() WHERE session_id=:sessionId',
    { replacements: { sessionId, token }, type: QueryTypes.UPDATE, transaction },
  );
  return token;
}

export async function marksGrid(sessionId: number) {
  const transaction = await sequelize.transaction();
  try {
    await sequelize.query('SELECT id FROM admission_test_sessions WHERE id=:sessionId FOR UPDATE', { replacements: { sessionId }, type: QueryTypes.SELECT, transaction });
    const context = await sessionContext(sessionId, transaction);
    const gridVersion = await ensureGridVersion(sessionId, transaction);
    const candidates = await sequelize.query(
      `SELECT c.id AS candidateId,c.roll_number AS rollNumber,c.attendance_status AS attendanceStatus,
              c.seat_number AS seatNumber,r.code AS roomCode,m.entry1_marks AS entry1Marks,
              m.entry1_entered_by AS entry1EnteredBy,m.entry2_marks AS entry2Marks,
              m.entry2_entered_by AS entry2EnteredBy,m.mismatch,m.resolved_marks AS resolvedMarks,
              m.status AS marksStatus,m.marks_obtained AS marksObtained,m.is_absent AS isAbsent
         FROM admission_test_candidates c
         LEFT JOIN admission_test_venue_rooms vr ON vr.id=c.venue_room_id
         LEFT JOIN academic_rooms r ON r.id=vr.room_id
         LEFT JOIN admission_test_marks m ON m.candidate_id=c.id
        WHERE c.session_id=:sessionId
        ORDER BY r.code,c.seat_number,c.roll_number`,
      { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
    );
    await transaction.commit();
    return { gridVersion, marksStatus: context.marksStatus, totalMarks: Number(context.totalMarks), rows: candidates };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function assertEditable(sessionId: number, transaction: Transaction) {
  const rows = await sequelize.query<{ marksStatus: string }>(
    'SELECT marks_status AS marksStatus FROM admission_test_sessions WHERE id=:sessionId FOR UPDATE',
    { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
  );
  if (!rows[0]) throw new AdmissionTestMarksError(404, 'Test session not found');
  if (rows[0].marksStatus === 'LOCKED') throw new AdmissionTestMarksError(409, 'Test marks are locked.');
  if (rows[0].marksStatus === 'VERIFIED') throw new AdmissionTestMarksError(409, 'Verified test marks cannot be edited without an amendment.');
  return rows[0].marksStatus;
}

export async function saveMarkEntry(sessionId: number, entry: 'ENTRY1' | 'ENTRY2', rows: Array<{ rollNumber: string; marks: number | null; isAbsent?: boolean }>, gridVersion: string, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    await assertEditable(sessionId, transaction);
    const context = await sessionContext(sessionId, transaction);
    const stored = await sequelize.query<{ gridVersion: string }>(
      'SELECT grid_version AS gridVersion FROM admission_test_mark_grid_versions WHERE session_id=:sessionId FOR UPDATE',
      { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
    );
    if (!stored[0]) throw new AdmissionTestMarksError(409, 'Grid version is missing.', [{ field: 'gridVersion', message: 'Reload the marks grid.' }]);
    if (stored[0].gridVersion !== gridVersion) throw new AdmissionTestMarksError(409, 'The marks grid changed.', [{ field: 'gridVersion', currentToken: stored[0].gridVersion, message: 'Reload the current grid before saving.' }]);

    const errors: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      const isAbsent = row.isAbsent ?? row.marks == null;
      if (!isAbsent && (row.marks == null || row.marks < 0 || row.marks > Number(context.totalMarks))) {
        errors.push({ field: 'marks', rollNumber: row.rollNumber, message: `Marks must be between 0 and ${Number(context.totalMarks)}.` });
      }
    }
    if (errors.length) throw new AdmissionTestMarksError(422, 'Marks validation failed.', errors);

    for (const row of rows) {
      const candidates = await sequelize.query<{ candidateId: number; testId: number }>(
        'SELECT id AS candidateId,test_id AS testId FROM admission_test_candidates WHERE session_id=:sessionId AND roll_number=:rollNumber FOR UPDATE',
        { replacements: { sessionId, rollNumber: row.rollNumber }, type: QueryTypes.SELECT, transaction },
      );
      if (!candidates[0]) throw new AdmissionTestMarksError(404, `Roll number ${row.rollNumber} not found.`);
      const candidate = candidates[0];
      if (entry === 'ENTRY1') {
        const marks = await sequelize.query<{ id: number; entry1EnteredBy: number | null }>(
          'SELECT id,entry1_entered_by AS entry1EnteredBy FROM admission_test_marks WHERE candidate_id=:candidateId',
          { replacements: { candidateId: candidate.candidateId }, type: QueryTypes.SELECT, transaction },
        );
        if (marks[0]?.entry1EnteredBy == null) {
          await sequelize.query(
            `INSERT INTO admission_test_marks
             (candidate_id,session_id,test_id,marks_obtained,is_absent,entry1_marks,entry1_entered_by,entry1_entered_at,status,updated_at)
             VALUES (:candidateId,:sessionId,:testId,NULL,:isAbsent,:marks,:actorId,NOW(),'ENTRY1',NOW())`,
            { replacements: { candidateId: candidate.candidateId, sessionId, testId: candidate.testId, isAbsent: row.isAbsent ?? row.marks == null, marks: row.marks, actorId }, type: QueryTypes.INSERT, transaction },
          );
        } else {
          await sequelize.query(
            'UPDATE admission_test_marks SET entry1_marks=:marks,is_absent=:isAbsent,marks_obtained=NULL,entry1_entered_by=:actorId,entry1_entered_at=NOW(),status=\'ENTRY1\',updated_at=NOW() WHERE candidate_id=:candidateId',
            { replacements: { candidateId: candidate.candidateId, marks: row.marks, isAbsent: row.isAbsent ?? row.marks == null, actorId }, type: QueryTypes.UPDATE, transaction },
          );
        }
      } else {
        const marks = await sequelize.query<{ id: number; entry1EnteredBy: number | null }>(
          'SELECT id,entry1_entered_by AS entry1EnteredBy FROM admission_test_marks WHERE candidate_id=:candidateId',
          { replacements: { candidateId: candidate.candidateId }, type: QueryTypes.SELECT, transaction },
        );
        if (!marks[0]?.entry1EnteredBy) throw new AdmissionTestMarksError(409, `Entry 1 is missing for roll number ${row.rollNumber}.`);
        if (marks[0].entry1EnteredBy === actorId) throw new AdmissionTestMarksError(409, `The same operator cannot enter both entries for roll number ${row.rollNumber}.`);
        await sequelize.query(
          `UPDATE admission_test_marks SET entry2_marks=:marks,entry2_entered_by=:actorId,entry2_entered_at=NOW(),
                   mismatch=(entry1_marks IS NULL AND :marks IS NOT NULL) OR (entry1_marks IS NOT NULL AND :marks IS NULL) OR (entry1_marks<>:marks),
                   status='ENTRY2',marks_obtained=CASE WHEN entry1_marks=:marks THEN entry1_marks ELSE NULL END,
                   is_absent=:isAbsent,updated_at=NOW()
             WHERE candidate_id=:candidateId`,
          { replacements: { candidateId: candidate.candidateId, marks: row.marks, isAbsent: row.isAbsent ?? row.marks == null, actorId }, type: QueryTypes.UPDATE, transaction },
        );
      }
    }
    const token = await rotateGridVersion(sessionId, transaction);
    await audit(actorId, `ADMISSION_TEST_MARKS_${entry}`, 'AdmissionTestSession', sessionId, { gridVersion, rowCount: rows.length }, transaction);
    await transaction.commit();
    return { gridVersion: token, saved: rows.length };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function mismatches(sessionId: number) {
  return sequelize.query(
    `SELECT c.roll_number AS rollNumber,m.entry1_marks AS entry1Marks,m.entry2_marks AS entry2Marks,m.entry1_entered_by AS entry1EnteredBy,m.entry2_entered_by AS entry2EnteredBy
       FROM admission_test_marks m JOIN admission_test_candidates c ON c.id=m.candidate_id
      WHERE m.session_id=:sessionId AND m.mismatch=1 AND m.resolved_marks IS NULL`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
}

export async function resolveMismatch(sessionId: number, rollNumber: string, marks: number | null, isAbsent: boolean, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    await assertEditable(sessionId, transaction);
    const context = await sessionContext(sessionId, transaction);
    if (!isAbsent && (marks == null || marks < 0 || marks > Number(context.totalMarks))) throw new AdmissionTestMarksError(422, 'Resolved marks are invalid.', [{ field: 'marks', message: `Marks must be between 0 and ${Number(context.totalMarks)}.` }]);
    const candidates = await sequelize.query<{ candidateId: number }>(
      'SELECT id AS candidateId FROM admission_test_candidates WHERE session_id=:sessionId AND roll_number=:rollNumber',
      { replacements: { sessionId, rollNumber }, type: QueryTypes.SELECT, transaction },
    );
    if (!candidates[0]) throw new AdmissionTestMarksError(404, 'Roll number not found');
    await sequelize.query(
      'UPDATE admission_test_marks SET resolved_marks=:marks,marks_obtained=:marks,resolved_by=:actorId,resolved_at=NOW(),is_absent=:isAbsent,mismatch=0,status=\'VERIFIED\',updated_at=NOW() WHERE candidate_id=:candidateId',
      { replacements: { marks, isAbsent, actorId, candidateId: candidates[0].candidateId }, type: QueryTypes.UPDATE, transaction },
    );
    await rotateGridVersion(sessionId, transaction);
    await audit(actorId, 'ADMISSION_TEST_MARKS_MISMATCH_RESOLVED', 'AdmissionTestCandidate', candidates[0].candidateId, { rollNumber, marks }, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function verifySession(sessionId: number, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    await assertEditable(sessionId, transaction);
    const missing = await sequelize.query<{ count: number }>(
      `SELECT COUNT(*) AS count
         FROM admission_test_candidates c
         LEFT JOIN admission_test_marks m ON m.candidate_id=c.id
        WHERE c.session_id=:sessionId
          AND (m.id IS NULL OR (m.is_absent=0 AND m.entry1_marks IS NULL AND m.resolved_marks IS NULL))`,
      { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
    );
    if (Number(missing[0]?.count ?? 0) > 0) throw new AdmissionTestMarksError(409, 'Complete marks entry for every candidate before verification.');
    const unresolved = await sequelize.query<{ count: number }>(
      'SELECT COUNT(*) AS count FROM admission_test_marks WHERE session_id=:sessionId AND mismatch=1 AND resolved_marks IS NULL',
      { replacements: { sessionId }, type: QueryTypes.SELECT, transaction },
    );
    if (Number(unresolved[0]?.count ?? 0) > 0) throw new AdmissionTestMarksError(409, 'Resolve all mismatches before verification.');
    await sequelize.query('UPDATE admission_test_sessions SET marks_status=\'VERIFIED\',updated_at=NOW() WHERE id=:sessionId', { replacements: { sessionId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADMISSION_TEST_MARKS_VERIFIED', 'AdmissionTestSession', sessionId, {}, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function lockSession(sessionId: number, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    const rows = await sequelize.query<{ marksStatus: string }>('SELECT marks_status AS marksStatus FROM admission_test_sessions WHERE id=:sessionId FOR UPDATE', { replacements: { sessionId }, type: QueryTypes.SELECT, transaction });
    if (!rows[0]) throw new AdmissionTestMarksError(404, 'Test session not found');
    if (rows[0].marksStatus !== 'VERIFIED') throw new AdmissionTestMarksError(409, 'Only a verified session can be locked.');
    await sequelize.query('UPDATE admission_test_sessions SET marks_status=\'LOCKED\',updated_at=NOW() WHERE id=:sessionId', { replacements: { sessionId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADMISSION_TEST_MARKS_LOCKED', 'AdmissionTestSession', sessionId, {}, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function requestAmendment(sessionId: number, rollNumber: string, newMarks: number | null, newIsAbsent: boolean, reason: string, actorId: number | null) {
  if (!actorId) throw new AdmissionTestMarksError(403, 'Authentication required');
  const transaction = await sequelize.transaction();
  try {
    const context = await sessionContext(sessionId, transaction);
    if (!newIsAbsent && (newMarks == null || newMarks < 0 || newMarks > Number(context.totalMarks))) throw new AdmissionTestMarksError(422, 'Amended marks are invalid.', [{ field: 'newMarks', message: `Marks must be between 0 and ${Number(context.totalMarks)}.` }]);
    const rows = await sequelize.query<{ marksId: number; oldMarks: number | null; oldIsAbsent: number; marksStatus: string }>(
      `SELECT m.id AS marksId,m.marks_obtained AS oldMarks,m.is_absent AS oldIsAbsent,s.marks_status AS marksStatus
         FROM admission_test_marks m JOIN admission_test_candidates c ON c.id=m.candidate_id
         JOIN admission_test_sessions s ON s.id=m.session_id
        WHERE m.session_id=:sessionId AND c.roll_number=:rollNumber FOR UPDATE`,
      { replacements: { sessionId, rollNumber }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows[0]) throw new AdmissionTestMarksError(404, 'Roll number result not found');
    if (!['VERIFIED', 'LOCKED'].includes(rows[0].marksStatus)) throw new AdmissionTestMarksError(409, 'Only verified or locked marks can be amended.');
    await sequelize.query(
      `INSERT INTO admission_test_mark_amendments
       (marks_id,old_marks,new_marks,old_is_absent,new_is_absent,reason,requested_by,requested_at,status)
       VALUES (:marksId,:oldMarks,:newMarks,:oldIsAbsent,:newIsAbsent,:reason,:actorId,NOW(),'PENDING')`,
      { replacements: { marksId: rows[0].marksId, oldMarks: rows[0].oldMarks, newMarks, oldIsAbsent: rows[0].oldIsAbsent, newIsAbsent: newIsAbsent, reason, actorId }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'ADMISSION_TEST_MARKS_AMENDMENT_REQUESTED', 'AdmissionTestMarks', rows[0].marksId, { rollNumber, oldMarks: rows[0].oldMarks, newMarks }, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function approveAmendment(amendmentId: number, actorId: number | null) {
  if (!actorId) throw new AdmissionTestMarksError(403, 'Authentication required');
  const transaction = await sequelize.transaction();
  try {
    const rows = await sequelize.query<{ id: number; marksId: number; newMarks: number | null; newIsAbsent: number; requestedBy: number }>(
      'SELECT id,marks_id AS marksId,new_marks AS newMarks,new_is_absent AS newIsAbsent,requested_by AS requestedBy FROM admission_test_mark_amendments WHERE id=:amendmentId FOR UPDATE',
      { replacements: { amendmentId }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows[0]) throw new AdmissionTestMarksError(404, 'Amendment request not found');
    if (rows[0].requestedBy === actorId) throw new AdmissionTestMarksError(403, 'The amendment requester cannot approve their own request.');
    await sequelize.query('UPDATE admission_test_marks SET marks_obtained=:newMarks,is_absent=:newIsAbsent,status=\'AMENDED\',updated_at=NOW() WHERE id=:marksId', { replacements: { newMarks: rows[0].newMarks, newIsAbsent: rows[0].newIsAbsent, marksId: rows[0].marksId }, type: QueryTypes.UPDATE, transaction });
    await sequelize.query('UPDATE admission_test_mark_amendments SET status=\'APPROVED\',approved_by=:actorId,approved_at=NOW() WHERE id=:amendmentId', { replacements: { actorId, amendmentId }, type: QueryTypes.UPDATE, transaction });
    await audit(actorId, 'ADMISSION_TEST_MARKS_AMENDMENT_APPROVED', 'AdmissionTestMarks', rows[0].marksId, { amendmentId, newMarks: rows[0].newMarks }, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function importMarks(sessionId: number, rows: Array<{ rollNumber: string; marks: number | null; isAbsent?: boolean }>, gridVersion: string, actorId: number | null) {
  const context = await sessionContext(sessionId);
  const errors: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    if (row.rollNumber.trim() === '') errors.push({ field: 'rollNumber', rollNumber: row.rollNumber, message: 'Roll number is required.' });
    const absent = row.isAbsent ?? row.marks == null;
    if (!absent && (row.marks == null || row.marks < 0 || row.marks > Number(context.totalMarks))) errors.push({ field: 'marks', rollNumber: row.rollNumber, message: `Marks must be between 0 and ${Number(context.totalMarks)}.` });
  }
  if (errors.length) throw new AdmissionTestMarksError(422, 'Import contains invalid rows.', errors);
  return saveMarkEntry(sessionId, 'ENTRY1', rows, gridVersion, actorId);
}

export async function publishTest(testId: number, published: boolean, actorId: number | null) {
  const transaction = await sequelize.transaction();
  try {
    const rows = await sequelize.query<{ id: number }>('SELECT id FROM admission_entry_tests WHERE id=:testId FOR UPDATE', { replacements: { testId }, type: QueryTypes.SELECT, transaction });
    if (!rows[0]) throw new AdmissionTestMarksError(404, 'Entry test not found');
    await sequelize.query('UPDATE admission_entry_tests SET results_published=:published,updated_by=:actorId,updated_at=NOW() WHERE id=:testId', { replacements: { testId, published, actorId }, type: QueryTypes.UPDATE, transaction });
    if (published) {
      const candidates = await sequelize.query<{ applicationId: number }>(
        'SELECT DISTINCT application_id AS applicationId FROM admission_test_candidates WHERE test_id=:testId',
        { replacements: { testId }, type: QueryTypes.SELECT, transaction },
      );
      const { AdmissionApplication } = await import('../../../../models/index.js');
      const { notifyApplication } = await import('../../notifications/services/admissionNotifications.js');
      for (const candidate of candidates) {
        const application = await AdmissionApplication.findByPk(candidate.applicationId, { transaction });
        if (application) {
          await notifyApplication(application, `test-results-published:${testId}`, 'RESULTS_PUBLISHED', 'Admission test results published', 'Admission test results are now available.', transaction);
        }
      }
    }
    await audit(actorId, published ? 'ADMISSION_TEST_RESULTS_PUBLISHED' : 'ADMISSION_TEST_RESULTS_UNPUBLISHED', 'AdmissionEntryTest', testId, {}, transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function testStatistics(sessionId: number) {
  const context = await sessionContext(sessionId);
  const rows = await sequelize.query<{
    count: number; absent: number; average: number | null; highest: number | null; lowest: number | null; pass: number;
  }>(
    `SELECT COUNT(*) AS count,
            SUM(CASE WHEN m.is_absent=1 THEN 1 ELSE 0 END) AS absent,
            AVG(CASE WHEN m.is_absent=0 THEN m.marks_obtained ELSE NULL END) AS average,
            MAX(CASE WHEN m.is_absent=0 THEN m.marks_obtained ELSE NULL END) AS highest,
            MIN(CASE WHEN m.is_absent=0 THEN m.marks_obtained ELSE NULL END) AS lowest,
            SUM(CASE WHEN m.is_absent=0 AND m.marks_obtained>=:passMarks THEN 1 ELSE 0 END) AS pass
       FROM admission_test_marks m
      WHERE m.session_id=:sessionId`,
    { replacements: { sessionId, passMarks: Number(context.totalMarks) * 0.5 }, type: QueryTypes.SELECT },
  );
  const distribution = await sequelize.query<{ bucket: string; count: number }>(
    `SELECT CONCAT(FLOOR(marks_obtained/:bucketSize)*:bucketSize,'-',FLOOR(marks_obtained/:bucketSize)*:bucketSize+:bucketSize) AS bucket,COUNT(*) AS count
       FROM admission_test_marks
      WHERE session_id=:sessionId AND is_absent=0 AND marks_obtained IS NOT NULL
      GROUP BY bucket ORDER BY bucket`,
    { replacements: { sessionId, bucketSize: 10 }, type: QueryTypes.SELECT },
  );
  const row = rows[0];
  return {
    count: Number(row?.count ?? 0),
    absent: Number(row?.absent ?? 0),
    average: row?.average == null ? null : Number(row.average),
    highest: row?.highest == null ? null : Number(row.highest),
    lowest: row?.lowest == null ? null : Number(row.lowest),
    passCount: Number(row?.pass ?? 0),
    distribution,
  };
}
