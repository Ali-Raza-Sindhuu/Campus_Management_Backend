import { readFile } from 'node:fs/promises';
import { changeApplicationStatus, verifyApplicationDocument } from '../../modules/admissions/applications.service.js';
import { uploadDocument } from '../../modules/admissions/applicant.service.js';
import { allocateTestCandidates, publishTestSession } from '../../modules/admissions/operations.service.js';
import { demoPasswordHash, demoTools } from './demo.js';

/**
 * The applicant's own side (docs/13 AD16–AD21): every demo applicant can sign in at /apply/login with the demo password, scans wait for
 * the check, and the next entry test has published roll-number slips. Every step of the account is shown by one of them.
 */
export const productionSafe = false;
const SCANS = { CNIC: 'cnic', MATRIC_DMC: 'matric', INTER_DMC: 'intermediate', PHOTO: 'photo', DOMICILE: 'domicile' };
const scan = (code) => readFile(new URL(`../content/scans/${SCANS[code]}.jpg`, import.meta.url));

export async function run(sequelize) {
  const { rows, one, exec, actor, part } = demoTools(sequelize, 'applicant portal');
  const officer = await actor('admissions.officer'); const manager = await actor('admissions.manager');
  const demo = "email LIKE '%@demo.northbridge.edu.pk'";
  await exec(`UPDATE applicant_accounts SET password_hash = :hash, status = 'active', must_change_password = 0 WHERE ${demo}`, { hash: await demoPasswordHash() });

  await part('scans of the applicants', 'files', async () => {
    const people = await rows(`SELECT a.id, a.public_id, a.status, a.applicant_account_id AS account_id FROM admission_applications a JOIN applicant_accounts ac ON ac.id = a.applicant_account_id
      WHERE ac.${demo} AND a.status IN ('submitted', 'under_scrutiny', 'correction_requested') AND a.fee_status = 'paid' ORDER BY a.id`);
    let files = 0;
    for (const [index, person] of people.entries()) {
      if (person.status === 'submitted' && index % 2) continue; // somebody still has to upload
      const documents = await rows("SELECT d.id, t.code FROM admission_application_documents d JOIN admission_document_types t ON t.id = d.document_type_id WHERE d.application_id = :id AND d.status = 'pending'", { id: person.id });
      for (const document of documents.filter((row) => SCANS[row.code])) {
        const buffer = await scan(document.code);
        await uploadDocument({ accountId: Number(person.account_id) }, person.public_id, Number(document.id), { buffer, size: buffer.length, originalname: `${SCANS[document.code]}.jpg` }, {});
        files += 1;
      }
    }
    return files;
  }, "owner_type = 'admission_document'");

  await part('roll-number slips of the next entry test', 'admission_test_candidates', async () => {
    const waiting = await rows(`SELECT a.id FROM admission_applications a JOIN applicant_accounts ac ON ac.id = a.applicant_account_id WHERE ac.${demo} AND a.status = 'under_scrutiny' AND a.fee_status = 'paid' ORDER BY a.id LIMIT 2`);
    for (const { id } of waiting) {
      for (const document of await rows("SELECT id, version FROM admission_application_documents WHERE application_id = :id AND status <> 'verified'", { id })) await verifyApplicationDocument(Number(id), Number(document.id), { status: 'verified', remarks: null, isPublicRemark: false, version: Number(document.version) }, officer);
      await changeApplicationStatus(Number(id), 'mark_eligible', { note: 'Documents are complete. You can sit the entry test.', isPublic: true }, officer);
    }
    const session = await one("SELECT id FROM admission_test_sessions WHERE status = 'scheduled' AND starts_at > NOW() ORDER BY starts_at LIMIT 1");
    if (!session) return 'no test is planned';
    const { candidates } = await allocateTestCandidates(Number(session.id), manager);
    await publishTestSession(Number(session.id), 'roll_slips', manager);
    return candidates.length;
  }, "session_id IN (SELECT id FROM admission_test_sessions WHERE status IN ('scheduled', 'roll_slips_published') AND starts_at > NOW())");
}
