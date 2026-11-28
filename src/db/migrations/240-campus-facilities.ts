import { DataTypes, type QueryInterface } from 'sequelize';

const id = { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true };
const ref = { type: DataTypes.INTEGER.UNSIGNED, allowNull: false };
const optionalRef = { type: DataTypes.INTEGER.UNSIGNED, allowNull: true };
const version = { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 };
const timestamps = { created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } };

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('campus_buildings'))) await queryInterface.createTable('campus_buildings', {
    id, code: { type: DataTypes.STRING(40), allowNull: false, unique: true }, name: { type: DataTypes.STRING(180), allowNull: false },
    type: { type: DataTypes.ENUM('ACADEMIC','ADMINISTRATIVE','HOSTEL','LIBRARY','SPORTS','OTHER'), allowNull: false }, address: DataTypes.TEXT,
    status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'ACTIVE' }, version, ...timestamps,
  });
  if (!(await queryInterface.tableExists('campus_blocks'))) await queryInterface.createTable('campus_blocks', {
    id, building_id: ref, name: { type: DataTypes.STRING(120), allowNull: false }, floor: { type: DataTypes.STRING(30), allowNull: true }, version, ...timestamps,
  });
  if (!(await queryInterface.tableExists('campus_services'))) await queryInterface.createTable('campus_services', {
    id, name: { type: DataTypes.STRING(180), allowNull: false }, category: { type: DataTypes.STRING(80), allowNull: false }, description: DataTypes.TEXT,
    location: DataTypes.STRING(180), opening_hours: DataTypes.STRING(180), status: { type: DataTypes.STRING(30), allowNull: false, defaultValue: 'ACTIVE' },
    is_public: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false }, version, ...timestamps,
  });
  const rooms = await queryInterface.describeTable('academic_rooms');
  if (!rooms.building_id) await queryInterface.addColumn('academic_rooms', 'building_id', optionalRef);
}

export async function down(): Promise<void> { /* Applied migrations are immutable. */ }
