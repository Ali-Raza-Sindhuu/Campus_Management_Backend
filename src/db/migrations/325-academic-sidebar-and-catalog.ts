import { DataTypes, QueryTypes, type Model, type ModelAttributes, type QueryInterface } from 'sequelize';

const id = { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true };
const ref = (model: string, allowNull = false, onDelete: 'RESTRICT' | 'SET NULL' = 'RESTRICT') => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, references: { model, key: 'id' }, onDelete, onUpdate: 'CASCADE' as const });
const actor = ref('users', true, 'SET NULL');
const timestamps = { created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } };

async function table(queryInterface: QueryInterface, name: string, definition: ModelAttributes<Model>, indexes: Array<Record<string, unknown>> = []): Promise<void> {
  if (await queryInterface.tableExists(name)) return;
  await queryInterface.createTable(name, definition);
  for (const index of indexes) await queryInterface.addIndex(name, index.fields as string[], index).catch(() => undefined);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await table(queryInterface, 'academic_specializations', {
    id, program_id: ref('programs'), code: { type: DataTypes.STRING(60), allowNull: false }, name: { type: DataTypes.STRING(180), allowNull: false },
    min_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 }, status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED'), allowNull: false, defaultValue: 'ACTIVE' }, ...timestamps,
  }, [{ fields: ['program_id', 'code'], unique: true, name: 'uq_academic_specialization_program_code' }, { fields: ['program_id', 'status'], name: 'idx_academic_specialization_program_status' }]);

  await table(queryInterface, 'academic_program_offerings', {
    id, program_id: ref('programs'), intake_semester_id: ref('semesters'), seats: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    application_open_date: { type: DataTypes.DATEONLY, allowNull: false }, application_close_date: { type: DataTypes.DATEONLY, allowNull: false }, fee_amount: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    mode: { type: DataTypes.ENUM('ON_CAMPUS', 'HYBRID', 'ONLINE'), allowNull: false, defaultValue: 'ON_CAMPUS' }, eligibility_text: { type: DataTypes.TEXT, allowNull: true },
    status: { type: DataTypes.ENUM('DRAFT', 'ACADEMIC_REVIEW', 'MARKETING_REVIEW', 'PUBLISHED', 'CLOSED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, ...timestamps,
  }, [{ fields: ['program_id', 'intake_semester_id'], unique: true, name: 'uq_academic_program_offering_intake' }, { fields: ['status', 'application_open_date', 'application_close_date'], name: 'idx_academic_program_offering_public' }]);

  await table(queryInterface, 'academic_catalog_pages', {
    id, target_type: { type: DataTypes.ENUM('PROGRAM', 'COURSE'), allowNull: false }, target_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, slug: { type: DataTypes.STRING(190), allowNull: false, unique: true },
    summary: { type: DataTypes.TEXT, allowNull: true }, description: { type: DataTypes.TEXT, allowNull: true }, highlights: { type: DataTypes.JSON, allowNull: true }, career_outcomes: { type: DataTypes.JSON, allowNull: true }, faqs: { type: DataTypes.JSON, allowNull: true }, banner_file_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, seo_title: { type: DataTypes.STRING(190), allowNull: true }, seo_description: { type: DataTypes.TEXT, allowNull: true }, is_short_course: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, ...timestamps,
  }, [{ fields: ['target_type', 'target_id'], unique: true, name: 'uq_academic_catalog_target' }]);

  await table(queryInterface, 'academic_publishing_events', {
    id, entity_type: { type: DataTypes.STRING(60), allowNull: false }, entity_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, from_status: { type: DataTypes.STRING(40), allowNull: true }, to_status: { type: DataTypes.STRING(40), allowNull: false }, actor_id: actor, note: { type: DataTypes.TEXT, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['entity_type', 'entity_id', 'created_at'], name: 'idx_academic_publishing_entity' }]);

  await table(queryInterface, 'academic_registration_windows', {
    id, term_id: ref('semesters'), program_id: ref('programs', true, 'SET NULL'), batch_id: ref('programme_cohorts', true, 'SET NULL'), opens_at: { type: DataTypes.DATE, allowNull: false }, closes_at: { type: DataTypes.DATE, allowNull: false }, add_drop_closes_at: { type: DataTypes.DATE, allowNull: false }, min_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 }, max_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, status: { type: DataTypes.ENUM('DRAFT', 'OPEN', 'CLOSED'), allowNull: false, defaultValue: 'DRAFT' }, ...timestamps,
  }, [{ fields: ['term_id', 'program_id', 'batch_id', 'status'], name: 'idx_academic_registration_window_scope' }]);

  await table(queryInterface, 'academic_add_drop_requests', {
    id, student_id: ref('users'), section_id: ref('course_offering_sections'), enrollment_id: ref('student_course_registrations', true, 'SET NULL'), action: { type: DataTypes.ENUM('ADD', 'DROP', 'WITHDRAW', 'SWAP'), allowNull: false }, reason: { type: DataTypes.TEXT, allowNull: true }, status: { type: DataTypes.ENUM('PENDING', 'ADVISOR_APPROVED', 'APPROVED', 'REJECTED', 'CANCELLED'), allowNull: false, defaultValue: 'PENDING' }, decided_by: actor, decided_at: { type: DataTypes.DATE, allowNull: true }, decision_note: { type: DataTypes.TEXT, allowNull: true }, ...timestamps,
  }, [{ fields: ['status', 'student_id'], name: 'idx_academic_add_drop_pending' }]);

  await table(queryInterface, 'academic_advisor_approvals', {
    id, student_id: ref('users'), section_id: ref('course_offering_sections'), request_id: ref('academic_add_drop_requests', true, 'SET NULL'), status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED'), allowNull: false, defaultValue: 'PENDING' }, decided_by: actor, decided_at: { type: DataTypes.DATE, allowNull: true }, note: { type: DataTypes.TEXT, allowNull: true }, ...timestamps,
  }, [{ fields: ['status', 'student_id'], name: 'idx_academic_advisor_approval_pending' }]);

  await table(queryInterface, 'academic_advisor_assignments', {
    id, student_id: ref('users', true, 'SET NULL'), batch_id: ref('programme_cohorts', true, 'SET NULL'), employee_id: ref('hr_employees'), active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, ...timestamps,
  }, [{ fields: ['student_id', 'active'], name: 'idx_academic_advisor_student_active' }, { fields: ['batch_id', 'active'], name: 'idx_academic_advisor_batch_active' }]);

  const permissions = [
    ...['faculty', 'department', 'program', 'specialization', 'course', 'curriculum', 'prerequisite', 'academic_year', 'term', 'offering', 'section', 'section_instructor', 'timetable', 'room', 'batch', 'registration_window', 'add_drop', 'advisor_approval', 'grading_scheme', 'result', 'result_approval', 'transcript', 'program_offering', 'catalog_page', 'publishing'].flatMap((key) => ['view', 'create', 'update', 'delete'].map((action) => [`academic.${key}.${action}`, `Academic ${key} ${action}`] as const)),
    ['academic.add_drop.approve', 'Approve academic add/drop requests'], ['academic.advisor_approval.decide', 'Decide advisor approvals'], ['academic.result_approval.approve', 'Approve academic results'], ['academic.result_approval.publish', 'Publish academic results'], ['academic.publishing.publish', 'Publish catalog offerings'], ['academic.curriculum.approve', 'Approve curricula'],
  ] as const;
  for (const [code, name] of permissions) {
    await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())', { replacements: { code, name }, type: QueryTypes.INSERT });
    await queryInterface.sequelize.query(`INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at) SELECT r.id, p.id, NOW(), NOW() FROM roles r JOIN system_permissions p ON p.code = :code WHERE r.name IN ('SUPER_ADMIN', 'ADMIN')`, { replacements: { code }, type: QueryTypes.INSERT });
  }
}

export async function down(): Promise<void> { /* Forward-only deployment migration. */ }
