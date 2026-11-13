import { QueryTypes, type QueryInterface } from 'sequelize';
import { actor, bool, createTable, date, dec, dropTables, enumOf, fk, idColumn, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const DEGREE_LEVELS = ['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC', 'CERTIFICATE'] as const;
  const DISCIPLINE_GROUPS = ['GENERAL', 'ENGINEERING_IT_COMPUTING', 'LAW', 'ARTS_DESIGN', 'ALLIED_HEALTH', 'ARCHITECTURE'] as const;

  await createTable(
    queryInterface,
    'hr_qualifications',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      level: enumOf(DEGREE_LEVELS),
      degree_title: str(150, false),
      field_of_study: str(150, false),
      discipline_group: enumOf(DISCIPLINE_GROUPS, true),
      institution: str(180, false),
      country: str(2, false, 'PK'),
      years_of_education: uint(true),
      start_year: uint(true),
      end_year: uint(false),
      division: enumOf(['FIRST', 'SECOND', 'THIRD', 'NOT_APPLICABLE'], true),
      cgpa: dec(4, 2, true),
      cgpa_scale: dec(4, 2, true),
      hec_recognized: bool(true),
      relevant_to_discipline: bool(true),
      equivalence_required: bool(false),
      equivalence_certificate_number: str(80, true),
      equivalence_date: date(true),
      verification_status: enumOf(['PENDING', 'VERIFIED', 'REJECTED'], false, 'PENDING'),
      verified_by: actor(),
      verified_at: date(true),
      document_id: fk('hr_employee_documents', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_qual_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_experiences',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      employer: str(180, false),
      role_title: str(150, false),
      experience_type: enumOf(['TEACHING', 'RESEARCH', 'INDUSTRY', 'ADMINISTRATIVE']),
      start_date: date(false),
      end_date: date(true),
      verified: bool(false),
      verified_by: actor(),
      verified_at: date(true),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_exp_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_publications',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      title: str(255, false),
      venue: str(200, false),
      publication_year: uint(false),
      publication_type: enumOf(['JOURNAL', 'CONFERENCE', 'BOOK', 'CHAPTER', 'PATENT', 'OTHER']),
      indexing: str(100, true),
      hec_recognized: bool(true),
      authorship_position: enumOf(['FIRST', 'CORRESPONDING', 'CO_AUTHOR', 'OTHER']),
      doi: str(150, true),
      counts_towards_criteria: bool(true),
      verified: bool(false),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'publication_year'], name: 'idx_hr_pub_emp_year' }]
  );

  await createTable(
    queryInterface,
    'hr_professional_registrations',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      body: str(100, false), // e.g., PEC, PMDC, PBC
      number: str(80, false),
      issue_date: date(true),
      expiry_date: date(true),
      status: enumOf(['ACTIVE', 'EXPIRED', 'PENDING'], false, 'ACTIVE'),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_prof_reg_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_research_profiles',
    {
      id: idColumn,
      employee_id: { ...fk('hr_employees', false, 'CASCADE'), unique: true },
      orcid: str(30, true),
      scholar_url: str(255, true),
      scopus_id: str(50, true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_eligibility_rules',
    {
      id: idColumn,
      code: { ...str(60, false), unique: true },
      academic_rank: enumOf(['LECTURER', 'ASSISTANT_PROFESSOR', 'ASSOCIATE_PROFESSOR', 'PROFESSOR', 'INSTRUCTOR', 'LAB_ENGINEER', 'RESEARCH_ASSOCIATE', 'TEACHING_ASSISTANT', 'VISITING_FACULTY', 'ADJUNCT_FACULTY']),
      discipline_group: enumOf(DISCIPLINE_GROUPS, false, 'GENERAL'),
      employment_type: str(40, true),
      min_degree_level: enumOf(DEGREE_LEVELS),
      min_years_of_education: uint(true),
      max_third_divisions: uint(false, 0),
      require_first_class: bool(true),
      min_experience_years: dec(4, 1, true),
      min_publications_total: uint(true),
      min_publications_recent: uint(true),
      recent_window_years: uint(false, 5),
      foreign_equivalence_required: bool(true),
      professional_registration_body: str(80, true),
      effective_from: date(false),
      effective_until: date(true),
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
      enforcement_mode: enumOf(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
      source_note: text(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_supervision_rules',
    {
      id: idColumn,
      code: { ...str(60, false), unique: true },
      supervision_level: enumOf(['MS_MPHIL', 'PHD']),
      min_degree_level: enumOf(DEGREE_LEVELS),
      min_post_qualification_experience_years: dec(4, 1, true),
      min_publications: uint(true),
      max_students: uint(true),
      effective_from: date(false),
      effective_until: date(true),
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
      enforcement_mode: enumOf(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
      source_note: text(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_eligibility_overrides',
    {
      id: idColumn,
      employee_id: fk('hr_employees', true, 'CASCADE'),
      candidate_id: uint(true), // FK linked in section 5
      rule_id: fk('hr_eligibility_rules', false, 'RESTRICT'),
      target_rank: str(60, false),
      reason: text(false),
      approved_by: actor(),
      ...timestamps,
    }
  );

  // Seed baseline published ADVISORY eligibility rules per prompt requirements
  const now = new Date();
  const seedRules = [
    {
      code: 'HEC-LEC-GEN',
      academic_rank: 'LECTURER',
      discipline_group: 'GENERAL',
      min_degree_level: 'MPHIL',
      min_years_of_education: 18,
      max_third_divisions: 0,
      require_first_class: true,
      foreign_equivalence_required: true,
      effective_from: '2023-01-01',
      status: 'PUBLISHED',
      enforcement_mode: 'ADVISORY',
      source_note: 'HEC Faculty Appointment Criteria - Lecturer General',
      created_at: now,
      updated_at: now,
    },
    {
      code: 'HEC-AP-GEN',
      academic_rank: 'ASSISTANT_PROFESSOR',
      discipline_group: 'GENERAL',
      min_degree_level: 'PHD',
      min_years_of_education: 19,
      max_third_divisions: 0,
      require_first_class: false,
      foreign_equivalence_required: true,
      effective_from: '2023-01-01',
      status: 'PUBLISHED',
      enforcement_mode: 'ADVISORY',
      source_note: 'HEC Faculty Appointment Criteria - Assistant Professor General',
      created_at: now,
      updated_at: now,
    },
    {
      code: 'HEC-ASSOC-GEN',
      academic_rank: 'ASSOCIATE_PROFESSOR',
      discipline_group: 'GENERAL',
      min_degree_level: 'PHD',
      min_years_of_education: 19,
      max_third_divisions: 0,
      require_first_class: false,
      min_publications_total: 10,
      min_publications_recent: 4,
      recent_window_years: 5,
      foreign_equivalence_required: true,
      effective_from: '2023-01-01',
      status: 'PUBLISHED',
      enforcement_mode: 'ADVISORY',
      source_note: 'HEC Faculty Appointment Criteria - Associate Professor General',
      created_at: now,
      updated_at: now,
    },
    {
      code: 'HEC-PROF-GEN',
      academic_rank: 'PROFESSOR',
      discipline_group: 'GENERAL',
      min_degree_level: 'PHD',
      min_years_of_education: 19,
      max_third_divisions: 0,
      require_first_class: false,
      min_publications_total: 15,
      min_publications_recent: 5,
      recent_window_years: 5,
      foreign_equivalence_required: true,
      effective_from: '2023-01-01',
      status: 'PUBLISHED',
      enforcement_mode: 'ADVISORY',
      source_note: 'HEC Faculty Appointment Criteria - Professor General',
      created_at: now,
      updated_at: now,
    },
    {
      code: 'HEC-LEC-ENG',
      academic_rank: 'LECTURER',
      discipline_group: 'ENGINEERING_IT_COMPUTING',
      min_degree_level: 'MPHIL',
      min_years_of_education: 18,
      max_third_divisions: 0,
      require_first_class: true,
      foreign_equivalence_required: true,
      effective_from: '2023-01-01',
      status: 'PUBLISHED',
      enforcement_mode: 'ADVISORY',
      source_note: 'HEC Faculty Appointment Criteria - Lecturer Eng/IT',
      created_at: now,
      updated_at: now,
    },
  ];

  for (const r of seedRules) {
    const [exist] = await queryInterface.sequelize.query<{ id: number }>(
      'SELECT id FROM hr_eligibility_rules WHERE code = :code',
      { replacements: { code: r.code }, type: QueryTypes.SELECT }
    );
    if (!exist) {
      await queryInterface.bulkInsert('hr_eligibility_rules', [r]);
    }
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_eligibility_overrides',
    'hr_supervision_rules',
    'hr_eligibility_rules',
    'hr_research_profiles',
    'hr_professional_registrations',
    'hr_publications',
    'hr_experiences',
    'hr_qualifications',
  ]);
}
