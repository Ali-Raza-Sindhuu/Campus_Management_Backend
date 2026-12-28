import { QueryTypes } from 'sequelize';

/** The letters a university gives most often (docs/13 ST21) and the fee head they are billed under. Real reference data: the office changes the words and fees. */
export const productionSafe = true;
const REGULAR = `This is to certify that {{name}}, child of {{fatherName}}, registration number {{registrationNo}}, is a regular student of {{programme}} at this university.

{{name}} was admitted in {{admitted}} and is now in semester {{semester}}.

This letter is given on the student's own request for this purpose: {{purpose}}.`;
const TYPES = [
  ['BONAFIDE', 'Bonafide letter', REGULAR, 300, ['active'], null, 0],
  ['CHARACTER', 'Character certificate', `This is to certify that {{name}}, child of {{fatherName}}, registration number {{registrationNo}}, has studied {{programme}} at this university since {{admitted}}.

In this time the conduct and character of {{name}} have been good. No disciplinary action stands on the record.

This certificate is given for this purpose: {{purpose}}. We wish {{name}} every success.`, 500, ['active', 'graduated'], null, 1],
  ['ENGLISH', 'English medium certificate', `This is to certify that {{name}}, registration number {{registrationNo}}, is enrolled in {{programme}} at this university.

English is the only language of teaching and of all examinations in this programme.

This certificate is given for this purpose: {{purpose}}.`, 500, ['active', 'graduated'], null, 0],
  ['INTERNSHIP', 'Internship recommendation', `We recommend {{name}}, registration number {{registrationNo}}, for an internship in your organisation.

{{name}} is in semester {{semester}} of {{programme}}, has earned {{credits}} credit hours and holds a CGPA of {{cgpa}} on a scale of 4.00.

Purpose of the internship: {{purpose}}. The university will be thankful for a short report at the end.`, 0, ['active'], 'results', 0],
  ['PROVISIONAL', 'Provisional certificate', `This is to certify that {{name}}, child of {{fatherName}}, registration number {{registrationNo}}, has completed every requirement of {{programme}}.

The degree {{degreeNo}} was conferred on {{conferredOn}} with a CGPA of {{cgpa}} on a scale of 4.00.

This certificate is valid until the original degree is handed over. Purpose: {{purpose}}.`, 1000, ['graduated'], 'degree', 0],
];

export async function run(sequelize) {
  const query = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.INSERT });
  await query(`INSERT INTO fee_heads (code, name, gl_account_id, sort_order) SELECT 'LETTER', 'Letters and certificates', (SELECT id FROM chart_of_accounts WHERE code = '4140'), 90 FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM fee_heads WHERE code = 'LETTER')`);
  for (const [code, name, body, feeAmount, statuses, holdBlock, cleanRecord] of TYPES) {
    await query('INSERT IGNORE INTO letter_types (code, name, body, fee_amount, statuses, hold_block, clean_record) VALUES (:code, :name, :body, :feeAmount, :statuses, :holdBlock, :cleanRecord)',
      { code, name, body, feeAmount, statuses: JSON.stringify(statuses), holdBlock, cleanRecord });
  }
}
