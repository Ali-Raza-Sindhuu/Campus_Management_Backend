/** Application fee workflow state; payment execution is owned by Finance. */
export const up = [
  "ALTER TABLE admission_applications ADD COLUMN fee_status VARCHAR(20) NOT NULL DEFAULT 'unpaid' AFTER is_international, ADD COLUMN fee_reference VARCHAR(80) NULL AFTER fee_status",
];
export const down = ["ALTER TABLE admission_applications DROP COLUMN fee_reference, DROP COLUMN fee_status"];
