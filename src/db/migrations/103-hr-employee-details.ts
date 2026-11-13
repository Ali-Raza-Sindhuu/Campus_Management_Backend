import type { QueryInterface } from 'sequelize';
import { actor, bool, char, createTable, dateTime, dec, dropTables, enumOf, fk, idColumn, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(
    queryInterface,
    'hr_employee_addresses',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      address_type: enumOf(['CURRENT', 'PERMANENT']),
      line1: str(200, false),
      line2: str(200, true),
      city: str(100, false),
      district: str(100, true),
      province: str(100, true),
      postal_code: str(20, true),
      country: char(2, false),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'address_type'], name: 'uq_hr_emp_address_type', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_emergency_contacts',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      name: str(150, false),
      relationship: str(60, false),
      phone: str(40, false),
      alternate_phone: str(40, true),
      address: text(true),
      priority: uint(false, 1),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_emergency_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_dependants',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      name: str(150, false),
      relationship: enumOf(['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']),
      date_of_birth: dateTime(true),
      cnic_or_bform: str(40, true),
      is_nominee: bool(false),
      nomination_share_percent: dec(5, 2, true),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_dependant_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_bank_accounts',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      bank_name: str(120, false),
      branch_name: str(120, true),
      account_title: str(150, false),
      account_number_encrypted: text(false),
      account_last4: char(4, false),
      iban_encrypted: text(true),
      is_primary: bool(true),
      status: enumOf(['ACTIVE', 'CLOSED'], false, 'ACTIVE'),
      verified_at: dateTime(true),
      verified_by: actor(),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'is_primary'], name: 'idx_hr_bank_primary' }]
  );

  await createTable(
    queryInterface,
    'hr_employee_documents',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      document_type: str(40, false),
      document_number: str(80, true),
      issue_date: dateTime(true),
      expiry_date: dateTime(true),
      file_path: str(255, false),
      original_name: str(255, false),
      mime_type: str(100, false),
      size_bytes: uint(false, 0),
      verification_status: enumOf(['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED'], false, 'PENDING'),
      verified_by: actor(),
      verified_at: dateTime(true),
      rejection_reason: text(true),
      notes: text(true),
      uploaded_by: actor(),
      ...timestamps,
    },
    [{ fields: ['expiry_date', 'verification_status'], name: 'idx_hr_doc_expiry_verif' }]
  );

  await createTable(
    queryInterface,
    'hr_foreign_details',
    {
      id: idColumn,
      employee_id: { ...fk('hr_employees', false, 'CASCADE'), unique: true },
      passport_number: str(60, true),
      passport_issue_date: dateTime(true),
      passport_expiry_date: dateTime(true),
      visa_type: str(60, true),
      visa_number: str(60, true),
      visa_expiry_date: dateTime(true),
      work_permit_number: str(60, true),
      work_permit_expiry_date: dateTime(true),
      sponsor_name: str(150, true),
      noc_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED'], false, 'NOT_REQUIRED'),
      police_clearance_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED'], false, 'NOT_REQUIRED'),
      hec_equivalence_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED'], false, 'NOT_REQUIRED'),
      arrival_date: dateTime(true),
      residence_permit_expiry: dateTime(true),
      notes: text(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_employee_conditions',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      condition_type: enumOf([
        'WORK_VISA',
        'WORK_PERMIT',
        'NOC',
        'POLICE_CLEARANCE',
        'HEC_EQUIVALENCE',
        'DOCUMENT_VERIFICATION',
        'MEDICAL_CLEARANCE',
        'OTHER',
      ]),
      title: str(150, false),
      required_before: enumOf(['ACTIVATION', 'TEACHING_ASSIGNMENT', 'PAYROLL']),
      deadline: dateTime(true),
      status: enumOf(['PENDING', 'SUBMITTED', 'VERIFIED', 'WAIVED', 'FAILED', 'EXPIRED'], false, 'PENDING'),
      auto_generated: bool(false),
      resolved_by: actor(),
      resolved_at: dateTime(true),
      resolution_notes: text(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'condition_type', 'title'], name: 'uq_hr_emp_cond_type_title', unique: true }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_employee_conditions',
    'hr_foreign_details',
    'hr_employee_documents',
    'hr_bank_accounts',
    'hr_dependants',
    'hr_emergency_contacts',
    'hr_employee_addresses',
  ]);
}
