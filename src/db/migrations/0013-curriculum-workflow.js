import { table } from '../sql.js';

/** A-207/A-208: curriculum approval metadata, elective groups, and course placement. */
export const up = [
  `ALTER TABLE curricula
    MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'draft',
    ADD COLUMN approved_by BIGINT UNSIGNED NULL AFTER version,
    ADD COLUMN approved_at DATETIME(3) NULL AFTER approved_by,
    ADD CONSTRAINT fk_curricula_approved_by FOREIGN KEY (approved_by) REFERENCES users(id)`,
  table('curriculum_elective_groups', `curriculum_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(120) NOT NULL,
    min_credits SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    min_courses TINYINT UNSIGNED NOT NULL DEFAULT 0,
    INDEX idx_curriculum_elective_groups (curriculum_id),
    CONSTRAINT fk_elective_groups_curriculum FOREIGN KEY (curriculum_id) REFERENCES curricula(id) ON DELETE CASCADE`),
  `ALTER TABLE curriculum_courses
    ADD COLUMN elective_group_id BIGINT UNSIGNED NULL AFTER course_category,
    ADD CONSTRAINT fk_cc_elective_group FOREIGN KEY (elective_group_id) REFERENCES curriculum_elective_groups(id)`,
];
