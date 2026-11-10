import { DataTypes, QueryTypes, type ModelAttributeColumnOptions, type QueryInterface } from 'sequelize';

/**
 * Connects the course catalogue and programme structure to academic terms and admission sessions.
 *
 *  - course_offerings / course_offering_sections: which course runs in which term (Fall, Spring, Summer)
 *    and for what purpose (regular, repeat, remedial, deficiency ...). Instructors and rooms are
 *    deliberately not stored here; the faculty and timetable modules attach to sections later.
 *  - programme_cohorts: an intake (batch) of a programme, bound to a curriculum version and an entry term
 *    or, for short courses, to explicit start/end dates.
 *  - programme_pathways: ADP -> BS articulation, BS exit awards and lateral entry from external qualifications.
 *  - admission_sessions -> academic year / intake semester, and program_admission_sessions -> curriculum version.
 */
const actor = { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' } as const;
const timestamps = { created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } };
const ref = (model: string, allowNull: boolean, onDelete: 'RESTRICT' | 'SET NULL' | 'CASCADE' = 'RESTRICT') => ({ type: DataTypes.INTEGER.UNSIGNED, allowNull, references: { model, key: 'id' }, onDelete, onUpdate: 'CASCADE' as const });

async function addColumnIfMissing(queryInterface: QueryInterface, table: string, column: string, definition: ModelAttributeColumnOptions): Promise<void> {
  const description = await queryInterface.describeTable(table);
  if (!description[column]) await queryInterface.addColumn(table, column, definition);
}
async function dropColumnWithConstraints(queryInterface: QueryInterface, table: string, column: string): Promise<void> {
  const description = await queryInterface.describeTable(table);
  if (!description[column]) return;
  const foreignKeys = await queryInterface.getForeignKeyReferencesForTable(table) as unknown as Array<{ constraintName: string; columnName: string }>;
  for (const key of foreignKeys.filter((item) => item.columnName === column)) await queryInterface.removeConstraint(table, key.constraintName).catch(() => undefined);
  await queryInterface.removeColumn(table, column);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('course_offerings'))) {
    await queryInterface.createTable('course_offerings', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      course_id: ref('courses', false),
      semester_id: ref('semesters', false),
      offering_purpose: { type: DataTypes.ENUM('REGULAR', 'REPEAT', 'REMEDIAL', 'DEFICIENCY', 'ACCELERATED', 'SPECIAL'), allowNull: false, defaultValue: 'REGULAR' },
      offering_department_id: ref('departments', true, 'SET NULL'),
      status: { type: DataTypes.ENUM('PLANNED', 'OPEN', 'CLOSED', 'CANCELLED'), allowNull: false, defaultValue: 'PLANNED' },
      maximum_sections: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      summer_exception_reason: { type: DataTypes.TEXT, allowNull: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      created_by: actor,
      updated_by: actor,
      ...timestamps,
    });
    await queryInterface.addIndex('course_offerings', ['course_id', 'semester_id', 'offering_purpose'], { name: 'uq_course_offering_term_purpose', unique: true });
    await queryInterface.addIndex('course_offerings', ['semester_id', 'status'], { name: 'idx_course_offering_term_status' });
  }
  if (!(await queryInterface.tableExists('course_offering_sections'))) {
    await queryInterface.createTable('course_offering_sections', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      offering_id: ref('course_offerings', false),
      section_code: { type: DataTypes.STRING(20), allowNull: false },
      capacity: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      status: { type: DataTypes.ENUM('OPEN', 'CLOSED', 'CANCELLED'), allowNull: false, defaultValue: 'OPEN' },
      ...timestamps,
    });
    await queryInterface.addIndex('course_offering_sections', ['offering_id', 'section_code'], { name: 'uq_offering_section_code', unique: true });
  }
  if (!(await queryInterface.tableExists('programme_cohorts'))) {
    await queryInterface.createTable('programme_cohorts', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      program_id: ref('programs', false),
      curriculum_version_id: ref('curriculum_versions', false),
      code: { type: DataTypes.STRING(50), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(180), allowNull: false },
      admission_session_id: ref('admission_sessions', true, 'SET NULL'),
      entry_semester_id: ref('semesters', true),
      entry_semester_number: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 },
      expected_completion_semester_id: ref('semesters', true, 'SET NULL'),
      start_date: { type: DataTypes.DATEONLY, allowNull: true },
      end_date: { type: DataTypes.DATEONLY, allowNull: true },
      intake_capacity: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      status: { type: DataTypes.ENUM('PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED'), allowNull: false, defaultValue: 'PLANNED' },
      notes: { type: DataTypes.TEXT, allowNull: true },
      created_by: actor,
      updated_by: actor,
      ...timestamps,
    });
    await queryInterface.addIndex('programme_cohorts', ['program_id', 'status'], { name: 'idx_cohort_program_status' });
    await queryInterface.addIndex('programme_cohorts', ['entry_semester_id'], { name: 'idx_cohort_entry_semester' });
  }
  if (!(await queryInterface.tableExists('programme_pathways'))) {
    await queryInterface.createTable('programme_pathways', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      from_program_id: ref('programs', true),
      from_qualification: { type: DataTypes.STRING(120), allowNull: true },
      to_program_id: ref('programs', false),
      pathway_type: { type: DataTypes.ENUM('ARTICULATION', 'EXIT_AWARD', 'LATERAL_ENTRY'), allowNull: false },
      entry_semester_number: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      exit_after_semester_number: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      minimum_credit_hours_completed: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      minimum_cgpa: { type: DataTypes.DECIMAL(3, 2), allowNull: true },
      maximum_transfer_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      effective_from: { type: DataTypes.DATEONLY, allowNull: true },
      effective_until: { type: DataTypes.DATEONLY, allowNull: true },
      is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      notes: { type: DataTypes.TEXT, allowNull: true },
      created_by: actor,
      updated_by: actor,
      ...timestamps,
    });
    await queryInterface.addIndex('programme_pathways', ['to_program_id', 'pathway_type', 'is_active'], { name: 'idx_pathway_target' });
    await queryInterface.addIndex('programme_pathways', ['from_program_id', 'pathway_type', 'is_active'], { name: 'idx_pathway_source' });
  }

  await addColumnIfMissing(queryInterface, 'admission_sessions', 'academic_year_id', ref('academic_years', true, 'SET NULL'));
  await addColumnIfMissing(queryInterface, 'admission_sessions', 'intake_semester_id', ref('semesters', true, 'SET NULL'));
  await addColumnIfMissing(queryInterface, 'program_admission_sessions', 'curriculum_version_id', ref('curriculum_versions', true, 'SET NULL'));
  // Best-effort link of legacy free-text academic years ("2026-27") to the structured academic year of the same code.
  await queryInterface.sequelize.query('UPDATE admission_sessions s INNER JOIN academic_years y ON y.code = s.academic_year SET s.academic_year_id = y.id WHERE s.academic_year_id IS NULL', { type: QueryTypes.BULKUPDATE });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumnWithConstraints(queryInterface, 'program_admission_sessions', 'curriculum_version_id');
  await dropColumnWithConstraints(queryInterface, 'admission_sessions', 'intake_semester_id');
  await dropColumnWithConstraints(queryInterface, 'admission_sessions', 'academic_year_id');
  for (const table of ['programme_pathways', 'programme_cohorts', 'course_offering_sections', 'course_offerings']) if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
}
