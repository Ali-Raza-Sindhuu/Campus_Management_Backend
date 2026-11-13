import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dateTime, dec, dropTables, enumOf, fk, idColumn, json, optionalFk, str, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const APPRAISAL_STATUSES = [
    'NOT_STARTED',
    'SELF_REVIEW',
    'MANAGER_REVIEW',
    'COMMITTEE',
    'CALIBRATED',
    'FINAL',
    'ACKNOWLEDGED',
    'DISPUTED',
  ] as const;

  const RECOMMENDATIONS = [
    'NONE',
    'INCREMENT',
    'PROMOTION',
    'TENURE',
    'IMPROVEMENT_PLAN',
    'NO_ACTION',
  ] as const;

  await createTable(
    queryInterface,
    'hr_rating_scales',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(120, false),
      levels: json(), // [{ label: "OUTSTANDING", minScore: 90 }, ...]
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_appraisal_templates',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(150, false),
      applies_to_category: str(40, true),
      sections: json(), // [{ key: "TEACHING", title: "Teaching Effectiveness", weight: 50, criteria: [] }]
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_appraisal_cycles',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true },
      name: str(150, false),
      period_start: date(false),
      period_end: date(false),
      template_id: fk('hr_appraisal_templates', false, 'RESTRICT'),
      rating_scale_id: fk('hr_rating_scales', false, 'RESTRICT'),
      status: enumOf(['DRAFT', 'OPEN', 'IN_REVIEW', 'CALIBRATION', 'CLOSED'], false, 'DRAFT'),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_appraisals',
    {
      id: idColumn,
      cycle_id: fk('hr_appraisal_cycles', false, 'CASCADE'),
      employee_id: fk('hr_employees', false, 'CASCADE'),
      reviewer_employee_id: fk('hr_employees', true, 'SET NULL'),
      status: enumOf(APPRAISAL_STATUSES, false, 'NOT_STARTED'),
      self_scores: json(),
      manager_scores: json(),
      final_scores: json(),
      overall_score: dec(5, 2, true),
      rating_label: str(60, true),
      recommendation: enumOf(RECOMMENDATIONS, false, 'NONE'),
      comments: json(),
      acknowledged_at: dateTime(true),
      ...timestamps,
    },
    [{ fields: ['cycle_id', 'employee_id'], name: 'uq_hr_appraisal_cycle_emp', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_course_evaluation_imports',
    {
      id: idColumn,
      file_name: str(255, false),
      rows: uint(false, 0),
      status: enumOf(['COMPLETED', 'FAILED'], false, 'COMPLETED'),
      imported_by: actor(),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_course_evaluation_scores',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      section_instructor_id: fk('section_instructors', true, 'SET NULL'),
      semester_id: await optionalFk(queryInterface, 'semesters', true, 'SET NULL'),
      response_count: uint(false, 0),
      mean_score: dec(4, 2, false),
      scale_max: dec(4, 2, false, 5.0),
      import_id: fk('hr_course_evaluation_imports', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_eval_score_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_tenure_reviews',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      milestone: enumOf(['MID_TERM', 'FINAL']),
      due_date: date(false),
      status: enumOf(['SCHEDULED', 'IN_REVIEW', 'DECIDED'], false, 'SCHEDULED'),
      decision: enumOf(['PENDING', 'TENURED', 'EXTENDED', 'NOT_RENEWED'], false, 'PENDING'),
      committee_notes: json(),
      decided_by: actor(),
      decided_at: dateTime(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'milestone'], name: 'idx_hr_tenure_emp_milestone' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_tenure_reviews',
    'hr_course_evaluation_scores',
    'hr_course_evaluation_imports',
    'hr_appraisals',
    'hr_appraisal_cycles',
    'hr_appraisal_templates',
    'hr_rating_scales',
  ]);
}
