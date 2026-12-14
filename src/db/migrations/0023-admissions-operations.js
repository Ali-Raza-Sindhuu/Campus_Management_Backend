/** Test venue bookings, interview scoring and lead activity log (docs/02 §M06). */
export const up = [
  `CREATE TABLE room_bookings (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    room_id BIGINT UNSIGNED NOT NULL,
    starts_at DATETIME(3) NOT NULL,
    ends_at DATETIME(3) NOT NULL,
    booking_type VARCHAR(30) NOT NULL,
    source_type VARCHAR(60) NOT NULL,
    source_id BIGINT UNSIGNED NOT NULL,
    title VARCHAR(190) NOT NULL,
    booked_by BIGINT UNSIGNED NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    INDEX idx_room_booking_overlap (room_id, starts_at, ends_at, status),
    CONSTRAINT fk_room_booking_room FOREIGN KEY (room_id) REFERENCES rooms(id),
    CONSTRAINT fk_room_booking_user FOREIGN KEY (booked_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE admission_interview_scores (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    interview_id BIGINT UNSIGNED NOT NULL,
    criterion VARCHAR(100) NOT NULL,
    score DECIMAL(5,2) NOT NULL,
    remarks VARCHAR(500) NULL,
    scored_by BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_interview_score_criterion (interview_id,criterion),
    CONSTRAINT fk_ais_interview FOREIGN KEY (interview_id) REFERENCES admission_interviews(id) ON DELETE CASCADE,
    CONSTRAINT fk_ais_user FOREIGN KEY (scored_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE admission_lead_events (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT UNSIGNED NOT NULL,
    actor_user_id BIGINT UNSIGNED NULL,
    action VARCHAR(40) NOT NULL,
    note VARCHAR(1000) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_ale_lead FOREIGN KEY (lead_id) REFERENCES admission_leads(id) ON DELETE CASCADE,
    CONSTRAINT fk_ale_user FOREIGN KEY (actor_user_id) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
export const down = ['DROP TABLE admission_lead_events','DROP TABLE admission_interview_scores','DROP TABLE room_bookings'];
