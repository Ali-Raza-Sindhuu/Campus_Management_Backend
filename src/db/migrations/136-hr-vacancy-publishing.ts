import type { QueryInterface } from 'sequelize';
import { createTable, date, dateTime, dropTables, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_vacancies', {
    id: idColumn,
    requisition_id: fk('hr_requisitions', false, 'RESTRICT'),
    slug: str(180, false),
    public_title: str(255, false),
    description: text(false),
    responsibilities: text(true),
    qualifications: text(true),
    experience: text(true),
    skills: text(true),
    employment_type: str(60, false),
    grade_label: str(80, true),
    department_label: str(180, true),
    faculty_label: str(180, true),
    salary_information: text(true),
    application_instructions: text(false),
    required_documents: text(true),
    opening_date: date(false),
    closing_date: date(false),
    status: enumOf(['DRAFT', 'PENDING_REVIEW', 'PUBLISHED', 'UNPUBLISHED', 'EXPIRED'], false, 'DRAFT'),
    published_at: dateTime(true),
    unpublished_at: dateTime(true),
    created_by: uint(true),
    updated_by: uint(true),
    ...timestamps,
  }, [
    { fields: ['requisition_id'], name: 'uq_hr_vacancy_requisition', unique: true },
    { fields: ['slug'], name: 'uq_hr_vacancy_slug', unique: true },
    { fields: ['status', 'opening_date', 'closing_date'], name: 'idx_hr_vacancy_public_window' },
  ]);
  await createTable(queryInterface, 'hr_vacancy_attachments', {
    id: idColumn,
    vacancy_id: fk('hr_vacancies', false, 'CASCADE'),
    attachment_type: enumOf(['BANNER', 'PUBLIC_DOCUMENT'], false, 'PUBLIC_DOCUMENT'),
    original_name: str(255, false),
    storage_path: str(500, false),
    mime_type: str(100, false),
    size_bytes: uint(false, 0),
    ...timestamps,
  }, [{ fields: ['vacancy_id', 'attachment_type'], name: 'idx_hr_vacancy_attachment_type' }]);
  await createTable(queryInterface, 'hr_vacancy_publication_history', {
    id: idColumn,
    vacancy_id: fk('hr_vacancies', false, 'CASCADE'),
    from_status: str(40, true),
    to_status: str(40, false),
    actor_id: uint(true),
    remarks: text(true),
    metadata: json(true),
    ...timestamps,
  }, [{ fields: ['vacancy_id', 'created_at'], name: 'idx_hr_vacancy_history' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_vacancy_publication_history', 'hr_vacancy_attachments', 'hr_vacancies']);
}
