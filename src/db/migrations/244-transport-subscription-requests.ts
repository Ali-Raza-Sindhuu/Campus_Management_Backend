import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('transport_subscription_requests')) return;
  await queryInterface.createTable('transport_subscription_requests', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    person_type: { type: DataTypes.ENUM('STUDENT', 'STAFF'), allowNull: false },
    student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    hr_employee_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    route_vehicle_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    stop_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
    start_date: { type: DataTypes.DATEONLY, allowNull: false },
    fee_plan_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    status: { type: DataTypes.ENUM('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'), allowNull: false, defaultValue: 'PENDING' },
    reviewed_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    reason: { type: DataTypes.TEXT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('transport_subscription_requests', ['status', 'created_at'], { name: 'idx_transport_requests_status_created' });
  await queryInterface.addIndex('transport_subscription_requests', ['student_user_id', 'status'], { name: 'idx_transport_requests_student_status' });
  await queryInterface.addIndex('transport_subscription_requests', ['hr_employee_id', 'status'], { name: 'idx_transport_requests_employee_status' });
}

export async function down(): Promise<void> { /* Applied migrations are immutable. */ }
