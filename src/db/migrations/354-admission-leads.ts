import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, str } from '../migrationHelpers.js';

type IndexRow = { name: string };

async function addIndexIfMissing(queryInterface: QueryInterface, table: string, fields: string[], name: string, unique = false): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as IndexRow[];
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;
  await addColumns(queryInterface, 'admission_inquiries', {
    lead_source: str(40),
    utm_source: str(120),
    utm_medium: str(120),
    utm_campaign: str(120),
    utm_term: str(120),
    utm_content: str(120),
    consent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    lead_status: str(40, false, 'NEW'),
    lost_reason: str(120),
    applicant_id: fk('admission_applicants', true, 'SET NULL'),
    first_response_at: { type: DataTypes.DATE, allowNull: true },
    assigned_to: fk('users', true, 'SET NULL'),
  });
  await sequelize.query("UPDATE admission_inquiries SET lead_source = CASE source WHEN 'WALK_IN' THEN 'WALK_IN' WHEN 'SOCIAL_MEDIA' THEN 'SOCIAL' WHEN 'REFERRAL' THEN 'REFERRAL' WHEN 'PHONE' THEN 'CALL' WHEN 'EMAIL' THEN 'WEBSITE' WHEN 'EDUCATION_FAIR' THEN 'CAMPAIGN' WHEN 'AGENT' THEN 'REFERRAL' ELSE 'WEBSITE' END, lead_status = CASE status WHEN 'FOLLOW_UP' THEN 'INTERESTED' WHEN 'CONVERTED' THEN 'CONVERTED' ELSE UPPER(status) END WHERE lead_status IS NULL OR lead_status = 'NEW'", { type: QueryTypes.UPDATE });
  await addIndexIfMissing(queryInterface, 'admission_inquiries', ['email', 'admission_session_id'], 'idx_admission_lead_email_cycle');
  await addIndexIfMissing(queryInterface, 'admission_inquiries', ['phone', 'admission_session_id'], 'idx_admission_lead_phone_cycle');
  await addIndexIfMissing(queryInterface, 'admission_inquiries', ['lead_status', 'next_follow_up_at'], 'idx_admission_lead_pipeline');
  await addIndexIfMissing(queryInterface, 'admission_inquiries', ['assigned_to'], 'idx_admission_lead_assigned');

  if (!(await queryInterface.tableExists('admission_lead_activities'))) {
    await queryInterface.createTable('admission_lead_activities', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      lead_id: fk('admission_inquiries', false, 'CASCADE'),
      activity_type: str(40, false),
      note: DataTypes.TEXT,
      previous_status: str(40),
      new_status: str(40),
      actor_id: fk('users', true, 'SET NULL'),
      occurred_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_lead_activities', ['lead_id', 'occurred_at'], 'idx_admission_lead_activity');

  await sequelize.query(
    "INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES ('admission.lead.view','Admission lead view',NULL,NOW(),NOW()),('admission.lead.create','Admission lead create',NULL,NOW(),NOW()),('admission.lead.update','Admission lead update',NULL,NOW(),NOW()),('admission.lead.assign','Admission lead assign',NULL,NOW(),NOW()),('admission.lead.activity','Admission lead activity',NULL,NOW(),NOW()),('admission.lead.convert','Admission lead convert',NULL,NOW(),NOW()),('admission.lead.export','Admission lead export',NULL,NOW(),NOW())",
    { type: QueryTypes.INSERT },
  );
  await sequelize.query(
    `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
     SELECT role.id, permission.id, NOW(), NOW()
     FROM roles role JOIN system_permissions permission
       ON permission.code LIKE 'admission.lead.%'
     WHERE role.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`,
    { type: QueryTypes.INSERT },
  );

  await queryInterface.changeColumn('admission_applicants', 'national_id_number', {
    type: DataTypes.STRING(30),
    allowNull: true,
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('admission_lead_activities').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'lead_source').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'utm_source').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'utm_medium').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'utm_campaign').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'utm_term').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'utm_content').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'consent').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'lead_status').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'lost_reason').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'applicant_id').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'first_response_at').catch(() => undefined);
  await queryInterface.removeColumn('admission_inquiries', 'assigned_to').catch(() => undefined);
}
