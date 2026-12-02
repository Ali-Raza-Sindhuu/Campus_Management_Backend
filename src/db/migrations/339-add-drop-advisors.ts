import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, text } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;

  await addColumns(queryInterface, 'academic_add_drop_requests', {
    term_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'semesters', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    swap_from_section_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'course_offering_sections', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    advisor_employee_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'hr_employees', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    no_advisor: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    advisor_decided_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    advisor_decided_at: { type: DataTypes.DATE, allowNull: true },
    advisor_decision_note: text(),
    admin_decided_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    admin_decided_at: { type: DataTypes.DATE, allowNull: true },
  });

  await sequelize.query(`
    UPDATE academic_add_drop_requests r
    JOIN student_course_registrations scr ON scr.id = r.enrollment_id
    SET r.term_id = scr.semester_id
    WHERE r.term_id IS NULL
  `, { type: QueryTypes.UPDATE });

  await addColumns(queryInterface, 'academic_advisor_assignments', {
    effective_from: { type: DataTypes.DATEONLY, allowNull: true },
    effective_to: { type: DataTypes.DATEONLY, allowNull: true },
  });

  await queryInterface.changeColumn('academic_add_drop_requests', 'status', {
    type: DataTypes.ENUM('PENDING_ADVISOR', 'ADVISOR_APPROVED', 'APPROVED', 'REJECTED', 'CANCELLED'),
    allowNull: false,
    defaultValue: 'PENDING_ADVISOR',
  });
  await sequelize.query("UPDATE academic_add_drop_requests SET status = 'PENDING_ADVISOR' WHERE status = 'PENDING'", {
    type: QueryTypes.UPDATE,
  });

  const requestIndexes = await queryInterface.showIndex('academic_add_drop_requests');
  if (!Array.isArray(requestIndexes) || !requestIndexes.some((index: { name?: string }) => index.name === 'idx_add_drop_request_term_status')) {
    await queryInterface.addIndex('academic_add_drop_requests', ['term_id', 'status', 'student_id'], {
      name: 'idx_add_drop_request_term_status',
    });
  }
  const approvalIndexes = await queryInterface.showIndex('academic_advisor_assignments');
  if (!Array.isArray(approvalIndexes) || !approvalIndexes.some((index: { name?: string }) => index.name === 'idx_advisor_assignment_student_active')) {
    await queryInterface.addIndex('academic_advisor_assignments', ['student_id', 'active', 'effective_from', 'effective_to'], {
      name: 'idx_advisor_assignment_student_active',
    });
  }
  if (!Array.isArray(approvalIndexes) || !approvalIndexes.some((index: { name?: string }) => index.name === 'idx_advisor_assignment_batch_active')) {
    await queryInterface.addIndex('academic_advisor_assignments', ['batch_id', 'active', 'effective_from', 'effective_to'], {
      name: 'idx_advisor_assignment_batch_active',
    });
  }

  for (const [code, name] of [
    ['academic.add_drop.view', 'View add/drop requests'],
    ['academic.add_drop.create', 'Create add/drop requests'],
    ['academic.add_drop.update', 'Update add/drop requests'],
    ['academic.add_drop.delete', 'Delete add/drop requests'],
    ['academic.add_drop.approve', 'Approve add/drop requests'],
    ['academic.advisor_approval.view', 'View advisor approvals'],
    ['academic.advisor_approval.decide', 'Decide advisor approvals'],
    ['academic.advisor_approval.view_all', 'View all advisor approvals'],
    ['academic.advisor_assignment.view', 'View advisor assignments'],
    ['academic.advisor_assignment.create', 'Create advisor assignments'],
    ['academic.advisor_assignment.update', 'Update advisor assignments'],
    ['academic.advisor_assignment.delete', 'Delete advisor assignments'],
  ] as const) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN','ADMIN','ACADEMIC_MANAGER','ACADEMIC_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only deployment migration.
}
