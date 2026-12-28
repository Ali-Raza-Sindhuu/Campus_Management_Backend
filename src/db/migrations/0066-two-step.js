import { table } from '../sql.js';

/** Two-step sign-in (docs/13 §14.0 SE10–SE12). `users.mfa_enabled` exists since 0010. */
export const up = [
  'ALTER TABLE users ADD COLUMN mfa_secret VARCHAR(255) NULL AFTER mfa_enabled, ADD COLUMN mfa_last_step BIGINT UNSIGNED NULL AFTER mfa_secret',
  table('user_recovery_codes', `user_id BIGINT UNSIGNED NOT NULL, code_hash CHAR(64) NOT NULL, used_at DATETIME(3) NULL, UNIQUE KEY uq_recovery (user_id, code_hash),
    CONSTRAINT fk_recovery_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE`),
];
export const down = ['DROP TABLE IF EXISTS user_recovery_codes', 'ALTER TABLE users DROP COLUMN mfa_secret, DROP COLUMN mfa_last_step'];
