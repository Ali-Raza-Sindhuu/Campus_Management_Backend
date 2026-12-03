import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import {
  up as createConvocation,
  down as dropConvocation,
} from '../../../../db/migrations/349-convocation.js';
import { ConflictError } from '../../../../lib/errors.js';
import {
  canTransitionConvocationEvent,
  generateConvocationInvitations,
  markConvocationAttendance,
  respondToConvocationInvitation,
  studentConvocationInvitation,
  transitionConvocationEvent,
} from '../services/convocationService.js';

function transactionMock(context: TestContext): void {
  context.mock.method(sequelize, 'transaction', async (_options, callback) =>
    callback({} as Transaction)
  );
}

test('invitation generation selects only approved graduates with issued degrees and is idempotent', async (context) => {
  transactionMock(context);
  const events = new Map<number, Record<string, unknown>>([
    [
      8,
      {
        id: 8,
        status: 'OPEN',
        title: 'Winter Convocation',
        date: '2026-12-20',
        version: 0,
      },
    ],
  ]);
  const students = [
    { student_user_id: 101, application_status: 'DEGREE_ISSUED', has_certificate: true },
    { student_user_id: 102, application_status: 'APPLIED', has_certificate: false },
    { student_user_id: 103, application_status: null, has_certificate: false },
  ];
  const registrations: Array<{
    id: number;
    event_id: number;
    student_id: number;
    graduation_application_id: number;
    status: string;
  }> = [];
  let nextId = 1;
  const auditEntries: unknown[] = [];

  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    if (sql.includes('FROM convocation_events WHERE id=:eventId'))
      return [events.get(Number(replacements.eventId))].filter(Boolean);
    if (sql.includes('FROM graduation_applications ga')) {
      assert.match(sql, /ga\.status='DEGREE_ISSUED'/);
      assert.match(sql, /INNER JOIN degree_certificates/);
      return students
        .filter(
          (student) => student.application_status === 'DEGREE_ISSUED' && student.has_certificate
        )
        .map((student) => ({
          student_user_id: student.student_user_id,
          graduation_application_id: 501,
        }));
    }
    if (sql.includes('SELECT id FROM convocation_registrations')) {
      return registrations
        .filter(
          (registration) =>
            registration.event_id === Number(replacements.eventId) &&
            registration.student_id === Number(replacements.studentId)
        )
        .map(({ id }) => ({ id }));
    }
    if (sql.includes('INSERT INTO convocation_registrations')) {
      const registration = {
        id: nextId++,
        event_id: Number(replacements.eventId),
        student_id: Number(replacements.studentId),
        graduation_application_id: Number(replacements.applicationId),
        status: 'INVITED',
      };
      registrations.push(registration);
      return [registration.id];
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      auditEntries.push(replacements);
      return [];
    }
    return [];
  });

  assert.deepEqual(await generateConvocationInvitations(8, 7), { created: 1, skipped: 0 });
  assert.deepEqual(await generateConvocationInvitations(8, 7), { created: 0, skipped: 1 });
  assert.deepEqual(
    registrations.map(({ student_id }) => student_id),
    [101]
  );
  assert.equal(auditEntries.length, 1);
});

test('students can confirm or decline their own open invitation, but not after the deadline or close', async (context) => {
  transactionMock(context);
  const event = { id: 8, status: 'OPEN', date: '2026-12-20', registration_deadline: '2026-12-10' };
  const registrations = new Map<number, Record<string, unknown>>([
    [101, { id: 1, event_id: 8, student_id: 101, status: 'INVITED', guest_count: 0 }],
    [102, { id: 2, event_id: 8, student_id: 102, status: 'INVITED', guest_count: 0 }],
  ]);
  const audits: unknown[] = [];
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    if (sql.includes('FROM convocation_events WHERE id=:eventId')) return [event];
    if (sql.includes('SELECT CURRENT_DATE AS today')) return [{ today: '2026-12-03' }];
    if (
      sql.includes(
        'FROM convocation_registrations WHERE event_id=:eventId AND student_id=:studentId'
      )
    ) {
      const registration = registrations.get(Number(replacements.studentId));
      return registration ? [registration] : [];
    }
    if (sql.includes('UPDATE convocation_registrations SET status=:next')) {
      const registration = [...registrations.values()].find((row) => row.id === replacements.id);
      if (registration)
        Object.assign(registration, {
          status: replacements.next,
          guest_count: replacements.guestCount,
        });
      return [];
    }
    if (sql.includes('SELECT * FROM convocation_registrations WHERE id=:id')) {
      return [...registrations.values()].filter((row) => row.id === replacements.id);
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      audits.push(replacements);
      return [];
    }
    return [];
  });

  assert.equal((await respondToConvocationInvitation(8, 101, 'CONFIRMED', 2)).status, 'CONFIRMED');
  assert.equal(
    (await respondToConvocationInvitation(8, 102, 'DECLINED', undefined)).status,
    'DECLINED'
  );
  assert.equal(audits.length, 2);

  event.registration_deadline = '2026-12-01';
  await assert.rejects(respondToConvocationInvitation(8, 101, 'CONFIRMED', 1), ConflictError);
  event.registration_deadline = '2026-12-10';
  event.status = 'CLOSED';
  await assert.rejects(
    respondToConvocationInvitation(8, 101, 'DECLINED', undefined),
    ConflictError
  );
});

