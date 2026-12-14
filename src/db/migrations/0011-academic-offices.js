/** M04 Academic Catalogue — office rooms for faculties and departments (docs/02 M04, P1a note). */
export const up = [
  `ALTER TABLE faculties ADD COLUMN office_room_id BIGINT UNSIGNED NULL AFTER dean_title,
    ADD CONSTRAINT fk_faculties_office_room FOREIGN KEY (office_room_id) REFERENCES rooms(id)`,
  `ALTER TABLE departments ADD COLUMN office_room_id BIGINT UNSIGNED NULL AFTER hod_name,
    ADD CONSTRAINT fk_departments_office_room FOREIGN KEY (office_room_id) REFERENCES rooms(id)`,
];
