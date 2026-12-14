/** Shared DDL fragments for migrations (the only migration helper file). */
export const timestamps = `created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)`;

export const table = (name, body) => `CREATE TABLE ${name} (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    ${body},
    ${timestamps}
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
