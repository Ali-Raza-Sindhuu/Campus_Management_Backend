/** Complete the A-206 course catalogue fields and relations documented in docs/02 and docs/13. */
export const up = [
  `ALTER TABLE courses
    ADD COLUMN contact_hours TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER credit_hours_lab,
    ADD COLUMN level VARCHAR(30) NULL AFTER course_type`,
  `CREATE TABLE course_prerequisites (
    course_id BIGINT UNSIGNED NOT NULL,
    prerequisite_course_id BIGINT UNSIGNED NOT NULL,
    min_grade VARCHAR(5) NULL,
    rule_group TINYINT UNSIGNED NOT NULL DEFAULT 1,
    PRIMARY KEY (course_id, prerequisite_course_id),
    CONSTRAINT fk_course_prerequisites_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
    CONSTRAINT fk_course_prerequisites_prerequisite FOREIGN KEY (prerequisite_course_id) REFERENCES courses(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE course_equivalencies (
    course_id BIGINT UNSIGNED NOT NULL,
    equivalent_course_id BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (course_id, equivalent_course_id),
    CONSTRAINT fk_course_equivalencies_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
    CONSTRAINT fk_course_equivalencies_equivalent FOREIGN KEY (equivalent_course_id) REFERENCES courses(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE course_learning_outcomes (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    course_id BIGINT UNSIGNED NOT NULL,
    code VARCHAR(10) NOT NULL,
    statement VARCHAR(500) NOT NULL,
    bloom_level VARCHAR(30) NULL,
    UNIQUE KEY uq_course_clo (course_id, code),
    CONSTRAINT fk_course_clos_course FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE clo_plo_mappings (
    clo_id BIGINT UNSIGNED NOT NULL,
    plo_id BIGINT UNSIGNED NOT NULL,
    weight DECIMAL(5,2) NOT NULL DEFAULT 1.00,
    PRIMARY KEY (clo_id, plo_id),
    CONSTRAINT fk_clo_plo_mapping_clo FOREIGN KEY (clo_id) REFERENCES course_learning_outcomes(id) ON DELETE CASCADE,
    CONSTRAINT fk_clo_plo_mapping_plo FOREIGN KEY (plo_id) REFERENCES program_learning_outcomes(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