test('attendance is restricted to OPEN or COMPLETED events and valid event status jumps', async (context) => {
  transactionMock(context);
  let eventStatus = 'OPEN';
  const registration = { id: 3, event_id: 8, student_id: 101, status: 'CONFIRMED' };
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    if (sql.includes('FROM convocation_events WHERE id=:eventId'))
      return [{ id: 8, status: eventStatus }];
    if (sql.includes('FROM convocation_registrations WHERE id=:registrationId'))
      return [registration];
    if (sql.includes('UPDATE convocation_registrations SET status=:status')) {
      registration.status = String(replacements.status);
      return [];
    }
    if (sql.includes('SELECT * FROM convocation_registrations WHERE id=:registrationId'))
      return [registration];
    if (sql.includes('INSERT INTO audit_logs')) return [];
    return [];
  });

  assert.equal((await markConvocationAttendance(8, 3, 'ATTENDED', 7)).status, 'ATTENDED');
  eventStatus = 'COMPLETED';
  registration.status = 'CONFIRMED';
  assert.equal((await markConvocationAttendance(8, 3, 'ABSENT', 7)).status, 'ABSENT');
  eventStatus = 'CLOSED';
  await assert.rejects(markConvocationAttendance(8, 3, 'ATTENDED', 7), ConflictError);

  assert.equal(canTransitionConvocationEvent('DRAFT', 'OPEN'), true);
  assert.equal(canTransitionConvocationEvent('OPEN', 'COMPLETED'), false);
  assert.equal(canTransitionConvocationEvent('COMPLETED', 'OPEN'), false);
});

test('cancellation is blocked for confirmed/attended participants and allowed for unconfirmed invitations', async (context) => {
  transactionMock(context);
  const event: Record<string, unknown> = {
    id: 8,
    status: 'OPEN',
    version: 2,
    title: 'Winter Convocation',
  };
  let participationCount = 1;
  const audits: unknown[] = [];
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    if (sql.includes('FROM convocation_events WHERE id=:eventId')) return [{ ...event }];
    if (sql.includes("status IN ('CONFIRMED','ATTENDED','ABSENT')"))
      return [{ count: participationCount }];
    if (sql.includes('UPDATE convocation_events SET status=:next')) {
      event.status = replacements.next;
      event.version = Number(event.version) + 1;
      return [];
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      audits.push(replacements);
      return [];
    }
    return [];
  });

  await assert.rejects(transitionConvocationEvent(8, 'CANCELLED', 2, 7), ConflictError);
  participationCount = 0;
  const cancelled = await transitionConvocationEvent(8, 'CANCELLED', 2, 7);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(audits.length, 1);
});

test('students cannot read another student’s invitation', async (context) => {
  let selectedStudentId: unknown;
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    assert.match(sql, /WHERE r\.event_id=:eventId AND r\.student_id=:studentId/);
    selectedStudentId = replacements.studentId;
    return [{ registrationId: 1, studentId: replacements.studentId }];
  });

  const invitation = await studentConvocationInvitation(8, 101);
  assert.equal(selectedStudentId, 101);
  assert.equal(invitation.studentId, 101);
});

test('migration creates event and unique event/student registration tables', async () => {
  const tables = new Set<string>();
  const indexes: Array<{ table: string; fields: string[]; unique?: boolean }> = [];
  const created: Array<{ table: string; attributes: Record<string, unknown> }> = [];
  const queryInterface = {
    async tableExists(table: string) {
      return tables.has(table);
    },
    async createTable(table: string, attributes: Record<string, unknown>) {
      tables.add(table);
      created.push({ table, attributes });
    },
    async addIndex(table: string, fields: string[], options: { unique?: boolean }) {
      indexes.push({ table, fields, unique: options.unique });
    },
    async dropTable(table: string) {
      tables.delete(table);
    },
  };

  await createConvocation(queryInterface as never);
  assert.deepEqual([...tables], ['convocation_events', 'convocation_registrations']);
  assert.ok(
    indexes.some(
      ({ table, fields, unique }) =>
        table === 'convocation_registrations' &&
        fields.join(',') === 'event_id,student_id' &&
        unique
    )
  );
  assert.ok(created.find(({ table }) => table === 'convocation_events')?.attributes.status);
  await dropConvocation(queryInterface as never);
  assert.equal(tables.size, 0);
});
