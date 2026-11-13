import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> { await addColumns(queryInterface, 'student_examinations', { start_time: { type: DataTypes.TIME, allowNull: true }, end_time: { type: DataTypes.TIME, allowNull: true }, location: { type: DataTypes.STRING(180), allowNull: true } }); }
export async function down(queryInterface: QueryInterface): Promise<void> { /* Forward-only deployment migration. */ void queryInterface; }
