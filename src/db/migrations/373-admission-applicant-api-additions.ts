import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, dropColumns } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'admission_conditions', {
    supporting_document_ids: { type: DataTypes.JSON, allowNull: true },
  });
  await queryInterface.bulkInsert('admission_document_types', [{
    code: 'TRANSCRIPT',
    name: 'Previous Institution Transcript',
    allowed_mime_types: JSON.stringify(['application/pdf', 'image/jpeg', 'image/png']),
    maximum_size_bytes: 5242880,
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.bulkDelete('admission_document_types', { code: 'TRANSCRIPT' });
  await dropColumns(queryInterface, 'admission_conditions', ['supporting_document_ids']);
}
