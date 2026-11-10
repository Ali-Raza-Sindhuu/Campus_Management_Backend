import type { QueryInterface } from 'sequelize';
import { actor, createTable, dateTime, date, dropTables, enumOf, fk, idColumn, bool, percent, str, timestamps, uint, json } from '../migrationHelpers.js';
import { DataTypes } from 'sequelize';

/**
 * Seat management: reserved quotas per programme offering, seat allocations (held when an offer is
 * issued, confirmed at enrollment, released on decline/expiry/withdrawal) and a ranked waitlist.
 * OPEN_MERIT is the implicit remainder: total seats minus the seats reserved for other quotas.
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'program_seat_quotas', {
    id: idColumn, program_admission_session_id: fk('program_admission_sessions', false, 'CASCADE'), quota_code: str(40, false), name: str(120, false), seats: uint(false),
    applicant_types: json(), minimum_percentage_override: percent(true), requires_verification: bool(true),
    unused_seats_policy: enumOf(['RELEASE_TO_OPEN', 'LAPSE'], false, 'RELEASE_TO_OPEN'), release_unused_from: date(), ...timestamps,
  }, [{ fields: ['program_admission_session_id', 'quota_code'], name: 'uq_seat_quota_offering_code', unique: true }]);

  await createTable(queryInterface, 'admission_seat_allocations', {
    id: idColumn, application_id: { ...fk('admission_applications', false, 'CASCADE'), unique: true }, program_admission_session_id: fk('program_admission_sessions', false, 'CASCADE'), quota_code: str(40, false, 'OPEN_MERIT'),
    status: enumOf(['HELD', 'CONFIRMED', 'RELEASED'], false, 'HELD'), source_offer_id: fk('admission_offers', true, 'SET NULL'), held_at: dateTime(false), confirmed_at: dateTime(), released_at: dateTime(),
    release_reason: enumOf(['DECLINED', 'EXPIRED', 'WITHDRAWN', 'REJECTED', 'CANCELLED', 'REPLACED', 'OTHER'], true), ...timestamps,
  }, [{ fields: ['program_admission_session_id', 'quota_code', 'status'], name: 'idx_seat_allocation_usage' }]);

  await createTable(queryInterface, 'admission_waitlist_entries', {
    id: idColumn, application_id: { ...fk('admission_applications', false, 'CASCADE'), unique: true }, program_admission_session_id: fk('program_admission_sessions', false, 'CASCADE'), quota_code: str(40, false, 'OPEN_MERIT'),
    rank_position: uint(false), merit_score: { type: DataTypes.DECIMAL(7, 3), allowNull: true }, status: enumOf(['ACTIVE', 'PROMOTED', 'EXPIRED', 'REMOVED'], false, 'ACTIVE'),
    added_by: actor(), promoted_offer_id: fk('admission_offers', true, 'SET NULL'), remarks: str(500), ...timestamps,
  }, [{ fields: ['program_admission_session_id', 'quota_code', 'status', 'rank_position'], name: 'idx_waitlist_queue' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['admission_waitlist_entries', 'admission_seat_allocations', 'program_seat_quotas']);
}
