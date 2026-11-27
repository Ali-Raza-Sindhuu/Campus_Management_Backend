import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, enumOf, fk, idColumn, str, timestamps, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'student_profiles', { version: uint(false, 0) });
  await addColumns(queryInterface, 'student_guardians', { version: uint(false, 0) });

  await createTable(queryInterface, 'student_statuses', {
    id: idColumn,
    student_user_id: { ...fk('users'), unique: true },
    status: enumOf(['ACTIVE', 'FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED'], false, 'ACTIVE'),
    reason: { type: DataTypes.TEXT, allowNull: true },
    version: uint(false, 0),
    changed_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['status'], name: 'idx_student_statuses_status' }]);
  await createTable(queryInterface, 'student_status_history', {
    id: idColumn,
    student_user_id: fk('users'),
    previous_status: enumOf(['ACTIVE', 'FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED']),
    new_status: enumOf(['ACTIVE', 'FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED'], false),
    reason: { type: DataTypes.TEXT, allowNull: false },
    changed_by: fk('users', true, 'SET NULL'),
    changed_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['student_user_id', 'changed_at'], name: 'idx_student_status_history' }]);
  await createTable(queryInterface, 'student_emergency_contacts', {
    id: idColumn,
    student_user_id: fk('users'),
    name: str(150, false),
    relationship: str(60, false),
    phone: str(30, false),
    email: str(190),
    address: { type: DataTypes.TEXT, allowNull: true },
    is_primary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    version: uint(false, 0),
    ...timestamps,
  }, [{ fields: ['student_user_id', 'is_primary'], name: 'idx_student_emergency_primary' }]);
  await createTable(queryInterface, 'student_documents', {
    id: idColumn,
    student_user_id: fk('users'),
    document_type: str(80, false),
    storage_key: { ...str(120, false), unique: true },
    original_name: str(255, false),
    mime_type: str(100, false),
    size_bytes: uint(false),
    version: uint(false, 0),
    uploaded_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['student_user_id', 'document_type'], name: 'idx_student_documents_owner_type' }]);
  await createTable(queryInterface, 'student_discipline_cases', {
    id: idColumn,
    student_user_id: fk('users'),
    incident_date: { type: DataTypes.DATEONLY, allowNull: false },
    category: str(100, false),
    description: { type: DataTypes.TEXT, allowNull: false },
    action_taken: { type: DataTypes.TEXT, allowNull: true },
    status: enumOf(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'CLOSED'], false, 'OPEN'),
    decided_by: fk('users', true, 'SET NULL'),
    version: uint(false, 0),
    ...timestamps,
  }, [{ fields: ['student_user_id', 'status'], name: 'idx_student_discipline_status' }]);
  await createTable(queryInterface, 'student_cohort_history', {
    id: idColumn,
    student_user_id: fk('users'),
    previous_cohort_id: fk('programme_cohorts', true, 'SET NULL'),
    new_cohort_id: fk('programme_cohorts'),
    previous_section_id: fk('programme_cohort_sections', true, 'SET NULL'),
    new_section_id: fk('programme_cohort_sections', true, 'SET NULL'),
    reason: { type: DataTypes.TEXT, allowNull: false },
    changed_by: fk('users', true, 'SET NULL'),
    changed_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['student_user_id', 'changed_at'], name: 'idx_student_cohort_history' }]);
  await createTable(queryInterface, 'student_activation_tokens', {
    id: idColumn,
    student_user_id: fk('users'),
    token_hash: { ...str(64, false), unique: true },
    expires_at: { type: DataTypes.DATE, allowNull: false },
    used_at: { type: DataTypes.DATE, allowNull: true },
    created_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['student_user_id', 'used_at'], name: 'idx_student_activation_owner' }]);

  await queryInterface.sequelize.query(
    `INSERT INTO student_statuses (student_user_id, status, reason, version, created_at, updated_at)
     SELECT r.student_user_id,
       CASE r.status WHEN 'WITHDRAWN' THEN 'WITHDRAWN' WHEN 'DEFERRED' THEN 'ON_LEAVE' ELSE 'ACTIVE' END,
       'Initial status migrated from student admission record', 0, NOW(), NOW()
     FROM student_admission_records r
     WHERE NOT EXISTS (SELECT 1 FROM student_statuses s WHERE s.student_user_id = r.student_user_id)`,
  );
  await queryInterface.sequelize.query(
    `INSERT INTO student_status_history (student_user_id, previous_status, new_status, reason, changed_at)
     SELECT s.student_user_id, NULL, s.status, s.reason, s.created_at FROM student_statuses s
     WHERE NOT EXISTS (SELECT 1 FROM student_status_history h WHERE h.student_user_id = s.student_user_id)`,
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'student_activation_tokens',
    'student_cohort_history',
    'student_discipline_cases',
    'student_documents',
    'student_emergency_contacts',
    'student_status_history',
    'student_statuses',
  ]);
  await dropColumns(queryInterface, 'student_guardians', ['version']);
  await dropColumns(queryInterface, 'student_profiles', ['version']);
}
