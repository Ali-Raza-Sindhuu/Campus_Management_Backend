import { DataTypes, type QueryInterface } from 'sequelize';

const actor = { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' };
const app = { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' };

export async function up(query: QueryInterface): Promise<void> {
  await query.createTable('admission_tests', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    program_admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'program_admission_sessions', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    title: { type: DataTypes.STRING(180), allowNull: false }, scheduled_at: { type: DataTypes.DATE, allowNull: false }, venue: { type: DataTypes.STRING(255), allowNull: true }, instructions: { type: DataTypes.TEXT, allowNull: true }, maximum_score: { type: DataTypes.DECIMAL(7, 2), allowNull: false }, status: { type: DataTypes.ENUM('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'), allowNull: false, defaultValue: 'SCHEDULED' }, created_by: actor, updated_by: actor, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('admission_tests', ['program_admission_session_id', 'status'], { name: 'idx_admission_test_offering_status' });
  await query.createTable('admission_test_candidates', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_tests', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, application_id: app,
    attendance_status: { type: DataTypes.ENUM('NOT_RECORDED', 'PRESENT', 'ABSENT', 'EXCUSED'), allowNull: false, defaultValue: 'NOT_RECORDED' }, score: { type: DataTypes.DECIMAL(7, 2), allowNull: true }, score_entered_by: actor, score_entered_at: { type: DataTypes.DATE, allowNull: true }, created_by: actor, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('admission_test_candidates', ['test_id', 'application_id'], { unique: true, name: 'uq_test_candidate_application' });
  await query.addIndex('admission_test_candidates', ['test_id', 'attendance_status'], { name: 'idx_test_candidate_attendance' });
  await query.createTable('admission_merit_score_history', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, candidate_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_candidates', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, previous_score: { type: DataTypes.DECIMAL(7, 2), allowNull: true }, new_score: { type: DataTypes.DECIMAL(7, 2), allowNull: false }, changed_by: actor, changed_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('admission_merit_score_history', ['candidate_id', 'changed_at'], { name: 'idx_merit_score_history' });
  await query.createTable('admission_merit_lists', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, references: { model: 'admission_tests', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, status: { type: DataTypes.ENUM('DRAFT', 'APPROVED'), allowNull: false, defaultValue: 'DRAFT' }, generated_at: { type: DataTypes.DATE, allowNull: true }, approved_by: actor, approved_at: { type: DataTypes.DATE, allowNull: true }, unresolved_ties: { type: DataTypes.JSON, allowNull: false }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.createTable('admission_seat_allocations', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, merit_list_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_merit_lists', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, application_id: app, outcome: { type: DataTypes.ENUM('SELECTED', 'NOT_SELECTED', 'TIED_FOR_REVIEW'), allowNull: false }, rank: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }, approved_by: actor, approved_at: { type: DataTypes.DATE, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('admission_seat_allocations', ['merit_list_id', 'application_id'], { unique: true, name: 'uq_allocation_merit_application' });
  await query.createTable('direct_admission_decisions', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: app, decision: { type: DataTypes.ENUM('APPROVED', 'REJECTED'), allowNull: false }, remarks: { type: DataTypes.TEXT, allowNull: true }, decided_by: { ...actor }, decided_at: { type: DataTypes.DATE, allowNull: false }, created_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('direct_admission_decisions', ['application_id', 'decided_at'], { name: 'idx_direct_decision_history' });
  await query.createTable('admission_offers', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: app, decision_source: { type: DataTypes.ENUM('TEST_ALLOCATION', 'DIRECT_DECISION'), allowNull: false }, status: { type: DataTypes.ENUM('ISSUED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'), allowNull: false, defaultValue: 'ISSUED' }, expires_at: { type: DataTypes.DATE, allowNull: false }, issued_by: actor, issued_at: { type: DataTypes.DATE, allowNull: false }, responded_at: { type: DataTypes.DATE, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('admission_offers', ['application_id', 'status'], { name: 'idx_admission_offer_application_status' });
  await query.createTable('admission_offer_history', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, offer_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_offers', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, previous_status: { type: DataTypes.STRING(30), allowNull: true }, new_status: { type: DataTypes.STRING(30), allowNull: false }, changed_by: actor, changed_at: { type: DataTypes.DATE, allowNull: false }, remarks: { type: DataTypes.TEXT, allowNull: true },
  });
  await query.addIndex('admission_offer_history', ['offer_id', 'changed_at'], { name: 'idx_admission_offer_history' });
  await query.createTable('admission_enrollments', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: { ...app, unique: true }, offer_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, references: { model: 'admission_offers', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, status: { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' }, student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, unique: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' }, approved_by: actor, approved_at: { type: DataTypes.DATE, allowNull: true }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
}

export async function down(query: QueryInterface): Promise<void> {
  await query.dropTable('admission_enrollments');
  await query.dropTable('admission_offer_history');
  await query.dropTable('admission_offers');
  await query.dropTable('direct_admission_decisions');
  await query.dropTable('admission_seat_allocations');
  await query.dropTable('admission_merit_lists');
  await query.dropTable('admission_merit_score_history');
  await query.dropTable('admission_test_candidates');
  await query.dropTable('admission_tests');
}
