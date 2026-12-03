import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';
import { withTransaction } from '../../../../lib/concurrency.js';
import { audit } from '../../../../services/admission/auditLog.js';

type Row = Record<string, unknown>;
export type EventStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
export type RegistrationStatus = 'INVITED' | 'CONFIRMED' | 'DECLINED' | 'ATTENDED' | 'ABSENT';

const one = async <T extends Row>(
  sql: string,
  replacements: Record<string, unknown>,
  transaction?: Transaction
): Promise<T | undefined> =>
  (await sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction }))[0];
const many = async <T extends Row>(
  sql: string,
  replacements: Record<string, unknown>,
  transaction?: Transaction
): Promise<T[]> => sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });

const eventTransitions: Record<EventStatus, EventStatus[]> = {
  DRAFT: ['OPEN', 'CANCELLED'],
  OPEN: ['CLOSED', 'CANCELLED'],
  CLOSED: ['OPEN', 'COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionConvocationEvent(from: EventStatus, to: EventStatus): boolean {
  return eventTransitions[from].includes(to);
}

function requireEventStatus(event: Row, expected: EventStatus, message: string): void {
  if (event.status !== expected) throw new ConflictError(message);
}

async function getEvent(eventId: number, transaction?: Transaction, lock = false): Promise<Row> {
  const event = await one<Row>(
    `SELECT * FROM convocation_events WHERE id=:eventId${lock ? ' FOR UPDATE' : ''}`,
    { eventId },
    transaction
  );
  if (!event) throw new NotFoundError('Convocation event not found');
  return event;
}

export interface ConvocationEventInput {
  title: string;
  academicYearId: number;
  date: string;
  venue: string;
  registrationDeadline?: string | null;
}

export async function listConvocationEvents(): Promise<Row[]> {
  return many('SELECT * FROM convocation_events ORDER BY date DESC, id DESC', {});
}

export async function getConvocationEvent(eventId: number): Promise<Row> {
  return getEvent(eventId);
}

export async function createConvocationEvent(
  input: ConvocationEventInput,
  actorId: number
): Promise<Row> {
  return withTransaction(async (tx) => {
    const [eventId] = await sequelize.query(
      `INSERT INTO convocation_events
       (title, academic_year_id, date, venue, registration_deadline, status, version, created_by, updated_by, created_at, updated_at)
       VALUES (:title, :academicYearId, :date, :venue, :registrationDeadline, 'DRAFT', 0, :actorId, :actorId, NOW(), NOW())`,
      {
        replacements: {
          ...input,
          registrationDeadline: input.registrationDeadline ?? null,
          actorId,
        },
        type: QueryTypes.INSERT,
        transaction: tx,
      }
    );
    await audit(
      actorId,
      'CONVOCATION_EVENT_CREATED',
      'ConvocationEvent',
      eventId,
      { title: input.title },
      tx
    );
    return getEvent(Number(eventId), tx);
  });
}

export async function updateConvocationEvent(
  eventId: number,
  input: Partial<ConvocationEventInput> & { expectedVersion: number },
  actorId: number
): Promise<Row> {
  return withTransaction(async (tx) => {
    const event = await getEvent(eventId, tx, true);
    requireEventStatus(event, 'DRAFT', 'Only draft convocation events can be edited');
    if (Number(event.version) !== input.expectedVersion)
      throw new ConflictError('The event was changed by another request. Reload and try again.');
    const eventDate = String(input.date ?? event.date).slice(0, 10);
    const deadline =
      'registrationDeadline' in input
        ? (input.registrationDeadline ?? null)
        : event.registration_deadline;
    if (deadline && String(deadline).slice(0, 10) > eventDate) {
      throw new ConflictError('Registration deadline cannot be after the event date');
    }
    const fields: Array<[keyof ConvocationEventInput, string]> = [
      ['title', 'title'],
      ['academicYearId', 'academic_year_id'],
      ['date', 'date'],
      ['venue', 'venue'],
      ['registrationDeadline', 'registration_deadline'],
    ];
    const updates = fields.filter(([key]) => key in input);
    if (updates.length === 0) throw new ConflictError('At least one event field must be provided');
    const assignments = updates.map(([, column]) => `${column}=:${column}`).join(', ');
    const replacements: Record<string, unknown> = {
      eventId,
      actorId,
      expectedVersion: input.expectedVersion,
    };
    for (const [key, column] of updates) {
      replacements[column] = key === 'registrationDeadline' ? (input[key] ?? null) : input[key];
    }
    await sequelize.query(
      `UPDATE convocation_events SET ${assignments}, version=version+1, updated_by=:actorId, updated_at=NOW()
       WHERE id=:eventId AND version=:expectedVersion`,
      { replacements, type: QueryTypes.UPDATE, transaction: tx }
    );
    await audit(
      actorId,
      'CONVOCATION_EVENT_UPDATED',
      'ConvocationEvent',
      eventId,
      { fields: updates.map(([key]) => key) },
      tx
    );
    return getEvent(eventId, tx);
  });
}

export async function deleteConvocationEvent(eventId: number, actorId: number): Promise<void> {
  await withTransaction(async (tx) => {
    const event = await getEvent(eventId, tx, true);
    requireEventStatus(event, 'DRAFT', 'Only draft convocation events can be deleted');
    const registrations = await one<Row>(
      'SELECT COUNT(*) AS count FROM convocation_registrations WHERE event_id=:eventId',
      { eventId },
      tx
    );
    if (Number(registrations?.count ?? 0) > 0)
      throw new ConflictError('An event with registrations cannot be deleted');
    await audit(
      actorId,
      'CONVOCATION_EVENT_DELETED',
      'ConvocationEvent',
      eventId,
      { title: event.title },
      tx
    );
    await sequelize.query('DELETE FROM convocation_events WHERE id=:eventId', {
      replacements: { eventId },
      type: QueryTypes.DELETE,
      transaction: tx,
    });
  });
}

export async function transitionConvocationEvent(
  eventId: number,
  next: EventStatus,
  expectedVersion: number,
  actorId: number
): Promise<Row> {
  return withTransaction(async (tx) => {
    const event = await getEvent(eventId, tx, true);
    const current = String(event.status) as EventStatus;
    if (Number(event.version) !== expectedVersion)
      throw new ConflictError('The event was changed by another request. Reload and try again.');
    if (!canTransitionConvocationEvent(current, next))
      throw new ConflictError(`Invalid convocation event transition from ${current} to ${next}`);
    if (next === 'CANCELLED') {
      const participation = await one<Row>(
        "SELECT COUNT(*) AS count FROM convocation_registrations WHERE event_id=:eventId AND status IN ('CONFIRMED','ATTENDED','ABSENT')",
        { eventId },
        tx
      );
      if (Number(participation?.count ?? 0) > 0) {
        throw new ConflictError(
          'A convocation with confirmed or recorded attendance cannot be cancelled'
        );
      }
    }
    await sequelize.query(
      'UPDATE convocation_events SET status=:next, version=version+1, updated_by=:actorId, updated_at=NOW() WHERE id=:eventId',
      { replacements: { eventId, next, actorId }, type: QueryTypes.UPDATE, transaction: tx }
    );
    await audit(
      actorId,
      'CONVOCATION_EVENT_STATUS_CHANGED',
      'ConvocationEvent',
      eventId,
      { from: current, to: next },
      tx
    );
    return getEvent(eventId, tx);
  });
}

export async function generateConvocationInvitations(
  eventId: number,
  actorId: number
): Promise<{ created: number; skipped: number }> {
  return withTransaction(async (tx) => {
    const event = await getEvent(eventId, tx, true);
    requireEventStatus(event, 'OPEN', 'Invitations can only be generated for an open event');
    const eligible = await many<Row>(
      `SELECT ga.id AS graduation_application_id, ga.student_user_id
       FROM graduation_applications ga
       INNER JOIN degree_certificates dc ON dc.graduation_application_id=ga.id AND dc.student_user_id=ga.student_user_id
       WHERE ga.status='DEGREE_ISSUED'
       ORDER BY ga.student_user_id`,
      {},
      tx
    );
    let created = 0;
    for (const graduate of eligible) {
      const studentId = Number(graduate.student_user_id);
      const existing = await one<Row>(
        'SELECT id FROM convocation_registrations WHERE event_id=:eventId AND student_id=:studentId',
        { eventId, studentId },
        tx
      );
      if (existing) continue;
      const [registrationId] = await sequelize.query(
        `INSERT INTO convocation_registrations
         (event_id, student_id, graduation_application_id, status, guest_count, created_at, updated_at)
         VALUES (:eventId, :studentId, :applicationId, 'INVITED', 0, NOW(), NOW())`,
        {
          replacements: { eventId, studentId, applicationId: graduate.graduation_application_id },
          type: QueryTypes.INSERT,
          transaction: tx,
        }
      );
      await audit(
        actorId,
        'CONVOCATION_INVITATION_GENERATED',
        'ConvocationRegistration',
        registrationId,
        { eventId, studentId },
        tx
      );
      created += 1;
    }
    return { created, skipped: eligible.length - created };
  });
}

export async function studentConvocationInvitations(studentId: number): Promise<Row[]> {
  return many(
    `SELECT r.id AS registrationId, r.event_id AS eventId, r.status, r.guest_count AS guestCount, r.award,
            e.title, e.academic_year_id AS academicYearId, e.date, e.venue,
            e.registration_deadline AS registrationDeadline, e.status AS eventStatus
     FROM convocation_registrations r
     INNER JOIN convocation_events e ON e.id=r.event_id
     WHERE r.student_id=:studentId
     ORDER BY e.date DESC, r.id DESC`,
    { studentId }
  );
}

export async function studentConvocationInvitation(
  eventId: number,
  studentId: number
): Promise<Row> {
  const invitation = await one<Row>(
    `SELECT r.id AS registrationId, r.event_id AS eventId, r.status, r.guest_count AS guestCount, r.award,
            e.title, e.academic_year_id AS academicYearId, e.date, e.venue,
            e.registration_deadline AS registrationDeadline, e.status AS eventStatus
     FROM convocation_registrations r
     INNER JOIN convocation_events e ON e.id=r.event_id
     WHERE r.event_id=:eventId AND r.student_id=:studentId`,
    { eventId, studentId }
  );
  if (!invitation) throw new NotFoundError('Convocation invitation not found');
  return invitation;
}

export async function respondToConvocationInvitation(
  eventId: number,
  studentId: number,
  next: 'CONFIRMED' | 'DECLINED',
  guestCount: number | undefined
): Promise<Row> {
  return withTransaction(async (tx) => {
    const event = await getEvent(eventId, tx, true);
    requireEventStatus(
      event,
      'OPEN',
      'Invitation responses are only allowed while the event is open'
    );
    const today = await one<Row>('SELECT CURRENT_DATE AS today', {}, tx);
    const deadline = String(event.registration_deadline ?? event.date);
    const todayValue =
      today?.today instanceof Date
        ? today.today.toISOString().slice(0, 10)
        : String(today?.today ?? '').slice(0, 10);
    if (deadline < todayValue)
      throw new ConflictError('The invitation response deadline has passed');
    const registration = await one<Row>(
      'SELECT * FROM convocation_registrations WHERE event_id=:eventId AND student_id=:studentId FOR UPDATE',
      { eventId, studentId },
      tx
    );
    if (!registration) throw new NotFoundError('Convocation invitation not found');
    if (registration.status !== 'INVITED')
      throw new ConflictError(`Invitation is already ${String(registration.status).toLowerCase()}`);
    await sequelize.query(
      'UPDATE convocation_registrations SET status=:next, guest_count=:guestCount, updated_at=NOW() WHERE id=:id',
      {
        replacements: {
          id: registration.id,
          next,
          guestCount: guestCount ?? Number(registration.guest_count),
        },
        type: QueryTypes.UPDATE,
        transaction: tx,
      }
    );
    await audit(
      studentId,
      'CONVOCATION_INVITATION_RESPONDED',
      'ConvocationRegistration',
      Number(registration.id),
      { from: 'INVITED', to: next },
      tx
    );
    return (
      (await one<Row>(
        'SELECT * FROM convocation_registrations WHERE id=:id',
        { id: registration.id },
        tx
      )) ?? {}
    );
  });
}

async function markAttendanceInTransaction(
  eventId: number,
  registrationId: number,
  status: 'ATTENDED' | 'ABSENT',
  actorId: number,
  tx: Transaction
): Promise<Row> {
  const event = await getEvent(eventId, tx, true);
  if (event.status !== 'OPEN' && event.status !== 'COMPLETED') {
    throw new ConflictError('Attendance can only be marked for open or completed events');
  }
  const registration = await one<Row>(
    'SELECT * FROM convocation_registrations WHERE id=:registrationId AND event_id=:eventId FOR UPDATE',
    { registrationId, eventId },
    tx
  );
  if (!registration) throw new NotFoundError('Convocation registration not found');
  if (!['CONFIRMED', 'ATTENDED', 'ABSENT'].includes(String(registration.status))) {
    throw new ConflictError('Attendance can only be marked for a confirmed invitation');
  }
  const previous = String(registration.status);
  await sequelize.query(
    'UPDATE convocation_registrations SET status=:status, attendance_marked_at=NOW(), attendance_marked_by=:actorId, updated_at=NOW() WHERE id=:registrationId',
    { replacements: { registrationId, status, actorId }, type: QueryTypes.UPDATE, transaction: tx }
  );
  await audit(
    actorId,
    'CONVOCATION_ATTENDANCE_MARKED',
    'ConvocationRegistration',
    registrationId,
    { eventId, studentId: registration.student_id, from: previous, to: status },
    tx
  );
  return (
    (await one<Row>(
      'SELECT * FROM convocation_registrations WHERE id=:registrationId',
      { registrationId },
      tx
    )) ?? {}
  );
}

export async function markConvocationAttendance(
  eventId: number,
  registrationId: number,
  status: 'ATTENDED' | 'ABSENT',
  actorId: number
): Promise<Row> {
  return withTransaction((tx) =>
    markAttendanceInTransaction(eventId, registrationId, status, actorId, tx)
  );
}

export async function markConvocationAttendanceBulk(
  eventId: number,
  marks: Array<{ registrationId: number; status: 'ATTENDED' | 'ABSENT' }>,
  actorId: number
): Promise<Row[]> {
  return withTransaction(async (tx) => {
    const updated: Row[] = [];
    for (const mark of marks) {
      updated.push(
        await markAttendanceInTransaction(eventId, mark.registrationId, mark.status, actorId, tx)
      );
    }
    return updated;
  });
}

export async function assignConvocationAward(
  eventId: number,
  registrationId: number,
  award: string | null,
  actorId: number
): Promise<Row> {
  return withTransaction(async (tx) => {
    const registration = await one<Row>(
      'SELECT * FROM convocation_registrations WHERE id=:registrationId AND event_id=:eventId FOR UPDATE',
      { registrationId, eventId },
      tx
    );
    if (!registration) throw new NotFoundError('Convocation registration not found');
    const previousAward = registration.award ?? null;
    await sequelize.query(
      'UPDATE convocation_registrations SET award=:award, updated_at=NOW() WHERE id=:registrationId',
      { replacements: { registrationId, award }, type: QueryTypes.UPDATE, transaction: tx }
    );
    await audit(
      actorId,
      'CONVOCATION_AWARD_ASSIGNED',
      'ConvocationRegistration',
      registrationId,
      { eventId, studentId: registration.student_id, from: previousAward, to: award },
      tx
    );
    return (
      (await one<Row>(
        'SELECT * FROM convocation_registrations WHERE id=:registrationId',
        { registrationId },
        tx
      )) ?? {}
    );
  });
}

export async function listConvocationRegistrations(eventId: number): Promise<Row[]> {
  const event = await getEvent(eventId);
  return many(
    `SELECT r.id AS registrationId, r.event_id AS eventId, r.student_id AS studentId,
            r.graduation_application_id AS graduationApplicationId, r.status, r.guest_count AS guestCount,
            r.attendance_marked_at AS attendanceMarkedAt, r.attendance_marked_by AS attendanceMarkedBy,
            r.award, u.name AS studentName, u.email AS studentEmail
     FROM convocation_registrations r
     INNER JOIN users u ON u.id=r.student_id
     WHERE r.event_id=:eventId
     ORDER BY u.name, r.student_id`,
    { eventId }
  ).then((rows) => rows.map((row) => ({ ...row, eventTitle: event.title })));
}

function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function convocationAttendeesCsv(eventId: number): Promise<string> {
  const registrations = await listConvocationRegistrations(eventId);
  const headers = [
    'event',
    'studentId',
    'studentName',
    'studentEmail',
    'status',
    'guestCount',
    'attendanceMarkedAt',
    'award',
  ];
  return [
    headers.map(csvCell).join(','),
    ...registrations.map((row) =>
      [
        row.eventTitle,
        row.studentId,
        row.studentName,
        row.studentEmail,
        row.status,
        row.guestCount,
        row.attendanceMarkedAt,
        row.award,
      ]
        .map(csvCell)
        .join(',')
    ),
  ].join('\r\n');
}
