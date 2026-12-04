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
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await addColumns(queryInterface, 'admission_offers', {
    offer_number: { type: DataTypes.STRING(60), allowNull: true },
    program_admission_session_id: fk('program_admission_sessions', true, 'RESTRICT'),
    merit_list_entry_id: fk('admission_merit_list_entries', true, 'SET NULL'),
    quota_code: { type: DataTypes.STRING(40), allowNull: true },
    valid_until: { type: DataTypes.DATE, allowNull: true },
    accepted_at: { type: DataTypes.DATE, allowNull: true },
    declined_reason: { type: DataTypes.TEXT, allowNull: true },
    seat_confirmation_fee_challan_id: fk('fee_challans', true, 'SET NULL'),
  });
  await queryInterface.changeColumn('admission_offers', 'status', {
    type: DataTypes.STRING(32),
    allowNull: false,
    defaultValue: 'ISSUED',
  });
  await queryInterface.changeColumn('admission_offers', 'decision_source', {
    type: DataTypes.STRING(32),
    allowNull: false,
    defaultValue: 'DIRECT_DECISION',
  });
  await sequelize.query(
    `UPDATE admission_offers offer
       JOIN admission_applications application ON application.id = offer.application_id
        SET offer.offer_number = COALESCE(offer.offer_number, CONCAT('LEGACY-OFR-', LPAD(offer.id, 12, '0'))),
            offer.program_admission_session_id = COALESCE(offer.program_admission_session_id, application.program_admission_session_id),
            offer.quota_code = COALESCE(offer.quota_code, application.admission_category, 'OPEN_MERIT'),
            offer.valid_until = COALESCE(offer.valid_until, offer.expires_at),
            offer.accepted_at = CASE
              WHEN offer.status = 'ACCEPTED' THEN COALESCE(offer.accepted_at, offer.responded_at)
              ELSE offer.accepted_at
            END
      WHERE offer.offer_number IS NULL
         OR offer.program_admission_session_id IS NULL
         OR offer.quota_code IS NULL
         OR offer.valid_until IS NULL`,
  );
  await addIndexIfMissing(queryInterface, 'admission_offers', ['offer_number'], 'uq_admission_offer_number', true);
  await addIndexIfMissing(queryInterface, 'admission_offers', ['merit_list_entry_id'], 'uq_admission_offer_merit_entry', true);
  await addIndexIfMissing(queryInterface, 'admission_offers', ['status', 'valid_until'], 'idx_admission_offer_expiry');
  await addIndexIfMissing(queryInterface, 'admission_offers', ['program_admission_session_id', 'quota_code', 'status'], 'idx_admission_offer_seat_count');

  if (!(await queryInterface.tableExists('admission_offer_sequences'))) {
    await queryInterface.createTable('admission_offer_sequences', {
      cycle_id: { ...fk('admission_sessions', false, 'CASCADE'), primaryKey: true },
      last_value: uint(false, 0),
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  if (!(await queryInterface.tableExists('admission_offer_letter_versions'))) {
    await queryInterface.createTable('admission_offer_letter_versions', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      offer_id: fk('admission_offers', false, 'CASCADE'),
      version: uint(false),
      letter_number: { type: DataTypes.STRING(80), allowNull: false, unique: true },
      template_version: { type: DataTypes.STRING(40), allowNull: false },
      letter_data: { type: DataTypes.JSON, allowNull: false },
      body_html: { type: DataTypes.TEXT('long'), allowNull: false },
      created_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(
    queryInterface,
    'admission_offer_letter_versions',
    ['offer_id', 'version'],
    'uq_admission_offer_letter_version',
    true,
  );
  await addIndexIfMissing(
    queryInterface,
    'admission_offer_letter_versions',
    ['offer_id', 'created_at'],
    'idx_admission_offer_letter_history',
  );

  await addColumns(queryInterface, 'admission_applications', {
    offer_stage: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'NOT_OFFERED' },
    offer_id: fk('admission_offers', true, 'SET NULL'),
  });
  await sequelize.query(
    `UPDATE admission_applications application
       JOIN admission_offers offer
         ON offer.id = (
           SELECT MAX(latest.id)
             FROM admission_offers latest
            WHERE latest.application_id = application.id
         )
        SET application.offer_id = offer.id,
            application.offer_stage = CASE offer.status
              WHEN 'ISSUED' THEN 'OFFERED'
              WHEN 'ACCEPTED' THEN 'CONFIRMED'
              WHEN 'ACCEPTED_PENDING_FEE' THEN 'ACCEPTED_PENDING_FEE'
              WHEN 'CONFIRMED' THEN 'CONFIRMED'
              WHEN 'DECLINED' THEN 'DECLINED'
              WHEN 'EXPIRED' THEN 'EXPIRED'
              WHEN 'WITHDRAWN' THEN 'WITHDRAWN'
              ELSE 'NOT_OFFERED'
            END`,
  );
  await addIndexIfMissing(
    queryInterface,
    'admission_applications',
    ['admission_session_id', 'offer_stage'],
    'idx_admission_application_offer_stage',
  );

  for (const action of ['view', 'generate', 'extend', 'withdraw']) {
    const code = `admission.offer.${action}`;
    const name = `Admission offer ${action}`;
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
  // Forward-only: offer and letter history are operational records.
}
