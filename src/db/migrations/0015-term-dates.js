/** Complete the A-221 term schedule fields specified in docs/02 and docs/13. */
export const up = [
  `ALTER TABLE terms
    ADD COLUMN classes_start_on DATE NULL AFTER ends_on,
    ADD COLUMN classes_end_on DATE NULL AFTER classes_start_on,
    ADD COLUMN midterm_start DATE NULL AFTER classes_end_on,
    ADD COLUMN midterm_end DATE NULL AFTER midterm_start,
    ADD COLUMN final_start DATE NULL AFTER midterm_end,
    ADD COLUMN final_end DATE NULL AFTER final_start,
    ADD COLUMN result_publish_on DATE NULL AFTER final_end`,
];
