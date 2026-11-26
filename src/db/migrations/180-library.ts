import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { createTable, dropTables, fk, idColumn, money, str, timestamps, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'library_settings', {
    id: idColumn,
    member_type: { type: DataTypes.ENUM('STUDENT', 'STAFF'), allowNull: false, unique: true },
    loan_days: uint(false),
    max_loans: uint(false),
    max_renewals: uint(false),
    fine_per_day: money(),
    fine_cap: money(),
    overdue_block_days: uint(false),
    version: uint(false, 0),
    ...timestamps,
  });
  await createTable(queryInterface, 'library_categories', {
    id: idColumn,
    name: str(120, false),
    description: { type: DataTypes.TEXT, allowNull: true },
    version: uint(false, 0),
    ...timestamps,
  }, [{ fields: ['name'], name: 'uq_library_category_name', unique: true }]);
  await createTable(queryInterface, 'library_titles', {
    id: idColumn,
    isbn: str(20),
    title: str(240, false),
    authors: { type: DataTypes.JSON, allowNull: false },
    publisher: str(180),
    year: uint(),
    edition: str(80),
    language: str(80),
    category_id: fk('library_categories', true, 'SET NULL'),
    subjects: { type: DataTypes.JSON, allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    status: { type: DataTypes.ENUM('ACTIVE', 'INACTIVE'), allowNull: false, defaultValue: 'ACTIVE' },
    version: uint(false, 0),
    ...timestamps,
  }, [
    { fields: ['isbn'], name: 'idx_library_title_isbn' },
    { fields: ['title'], name: 'idx_library_title_name' },
    { fields: ['category_id', 'status'], name: 'idx_library_title_category_status' },
  ]);
  await createTable(queryInterface, 'library_members', {
    id: idColumn,
    member_type: { type: DataTypes.ENUM('STUDENT', 'STAFF'), allowNull: false },
    student_id: fk('users', true),
    hr_employee_id: fk('hr_employees', true),
    status: { type: DataTypes.ENUM('ACTIVE', 'SUSPENDED', 'WITHDRAWN'), allowNull: false, defaultValue: 'ACTIVE' },
    ...timestamps,
  }, [
    { fields: ['student_id'], name: 'uq_library_member_student', unique: true },
    { fields: ['hr_employee_id'], name: 'uq_library_member_employee', unique: true },
    { fields: ['member_type', 'status'], name: 'idx_library_member_type_status' },
  ]);
  await queryInterface.sequelize.query(
    "ALTER TABLE library_members ADD CONSTRAINT chk_library_member_identity CHECK ((member_type = 'STUDENT' AND student_id IS NOT NULL AND hr_employee_id IS NULL) OR (member_type = 'STAFF' AND hr_employee_id IS NOT NULL AND student_id IS NULL))",
    { type: QueryTypes.RAW },
  );
  await createTable(queryInterface, 'library_copies', {
    id: idColumn,
    barcode: { ...str(80, false), unique: true },
    title_id: fk('library_titles'),
    shelf_location: str(120),
    status: { type: DataTypes.ENUM('AVAILABLE', 'ISSUED', 'RESERVED', 'LOST', 'DAMAGED', 'WITHDRAWN'), allowNull: false, defaultValue: 'AVAILABLE' },
    held_for_reservation_id: uint(),
    version: uint(false, 0),
    ...timestamps,
  }, [
    { fields: ['title_id', 'status'], name: 'idx_library_copy_title_status' },
    { fields: ['held_for_reservation_id'], name: 'idx_library_copy_hold' },
  ]);
  await createTable(queryInterface, 'library_loans', {
    id: idColumn,
    copy_id: fk('library_copies'),
    member_id: fk('library_members'),
    issued_at: { type: DataTypes.DATE, allowNull: false },
    due_at: { type: DataTypes.DATE, allowNull: false },
    returned_at: { type: DataTypes.DATE, allowNull: true },
    renew_count: uint(false, 0),
    status: { type: DataTypes.ENUM('ACTIVE', 'RETURNED', 'LOST'), allowNull: false, defaultValue: 'ACTIVE' },
    fine_amount: money(false, 0),
    active_key: uint(),
    version: uint(false, 0),
    ...timestamps,
  }, [
    { fields: ['active_key'], name: 'uq_library_active_copy', unique: true },
    { fields: ['member_id', 'status', 'due_at'], name: 'idx_library_loan_member_status_due' },
  ]);
  await createTable(queryInterface, 'library_reservations', {
    id: idColumn,
    title_id: fk('library_titles'),
    member_id: fk('library_members'),
    status: { type: DataTypes.ENUM('QUEUED', 'HOLD', 'FULFILLED', 'CANCELLED', 'EXPIRED'), allowNull: false, defaultValue: 'QUEUED' },
    queue_position: uint(false),
    notified_at: { type: DataTypes.DATE, allowNull: true },
    expires_at: { type: DataTypes.DATE, allowNull: true },
    ...timestamps,
  }, [
    { fields: ['title_id', 'status', 'queue_position'], name: 'idx_library_reservation_queue' },
    { fields: ['member_id', 'status'], name: 'idx_library_reservation_member_status' },
  ]);
  await queryInterface.addConstraint('library_copies', {
    fields: ['held_for_reservation_id'],
    type: 'foreign key',
    name: 'fk_library_copy_held_reservation',
    references: { table: 'library_reservations', field: 'id' },
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  });
  await createTable(queryInterface, 'library_fines', {
    id: idColumn,
    loan_id: fk('library_loans'),
    member_id: fk('library_members'),
    amount: money(),
    reason: str(120, false),
    status: { type: DataTypes.ENUM('UNPAID', 'POSTED', 'PAID', 'WAIVED'), allowNull: false, defaultValue: 'UNPAID' },
    ledger_entry_id: uint(),
    accrual_date: { type: DataTypes.DATEONLY, allowNull: true },
    ...timestamps,
  }, [
    { fields: ['loan_id', 'accrual_date'], name: 'uq_library_fine_loan_day', unique: true },
    { fields: ['member_id', 'status'], name: 'idx_library_fine_member_status' },
  ]);
  await createTable(queryInterface, 'course_reading_list', {
    id: idColumn,
    course_id: fk('courses'),
    title_id: fk('library_titles'),
    requirement_type: { type: DataTypes.ENUM('REQUIRED', 'RECOMMENDED'), allowNull: false },
    ...timestamps,
  }, [{ fields: ['course_id', 'title_id'], name: 'uq_course_reading_list_title', unique: true }]);

  const permissions = [
    ['library.manage', 'Manage library catalogue, circulation and settings'],
    ['library.read', 'Read library reports and clearance'],
  ] as const;
  for (const [code, name] of permissions) {
    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('ADMIN', 'LIBRARIAN')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['course_reading_list', 'library_fines', 'library_reservations', 'library_loans', 'library_copies', 'library_members', 'library_titles', 'library_categories', 'library_settings']);
}
