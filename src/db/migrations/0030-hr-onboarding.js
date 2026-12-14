import { table } from '../sql.js';

/** A-706 onboarding checklist and task progress for employee records. */
export const up = [
  table('onboarding_checklists', `employee_id BIGINT UNSIGNED NOT NULL UNIQUE,
    status ENUM('in_progress','completed') NOT NULL DEFAULT 'in_progress', completed_at DATETIME(3) NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    CONSTRAINT fk_onboarding_checklist_employee FOREIGN KEY(employee_id) REFERENCES employees(id)`),
  table('onboarding_tasks', `checklist_id BIGINT UNSIGNED NOT NULL, task_code VARCHAR(40) NOT NULL,
    title VARCHAR(160) NOT NULL, status ENUM('pending','completed','skipped') NOT NULL DEFAULT 'pending',
    note VARCHAR(1000) NULL, completed_by BIGINT UNSIGNED NULL, completed_at DATETIME(3) NULL,
    sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0, version INT UNSIGNED NOT NULL DEFAULT 1,
    UNIQUE KEY uq_onboarding_task_code(checklist_id,task_code),
    CONSTRAINT fk_onboarding_task_checklist FOREIGN KEY(checklist_id) REFERENCES onboarding_checklists(id) ON DELETE CASCADE,
    CONSTRAINT fk_onboarding_task_user FOREIGN KEY(completed_by) REFERENCES users(id)`),
];

export const down = ['DROP TABLE onboarding_tasks','DROP TABLE onboarding_checklists'];
