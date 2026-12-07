import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { createTable, fk, idColumn, timestamps, enumOf, text, bool } from '../migrationHelpers.js';

const permissions = ['sis.hold.view', 'sis.hold.place', 'sis.hold.lift', 'sis.hold.override', 'sis.hold.manage_types'];
const types = [
  ['FINANCE', 'Finance', 1, 0, 0, 1, 1, 'FINANCE_OFFICER'],
  ['LIBRARY', 'Library', 1, 0, 0, 1, 0, 'LIBRARY_OFFICER'],
  ['DISCIPLINE', 'Discipline', 1, 1, 1, 0, 0, 'DISCIPLINE_OFFICER'],
  ['DOCUMENT', 'Document', 0, 0, 0, 1, 1, 'REGISTRAR'],
  ['HOSTEL', 'Hostel', 0, 0, 0, 1, 0, 'HOSTEL_OFFICER'],
  ['EXAM', 'Examination', 0, 1, 1, 0, 0, 'EXAM_CONTROLLER'],
  ['ACADEMIC', 'Academic', 1, 1, 0, 0, 1, 'ACADEMIC_OFFICER'],
  ['ADMINISTRATIVE', 'Administrative', 1, 1, 1, 1, 1, 'REGISTRAR'],
  ['HEALTH', 'Health', 0, 0, 0, 1, 0, 'MEDICAL_OFFICER'],
  ['REGISTRAR', 'Registrar', 1, 1, 1, 1, 1, 'REGISTRAR'],
];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'sis_hold_types', {
    id: idColumn,
    code: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    name: { type: DataTypes.STRING(100), allowNull: false },
    blocks_registration: bool(false), blocks_results: bool(false), blocks_transcript: bool(false), blocks_clearance: bool(false), blocks_enrollment: bool(false),
    owner_role: { type: DataTypes.STRING(80), allowNull: false },
    status: enumOf(['ACTIVE', 'INACTIVE'], false, 'ACTIVE'),
    ...timestamps,
  }, [{ fields: ['status', 'code'], name: 'idx_sis_hold_type_status' }]);
  await createTable(queryInterface, 'sis_holds', {
    id: idColumn,
    student_user_id: fk('users'),
    hold_type_id: fk('sis_hold_types'),
    source_module: { type: DataTypes.STRING(80), allowNull: false },
    source_reference: { type: DataTypes.STRING(190), allowNull: false, defaultValue: '' },
    reason: text(false),
    effects: { type: DataTypes.JSON, allowNull: false },
    placed_by: fk('users', false, 'RESTRICT'),
    placed_at: { type: DataTypes.DATE, allowNull: false },
    expires_at: { type: DataTypes.DATE, allowNull: true },
    status: enumOf(['ACTIVE', 'LIFTED', 'EXPIRED'], false, 'ACTIVE'),
    lifted_by: fk('users', true, 'SET NULL'),
    lift_reason: text(true),
    lifted_at: { type: DataTypes.DATE, allowNull: true },
    ...timestamps,
  }, [
    { fields: ['student_user_id', 'hold_type_id', 'source_module', 'source_reference'], name: 'uq_sis_hold_source', unique: true },
    { fields: ['student_user_id', 'status'], name: 'idx_sis_hold_student_status' },
    { fields: ['hold_type_id', 'status'], name: 'idx_sis_hold_type_status' },
    { fields: ['expires_at', 'status'], name: 'idx_sis_hold_expiry' },
  ]);
  for (const code of permissions) await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:code,:description,NOW(),NOW())', { replacements: { code, description: `Student hold permission ${code}` }, type: QueryTypes.INSERT });
  await queryInterface.sequelize.query("INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('SUPER_ADMIN','ADMIN') AND p.code IN ('sis.hold.view','sis.hold.place','sis.hold.lift','sis.hold.override','sis.hold.manage_types')", { type: QueryTypes.INSERT });
  for (const [code, name, registration, results, transcript, clearance, enrollment, ownerRole] of types) await queryInterface.sequelize.query('INSERT IGNORE INTO sis_hold_types (code,name,blocks_registration,blocks_results,blocks_transcript,blocks_clearance,blocks_enrollment,owner_role,status,created_at,updated_at) VALUES (:code,:name,:registration,:results,:transcript,:clearance,:enrollment,:ownerRole,\'ACTIVE\',NOW(),NOW())', { replacements: { code, name, registration, results, transcript, clearance, enrollment, ownerRole }, type: QueryTypes.INSERT });
}
export async function down(): Promise<void> { /* forward-only */ }
