import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, uint } from '../migrationHelpers.js';

type IndexRow = { name: string };

async function addIndexIfMissing(
  queryInterface: QueryInterface,
  table: string,
  fields: string[],
  name: string,
  unique = false,
): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as IndexRow[];
  if (!indexes.some((index) => index.name === name)) {
    await queryInterface.addIndex(table, fields, { name, unique });
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  if (!(await queryInterface.tableExists('admission_seat_events'))) {
    await queryInterface.createTable('admission_seat_events', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      program_admission_session_id: fk('program_admission_sessions', false, 'RESTRICT'),
      quota_code: { type: DataTypes.STRING(40), allowNull: false },
      application_id: fk('admission_applications', true, 'SET NULL'),
      allocation_id: fk('admission_seat_allocations', true, 'SET NULL'),
      offer_id: fk('admission_offers', true, 'SET NULL'),
      event_type: {
        type: DataTypes.ENUM('OFFERED', 'CONFIRMED', 'RELEASED', 'PROMOTED', 'CONVERTED_TO_OPEN_MERIT'),
        allowNull: false,
      },
      seat_delta: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 0 },
      quantity: uint(false, 1),
      event_key: { type: DataTypes.STRING(180), allowNull: false, unique: true },
      caused_by_event_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      actor_id: fk('users', true, 'SET NULL'),
      metadata: { type: DataTypes.JSON, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
    await addIndexIfMissing(queryInterface, 'admission_seat_events', ['program_admission_session_id', 'quota_code', 'created_at'], 'idx_admission_seat_event_scope');
    await addIndexIfMissing(queryInterface, 'admission_seat_events', ['application_id', 'created_at'], 'idx_admission_seat_event_application');
    await addIndexIfMissing(queryInterface, 'admission_seat_events', ['caused_by_event_id', 'event_type'], 'idx_admission_seat_event_cause');
  }

  await sequelize.query(
    `INSERT IGNORE INTO admission_seat_events
       (program_admission_session_id, quota_code, application_id, allocation_id, offer_id, event_type, seat_delta, quantity, event_key, metadata, created_at)
     SELECT program_admission_session_id, quota_code, application_id, id, source_offer_id, 'OFFERED', 1, 1,
            CONCAT('legacy-allocation:', id, ':offered'),
            JSON_OBJECT('source', 'migration-360'),
            COALESCE(held_at, created_at)
       FROM admission_seat_allocations`,
  );
  await sequelize.query(
    `INSERT IGNORE INTO admission_seat_events
       (program_admission_session_id, quota_code, application_id, allocation_id, offer_id, event_type, seat_delta, quantity, event_key, metadata, created_at)
     SELECT program_admission_session_id, quota_code, application_id, id, source_offer_id, 'CONFIRMED', 0, 1,
            CONCAT('legacy-allocation:', id, ':confirmed'),
            JSON_OBJECT('source', 'migration-360'),
            confirmed_at
       FROM admission_seat_allocations
      WHERE confirmed_at IS NOT NULL`,
  );
  await sequelize.query(
    `INSERT IGNORE INTO admission_seat_events
       (program_admission_session_id, quota_code, application_id, allocation_id, offer_id, event_type, seat_delta, quantity, event_key, metadata, created_at)
     SELECT program_admission_session_id, quota_code, application_id, id, source_offer_id, 'RELEASED', -1, 1,
            CONCAT('legacy-allocation:', id, ':released'),
            JSON_OBJECT('source', 'migration-360', 'reason', release_reason),
            COALESCE(released_at, updated_at)
       FROM admission_seat_allocations
      WHERE status = 'RELEASED'`,
  );

  await queryInterface.changeColumn('admission_waitlist_entries', 'status', {
    type: DataTypes.ENUM('ACTIVE', 'PROMOTED', 'EXPIRED', 'REMOVED', 'SKIPPED'),
    allowNull: false,
    defaultValue: 'ACTIVE',
  });
  await addColumns(queryInterface, 'admission_waitlist_entries', {
    merit_run_id: fk('admission_merit_runs', true, 'SET NULL'),
    merit_list_entry_id: fk('admission_merit_list_entries', true, 'SET NULL'),
  });
  await addIndexIfMissing(
    queryInterface,
    'admission_waitlist_entries',
    ['merit_run_id', 'program_admission_session_id', 'quota_code', 'status'],
    'idx_waitlist_merit_run',
  );

  await addColumns(queryInterface, 'admission_letters', {
    event_key: { type: DataTypes.STRING(180), allowNull: true },
    offer_id: fk('admission_offers', true, 'SET NULL'),
    merit_list_entry_id: fk('admission_merit_list_entries', true, 'SET NULL'),
    letter_version: uint(false, 1),
  });
  await queryInterface.changeColumn('admission_letters', 'letter_type', {
    type: DataTypes.ENUM(
      'OFFER',
      'CONDITIONAL_OFFER',
      'ADMISSION_CONFIRMATION',
      'VISA_SUPPORT',
      'SCHOLARSHIP_AWARD',
      'FEE_ASSESSMENT',
      'WAITLIST',
      'REJECTION',
      'WITHDRAWAL_ACKNOWLEDGEMENT',
      'OFFER_CANCELLATION',
    ),
    allowNull: false,
  });
  await addIndexIfMissing(queryInterface, 'admission_letters', ['event_key'], 'uq_admission_letter_event_key', true);
  await addIndexIfMissing(queryInterface, 'admission_letters', ['offer_id', 'letter_type', 'letter_version'], 'uq_admission_offer_letter_type_version', true);
  await addIndexIfMissing(queryInterface, 'admission_letters', ['merit_list_entry_id', 'letter_type'], 'uq_merit_entry_letter_type', true);

  for (const code of [
    'admission.waitlist.view',
    'admission.waitlist.promote',
    'admission.waitlist.skip',
    'admission.seat_ledger.view',
    'admission.letter.view',
    'admission.letter.generate',
    'admission.letter.download',
    'admission.letter.revoke',
  ]) {
    const name = code.split('.').map((part) => part.replace(/^./, (character) => character.toUpperCase())).join(' ');
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
         FROM roles role
         JOIN system_permissions permission ON permission.code = :code
        WHERE role.name IN ('SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only: seat and letter histories are operational records.
}
