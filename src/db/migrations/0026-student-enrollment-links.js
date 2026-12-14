/** Close the Admissions → SIS durable link after both owning tables exist. */
export const up = [
  `ALTER TABLE admission_enrollment_handoffs
    ADD UNIQUE KEY uq_enrollment_handoff_student (provisioned_student_id),
    ADD CONSTRAINT fk_enrollment_handoff_student FOREIGN KEY (provisioned_student_id) REFERENCES students(id)`,
];
export const down = [
  'ALTER TABLE admission_enrollment_handoffs DROP FOREIGN KEY fk_enrollment_handoff_student, DROP INDEX uq_enrollment_handoff_student',
];
