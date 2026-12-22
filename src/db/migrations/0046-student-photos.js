/**
 * Student photos — docs/13 ST19. The photo is a private file (files table, disk `private`), served only through
 * authenticated routes: staff with students.students.view, and the student themselves. Never under /media.
 */
export const up = [
  `ALTER TABLE students ADD COLUMN photo_file_id BIGINT UNSIGNED NULL AFTER blood_group,
    ADD CONSTRAINT fk_students_photo FOREIGN KEY (photo_file_id) REFERENCES files(id) ON DELETE SET NULL`,
];

export const down = [
  'ALTER TABLE students DROP FOREIGN KEY fk_students_photo, DROP COLUMN photo_file_id',
];
