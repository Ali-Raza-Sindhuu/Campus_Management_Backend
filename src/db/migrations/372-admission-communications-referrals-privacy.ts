import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, fk, idColumn, json, str, text, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;
  await createTable(queryInterface, 'admission_communication_templates', {
    id: idColumn,
    code: str(80, false),
    channel: { type: DataTypes.ENUM('EMAIL', 'SMS', 'WHATSAPP'), allowNull: false },
    language: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'en' },
    version: uint(false),
    subject: str(180),
    body: text(false),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['code', 'channel', 'language', 'version'], unique: true, name: 'uq_admission_comm_template_version' }]);
  await createTable(queryInterface, 'admission_communication_rules', {
    id: idColumn,
    cycle_id: fk('admission_sessions', true, 'CASCADE'),
    event_type: str(80, false),
    channel: { type: DataTypes.ENUM('EMAIL', 'SMS', 'WHATSAPP'), allowNull: false },
    template_id: fk('admission_communication_templates', false, 'RESTRICT'),
    delay_minutes: uint(false, 0),
    essential: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    quiet_hours_start: str(5),
    quiet_hours_end: str(5),
    time_zone: { type: DataTypes.STRING(80), allowNull: false, defaultValue: 'UTC' },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['event_type', 'cycle_id', 'channel', 'is_active'], name: 'idx_admission_comm_rules_event' }]);
  await createTable(queryInterface, 'admission_communication_deliveries', {
    id: idColumn,
    event_key: { ...str(190, false), unique: true },
    rule_id: fk('admission_communication_rules', true, 'SET NULL'),
    cycle_id: fk('admission_sessions', true, 'SET NULL'),
    application_id: fk('admission_applications', true, 'SET NULL'),
    channel: { type: DataTypes.ENUM('EMAIL', 'SMS', 'WHATSAPP'), allowNull: false },
    recipient: str(190, false),
    subject: str(180),
    body: text(false),
    status: { type: DataTypes.ENUM('SCHEDULED', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED'), allowNull: false, defaultValue: 'SCHEDULED' },
    provider_reference: str(190),
    failure_reason: str(1000),
    attempts: uint(false, 0),
    next_attempt_at: { type: DataTypes.DATE, allowNull: false },
    sent_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['status', 'next_attempt_at'], name: 'idx_admission_comm_delivery_queue' },
    { fields: ['cycle_id', 'created_at'], name: 'idx_admission_comm_delivery_cycle' },
  ]);
  await createTable(queryInterface, 'admission_bulk_messages', {
    id: idColumn,
    cycle_id: fk('admission_sessions', true, 'SET NULL'),
    template_id: fk('admission_communication_templates', false, 'RESTRICT'),
    segment: json(false),
    recipient_application_ids: json(false),
    preview_count: uint(false),
    status: { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'QUEUED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' },
    requested_by: fk('users', false, 'RESTRICT'),
    approved_by: fk('users', true, 'SET NULL'),
    decision_note: text(true),
    approved_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['status', 'created_at'], name: 'idx_admission_bulk_status' }]);
  await createTable(queryInterface, 'admission_referral_partners', {
    id: idColumn,
    code: { ...str(40, false), unique: true },
    name: str(180, false),
    type: { type: DataTypes.ENUM('SCHOOL', 'AGENT', 'CAMPAIGN', 'ALUMNI', 'OTHER'), allowNull: false },
    contact_email: str(190),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['is_active', 'type'], name: 'idx_admission_referral_partner_active' }]);
  await addColumns(queryInterface, 'admission_inquiries', {
    referral_partner_id: fk('admission_referral_partners', true, 'SET NULL'),
  });
  await addColumns(queryInterface, 'admission_applications', {
    referral_partner_id: fk('admission_referral_partners', true, 'SET NULL'),
  });
  await createTable(queryInterface, 'admission_appointment_slots', {
    id: idColumn,
    cycle_id: fk('admission_sessions', true, 'SET NULL'),
    counselor_employee_id: fk('hr_employees', false, 'RESTRICT'),
    appointment_type: { type: DataTypes.ENUM('COUNSELING', 'CAMPUS_VISIT'), allowNull: false },
    starts_at: { type: DataTypes.DATE, allowNull: false },
    ends_at: { type: DataTypes.DATE, allowNull: false },
    capacity: uint(false),
    location: str(180),
    status: { type: DataTypes.ENUM('OPEN', 'CLOSED'), allowNull: false, defaultValue: 'OPEN' },
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['status', 'starts_at'], name: 'idx_admission_appointment_slots_open' },
    { fields: ['counselor_employee_id', 'starts_at', 'ends_at'], name: 'idx_admission_appointment_slots_counselor' },
  ]);
  await createTable(queryInterface, 'admission_appointment_bookings', {
    id: idColumn,
    slot_id: fk('admission_appointment_slots', false, 'RESTRICT'),
    admission_account_id: fk('admission_accounts', true, 'SET NULL'),
    lead_id: fk('admission_inquiries', true, 'SET NULL'),
    application_id: fk('admission_applications', true, 'SET NULL'),
    contact_name: str(180, false),
    contact_email: str(190, false),
    contact_phone: str(40),
    status: { type: DataTypes.ENUM('BOOKED', 'CANCELLED', 'ATTENDED', 'NO_SHOW'), allowNull: false, defaultValue: 'BOOKED' },
    outcome: str(120),
    notes: text(true),
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['slot_id', 'status'], name: 'idx_admission_appointment_bookings_slot' },
    { fields: ['admission_account_id', 'status'], name: 'idx_admission_appointment_bookings_applicant' },
  ]);
  await createTable(queryInterface, 'admission_consent_records', {
    id: idColumn,
    admission_account_id: fk('admission_accounts', true, 'SET NULL'),
    application_id: fk('admission_applications', true, 'SET NULL'),
    lead_id: fk('admission_inquiries', true, 'SET NULL'),
    purpose: str(80, false),
    text_version: str(40, false),
    consented: { type: DataTypes.BOOLEAN, allowNull: false },
    channel: str(40, false),
    captured_at: { type: DataTypes.DATE, allowNull: false },
    metadata: json(true),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [
    { fields: ['admission_account_id', 'purpose', 'captured_at'], name: 'idx_admission_consent_account' },
    { fields: ['lead_id', 'purpose'], name: 'idx_admission_consent_lead' },
  ]);
  await createTable(queryInterface, 'admission_retention_rules', {
    id: idColumn,
    applicant_status: { type: DataTypes.ENUM('REJECTED', 'WITHDRAWN'), allowNull: false, unique: true },
    retention_days: uint(false),
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    updated_by: fk('users', true, 'SET NULL'),
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await createTable(queryInterface, 'admission_privacy_requests', {
    id: idColumn,
    admission_account_id: fk('admission_accounts', false, 'CASCADE'),
    request_type: { type: DataTypes.ENUM('EXPORT', 'DELETE'), allowNull: false },
    status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'), allowNull: false, defaultValue: 'PENDING' },
    requested_at: { type: DataTypes.DATE, allowNull: false },
    decided_by: fk('users', true, 'SET NULL'),
    decided_at: { type: DataTypes.DATE, allowNull: true },
    decision_note: text(true),
    completed_at: { type: DataTypes.DATE, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['status', 'requested_at'], name: 'idx_admission_privacy_requests_status' }]);

  const permissions = [
    ['admission.communication.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.communication.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.communication.bulk_approve', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.partner.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.partner.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.appointment.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.appointment.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.appointment.book', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER']],
    ['admission.privacy.manage', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.privacy.view', ['SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER']],
    ['admission.retention.manage', ['SUPER_ADMIN', 'ADMIN']],
  ] as const;
  for (const [code, roles] of permissions) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,NULL,NOW(),NOW())',
      { replacements: { code } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at)
       SELECT role.id,permission.id,NOW(),NOW()
         FROM roles role JOIN system_permissions permission ON permission.code=:code
        WHERE role.name IN (:roles)`,
      { replacements: { code, roles: [...roles] } },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'admission_privacy_requests',
    'admission_retention_rules',
    'admission_consent_records',
    'admission_appointment_bookings',
    'admission_appointment_slots',
    'admission_referral_partners',
    'admission_bulk_messages',
    'admission_communication_deliveries',
    'admission_communication_rules',
    'admission_communication_templates',
  ]);
  await dropColumns(queryInterface, 'admission_applications', ['referral_partner_id']);
  await dropColumns(queryInterface, 'admission_inquiries', ['referral_partner_id']);
}
