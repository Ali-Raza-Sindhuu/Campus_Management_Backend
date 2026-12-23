/**
 * Exams & results v3.4 — docs/13 §9.0 (rules EX1–EX15), docs/02.
 * Result remarks (SA, W) and best-attempt GPA flag, publication time for the grade-change window,
 * issued transcript snapshots, exam limits in `academic.regulations`, and the `exams` hold block.
 */
export const up = [
  `ALTER TABLE student_course_results
    ADD COLUMN remark VARCHAR(10) NULL AFTER result_status,
    ADD COLUMN in_gpa TINYINT(1) NOT NULL DEFAULT 1 AFTER remark`,
  'ALTER TABLE section_results ADD COLUMN published_at DATETIME NULL AFTER approvals',
  'ALTER TABLE transcripts ADD COLUMN snapshot JSON NULL AFTER issued_by',
  // Keep any value already set; add only the missing exam limits.
  `UPDATE settings SET value = JSON_MERGE_PATCH(
      JSON_OBJECT('minGraduationCgpa', 2.0, 'gradeChangeDays', 30, 'maxPapersPerDay', 2), value)
    WHERE \`key\` = 'academic.regulations'`,
  // Overdue fees bar a student from the finals (EX2).
  `UPDATE student_holds SET blocks = JSON_ARRAY_APPEND(blocks, '$', 'exams')
    WHERE hold_type = 'FINANCE' AND released_at IS NULL AND NOT JSON_CONTAINS(blocks, '"exams"')`,
  // Results published before v3.4: publication time = last update of the row.
  "UPDATE section_results SET published_at = updated_at WHERE status IN ('published','locked') AND published_at IS NULL",
];

export const down = [
  'ALTER TABLE student_course_results DROP COLUMN remark, DROP COLUMN in_gpa',
  'ALTER TABLE section_results DROP COLUMN published_at',
  'ALTER TABLE transcripts DROP COLUMN snapshot',
];
