import { table } from '../sql.js';

/** Photos of a maintenance request: the problem, and the finished work (docs/13 §3.0 CA12). */
export const up = [
  table('maintenance_photos', `request_id BIGINT UNSIGNED NOT NULL, kind VARCHAR(10) NOT NULL, file_id BIGINT UNSIGNED NOT NULL, created_by BIGINT UNSIGNED NOT NULL,
    KEY idx_photo_request (request_id, id), CONSTRAINT fk_photo_request FOREIGN KEY (request_id) REFERENCES maintenance_requests (id),
    CONSTRAINT fk_photo_file FOREIGN KEY (file_id) REFERENCES files (id), CONSTRAINT fk_photo_creator FOREIGN KEY (created_by) REFERENCES users (id)`),
];
export const down = ['DROP TABLE IF EXISTS maintenance_photos'];
