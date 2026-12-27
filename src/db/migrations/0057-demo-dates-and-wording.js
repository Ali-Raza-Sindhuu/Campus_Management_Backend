/**
 * Corrects demo data on databases seeded before 2026-12-26 (docs/02 §1): the Spring 2027 cycle was stored in local time, so it closed
 * on 21 January in Karachi while every notice says 20 January, and the About text claimed more programmes than the catalogue has.
 * Rows somebody has edited since keep their own values.
 */
const swap = (from, to) => `UPDATE institution_profile SET about = REPLACE(about, '${from}', '${to}') WHERE about LIKE '%${from}%'`;
export const up = [
  "UPDATE admission_cycles SET closes_at = '2027-01-20 18:59:59' WHERE code = 'SP27' AND closes_at = '2027-01-20 23:59:59'",
  "UPDATE admission_cycles SET opens_at = '2026-11-30 19:00:00' WHERE code = 'SP27' AND opens_at = '2026-12-01 00:00:00'",
  swap('more than thirty programmes', 'fourteen programmes'),
];
export const down = [
  "UPDATE admission_cycles SET closes_at = '2027-01-20 23:59:59' WHERE code = 'SP27' AND closes_at = '2027-01-20 18:59:59'",
  "UPDATE admission_cycles SET opens_at = '2026-12-01 00:00:00' WHERE code = 'SP27' AND opens_at = '2026-11-30 19:00:00'",
  swap('fourteen programmes', 'more than thirty programmes'),
];
