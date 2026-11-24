import { randomUUID } from 'node:crypto';
import { rmdir, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import supertest from 'supertest';
import app from '../src/app.js';
import { hrSequelize } from '../src/db/hrConnection.js';
import { HrCandidate, HrCandidateDocument, HrRequisition } from '../src/models/hr/recruitment.js';
import { isConfiguredDatabaseTestAllowed } from './hrTestDatabase.js';

const configuredDatabaseTestAllowed = isConfiguredDatabaseTestAllowed();
const testSuite = configuredDatabaseTestAllowed ? describe : describe.skip;
const runKey = randomUUID().replaceAll('-', '');
const uploadedPaths: string[] = [];
let requisitionId: number;
let candidateId: number | null = null;
let applicationToken = '';
const email = `candidate-${runKey}@example.invalid`;

testSuite('Recruitment public application workflow', () => {
  beforeAll(async () => {
    if (!configuredDatabaseTestAllowed) throw new Error('Public recruitment tests require CMS_ENABLE_DB_TESTS=true and the configured local non-production database.');
    await hrSequelize.authenticate();
    const requisition = await HrRequisition.findOne({ where: { status: 'OPEN' }, order: [['id', 'DESC']] });
    if (!requisition || !requisition.applicationClosingDate) {
      throw new Error('Run the fictional HR QA seed before public recruitment tests.');
    }
    requisitionId = Number(requisition.id);
  });

  afterAll(async () => {
    if (candidateId) {
      const documents = await HrCandidateDocument.findAll({ where: { candidateId } });
      for (const document of documents) uploadedPaths.push(String(document.filePath));
      await hrSequelize.query(
        'DELETE FROM audit_logs WHERE entity_type = :entityType AND entity_id = :entityId',
        { replacements: { entityType: 'HrCandidate', entityId: String(candidateId) } },
      );
      await HrCandidate.destroy({ where: { id: candidateId } });
    }
    const directories = new Set<string>();
    for (const path of uploadedPaths) {
      const absolutePath = resolve(process.cwd(), 'storage', 'private', path);
      directories.add(dirname(absolutePath));
      try {
        await unlink(absolutePath);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
    }
    for (const directory of directories) {
      try {
        await rmdir(directory);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && ['ENOENT', 'ENOTEMPTY'].includes(String(error.code)))) throw error;
      }
    }
  });

  it('accepts a valid application, stores private documents, and supports token-based tracking and withdrawal', async () => {
    const pdf = Buffer.from('%PDF-1.7\nFictional QA document', 'ascii');
    const applyResponse = await supertest(app)
      .post(`/api/v1/public/hr/recruitment/vacancies/${requisitionId}/applications`)
      .field('firstName', 'Fictional')
      .field('lastName', 'Applicant')
      .field('email', email)
      .field('phone', '+92-300-555-0199')
      .field('privacyConsent', 'true')
      .field('profile', JSON.stringify({
        qualifications: [{
          level: 'PHD',
          degreeTitle: 'Fictional Doctor of Computing',
          fieldOfStudy: 'Fictional Computer Science',
          institution: 'Fictional University',
          endYear: 2022,
          division: 'FIRST',
        }],
        experiences: [],
        publications: [],
      }))
      .field('documentTypes', JSON.stringify(['CV']))
      .attach('documents', pdf, { filename: 'fictional-cv.pdf', contentType: 'application/pdf' })
      .expect(201);

    expect(applyResponse.body.data.applicationNumber).toMatch(/^APP-\d{4}-[A-F0-9]{12}$/);
    expect(applyResponse.body.data.trackingToken).toHaveLength(43);
    applicationToken = applyResponse.body.data.trackingToken;
    const candidate = await HrCandidate.findOne({ where: { email } });
    expect(candidate).not.toBeNull();
    candidateId = Number(candidate?.id);
    expect(candidate?.status).toBe('APPLIED');
    const documents = await HrCandidateDocument.findAll({ where: { candidateId } });
    expect(documents).toHaveLength(1);
    expect(documents[0].verificationStatus).toBe('PENDING');
    uploadedPaths.push(String(documents[0].filePath));

    const statusResponse = await supertest(app)
      .post('/api/v1/public/hr/recruitment/applications/status')
      .send({ trackingToken: applicationToken })
      .expect(200);
    expect(statusResponse.body.data.status).toBe('APPLIED');

    const duplicateResponse = await supertest(app)
      .post(`/api/v1/public/hr/recruitment/vacancies/${requisitionId}/applications`)
      .field('firstName', 'Duplicate')
      .field('lastName', 'Applicant')
      .field('email', email)
      .field('phone', '+92-300-555-0199')
      .field('privacyConsent', 'true')
      .field('profile', JSON.stringify({
        qualifications: [{
          level: 'PHD',
          degreeTitle: 'Fictional Doctor of Computing',
          fieldOfStudy: 'Fictional Computer Science',
          institution: 'Fictional University',
          endYear: 2022,
        }],
      }))
      .expect(409);
    expect(duplicateResponse.body.message).toMatch(/already exists/i);

    const withdrawResponse = await supertest(app)
      .post('/api/v1/public/hr/recruitment/applications/withdraw')
      .send({ trackingToken: applicationToken, reason: 'Fictional applicant withdrawal request.' })
      .expect(200);
    expect(withdrawResponse.body.data.status).toBe('WITHDRAWN');
  });

  it('rejects invalid file signatures and applications without privacy consent', async () => {
    const invalidFile = await supertest(app)
      .post(`/api/v1/public/hr/recruitment/vacancies/${requisitionId}/applications`)
      .field('firstName', 'Invalid')
      .field('lastName', 'Document')
      .field('email', `invalid-${runKey}@example.invalid`)
      .field('phone', '+92-300-555-0198')
      .field('privacyConsent', 'true')
      .field('profile', JSON.stringify({
        qualifications: [{
          level: 'PHD',
          degreeTitle: 'Fictional Doctorate',
          fieldOfStudy: 'Fictional Studies',
          institution: 'Fictional University',
          endYear: 2022,
        }],
      }))
      .attach('documents', Buffer.from('not a PDF'), { filename: 'invalid.pdf', contentType: 'application/pdf' })
      .expect(400);
    expect(invalidFile.body.message).toMatch(/does not match/i);

    const noConsent = await supertest(app)
      .post(`/api/v1/public/hr/recruitment/vacancies/${requisitionId}/applications`)
      .field('firstName', 'No')
      .field('lastName', 'Consent')
      .field('email', `consent-${runKey}@example.invalid`)
      .field('phone', '+92-300-555-0197')
      .field('profile', JSON.stringify({
        qualifications: [{
          level: 'PHD',
          degreeTitle: 'Fictional Doctorate',
          fieldOfStudy: 'Fictional Studies',
          institution: 'Fictional University',
          endYear: 2022,
        }],
      }))
      .expect(400);
    expect(noConsent.body.message).toBe('Invalid request');
  });
});
