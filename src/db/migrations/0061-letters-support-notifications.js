import { table } from '../sql.js';

/** Student letters (docs/13 §8.0 ST21–ST25), support tickets (§13.2 TK1–TK6) and personal notifications (§13.3 NT1–NT3). */
export const up = [
  table('letter_types', `code VARCHAR(20) NOT NULL UNIQUE, name VARCHAR(120) NOT NULL, body TEXT NOT NULL, fee_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    statuses JSON NOT NULL, hold_block VARCHAR(20) NULL, clean_record TINYINT(1) NOT NULL DEFAULT 0, status VARCHAR(20) NOT NULL DEFAULT 'active', version INT UNSIGNED NOT NULL DEFAULT 1`),
  table('student_letters', `public_id CHAR(26) NOT NULL UNIQUE, letter_no VARCHAR(20) NOT NULL UNIQUE, student_id BIGINT UNSIGNED NOT NULL, letter_type_id BIGINT UNSIGNED NOT NULL,
    purpose VARCHAR(240) NOT NULL, addressed_to VARCHAR(160) NULL, status VARCHAR(20) NOT NULL DEFAULT 'requested', body TEXT NULL, verify_code CHAR(8) NOT NULL, invoice_id BIGINT UNSIGNED NULL,
    created_by BIGINT UNSIGNED NULL, decided_by BIGINT UNSIGNED NULL, decided_at DATETIME(3) NULL, note VARCHAR(500) NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
    KEY idx_letter_status (status, created_at), KEY idx_letter_student (student_id),
    CONSTRAINT fk_letter_student FOREIGN KEY (student_id) REFERENCES students (id), CONSTRAINT fk_letter_type FOREIGN KEY (letter_type_id) REFERENCES letter_types (id),
    CONSTRAINT fk_letter_invoice FOREIGN KEY (invoice_id) REFERENCES invoices (id), CONSTRAINT fk_letter_creator FOREIGN KEY (created_by) REFERENCES users (id), CONSTRAINT fk_letter_decider FOREIGN KEY (decided_by) REFERENCES users (id)`),
  table('support_tickets', `public_id CHAR(26) NOT NULL UNIQUE, ticket_no VARCHAR(20) NOT NULL UNIQUE, requester_id BIGINT UNSIGNED NOT NULL, category VARCHAR(20) NOT NULL, subject VARCHAR(160) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open', assigned_to BIGINT UNSIGNED NULL, last_message_at DATETIME(3) NOT NULL, closed_by BIGINT UNSIGNED NULL, closed_at DATETIME(3) NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
    KEY idx_ticket_inbox (status, category, last_message_at), KEY idx_ticket_requester (requester_id),
    CONSTRAINT fk_ticket_requester FOREIGN KEY (requester_id) REFERENCES users (id), CONSTRAINT fk_ticket_assignee FOREIGN KEY (assigned_to) REFERENCES users (id), CONSTRAINT fk_ticket_closer FOREIGN KEY (closed_by) REFERENCES users (id)`),
  table('support_ticket_messages', `ticket_id BIGINT UNSIGNED NOT NULL, author_id BIGINT UNSIGNED NOT NULL, kind VARCHAR(12) NOT NULL, body TEXT NOT NULL, file_id BIGINT UNSIGNED NULL,
    KEY idx_ticket_message (ticket_id, id), CONSTRAINT fk_message_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets (id), CONSTRAINT fk_message_author FOREIGN KEY (author_id) REFERENCES users (id),
    CONSTRAINT fk_message_file FOREIGN KEY (file_id) REFERENCES files (id)`),
  table('notifications', `user_id BIGINT UNSIGNED NOT NULL, portal VARCHAR(10) NOT NULL, category VARCHAR(30) NOT NULL, title VARCHAR(160) NOT NULL, body VARCHAR(400) NULL, link VARCHAR(200) NULL, read_at DATETIME(3) NULL,
    KEY idx_notification_reader (user_id, portal, id), CONSTRAINT fk_notification_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE`),
];
export const down = ['notifications', 'support_ticket_messages', 'support_tickets', 'student_letters', 'letter_types'].map((name) => `DROP TABLE IF EXISTS ${name}`);
