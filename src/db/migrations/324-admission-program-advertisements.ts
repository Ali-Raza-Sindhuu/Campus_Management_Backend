import { DataTypes, type QueryInterface } from 'sequelize';
import { createTable, enumOf, fk, idColumn, json, text, timestamps, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'admission_program_advertisements', {
    id: idColumn,
    program_admission_session_id: fk('program_admission_sessions', false, 'CASCADE'),
    banner_image_url: { type: DataTypes.STRING(500), allowNull: true },
    tagline: { type: DataTypes.STRING(240), allowNull: true },
    highlights: json(true),
    brochure_url: { type: DataTypes.STRING(500), allowNull: true },
    is_listed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    version: uint(false, 0),
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['program_admission_session_id'], name: 'uq_admission_program_advertisement', unique: true }]);
  await createTable(queryInterface, 'admission_walk_in_centers', {
    id: idColumn,
    admission_session_id: fk('admission_sessions', false, 'CASCADE'),
    location: { type: DataTypes.STRING(240), allowNull: false },
    contact_person: { type: DataTypes.STRING(150), allowNull: false },
    contact_phone: { type: DataTypes.STRING(40), allowNull: true },
    contact_email: { type: DataTypes.STRING(190), allowNull: true },
    start_date: { type: DataTypes.DATEONLY, allowNull: false },
    end_date: { type: DataTypes.DATEONLY, allowNull: false },
    notes: text(true),
    status: enumOf(['DRAFT', 'PUBLISHED', 'CLOSED'], false, 'DRAFT'),
    version: uint(false, 0),
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['admission_session_id', 'location', 'start_date'], name: 'uq_admission_walkin_center', unique: true }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  for (const table of ['admission_walk_in_centers', 'admission_program_advertisements']) if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
}
