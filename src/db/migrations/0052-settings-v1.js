/** Settings v3.8 — docs/13 §14.1 rules ST1–ST5: versions for safe editing, and the texts printed on documents. */
export const up = [
  'ALTER TABLE settings ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER description',
  'ALTER TABLE institution_profile ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER currency',
  `INSERT IGNORE INTO settings (\`key\`, value, module, description) VALUES ('document.texts', '{"examSigner":"Controller of Examinations","slipNote":"Bring this slip and your student ID card to every paper. Barred papers may not be attempted.","transcriptNote":"Grades on the HEC 4.00 scale.","idCardNote":"Carry it on campus and show it on request. It is not transferable. If found, please return it to the Registrar’s office","idCardSigner":"Registrar"}', 'settings', 'Texts and signatures on printed documents')`,
];
export const down = ["DELETE FROM settings WHERE `key` = 'document.texts'", 'ALTER TABLE institution_profile DROP COLUMN version', 'ALTER TABLE settings DROP COLUMN version'];
