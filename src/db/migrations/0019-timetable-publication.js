/** Record the publication state used by A-226 timetable administration. */
export const up = [`ALTER TABLE terms ADD COLUMN timetable_published TINYINT(1) NOT NULL DEFAULT 0 AFTER result_publish_on`];
