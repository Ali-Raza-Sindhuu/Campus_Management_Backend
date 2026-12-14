/** Separate staff-only follow-up notes from the public inquiry message. */
export const up = ["ALTER TABLE admission_leads ADD COLUMN notes VARCHAR(2000) NULL AFTER message"];
export const down = ["ALTER TABLE admission_leads DROP COLUMN notes"];
