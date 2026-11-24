import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import supertest from 'supertest';
import app from '../src/app.js';
import { hrSequelize } from '../src/db/hrConnection.js';
import {
  HrCandidate,
  HrCandidateNotification,
  HrCandidateStageHistory,
  HrOffer,
  HrOnboardingTask,
  HrOnboardingTemplate,
  HrRequisition,
} from '../src/models/hr/recruitment.js';
import type { Row } from '../src/models/hr/define.js';
import { isConfiguredDatabaseTestAllowed } from './hrTestDatabase.js';

const configuredDatabaseTestAllowed = isConfiguredDatabaseTestAllowed();
const testSuite = configuredDatabaseTestAllowed ? describe : describe.skip;
const runKey = randomUUID().replaceAll('-', '');
const createdCandidateIds: number[] = [];
const createdOfferIds: number[] = [];
let requisition: Row;
let template: Row;

async function createIssuedOffer(expiresOn: string) {
  const candidate = await HrCandidate.create({
    requisitionId: Number(requisition.id),
    applicationNumber: `QA-OFFER-${runKey.slice(0, 20)}-${createdCandidateIds.length}`,
    firstName: 'Fictional',
    lastName: 'Offer Candidate',
    email: `offer-${runKey}-${createdCandidateIds.length}@example.invalid`,
    phone: '+92-300-555-0111',
    source: 'FICTIONAL_HR_QA',
    status: 'OFFERED',
  });
  const candidateId = Number(candidate.id);
  createdCandidateIds.push(candidateId);
  const token = randomBytes(32).toString('base64url');
  const offer = await HrOffer.create({
    candidateId,
    designationId: Number(requisition.designationId),
    gradeId: requisition.gradeId == null ? null : Number(requisition.gradeId),
    startDate: '2099-12-15',
    expiresOn,
    proposedSalary: 123000,
    status: 'ISSUED',
    onboardingTemplateId: Number(template.id),
    offerTokenHash: createHash('sha256').update(token).digest('hex'),
  });
  createdOfferIds.push(Number(offer.id));
  return { candidateId, offerId: Number(offer.id), token };
}

testSuite('Recruitment offer and onboarding workflow', () => {
  beforeAll(async () => {
    if (!configuredDatabaseTestAllowed) throw new Error('Offer workflow tests require CMS_ENABLE_DB_TESTS=true and the configured local non-production database.');
    await hrSequelize.authenticate();
    const openRequisition = await HrRequisition.findOne({ where: { status: 'OPEN' }, order: [['id', 'DESC']] });
    const onboardingTemplate = await HrOnboardingTemplate.findOne({ where: { code: 'QA-ONBOARDING' } });
    if (!openRequisition || !onboardingTemplate) throw new Error('Run the fictional HR QA seed before offer tests.');
    requisition = openRequisition;
    template = onboardingTemplate;
  });

  afterAll(async () => {
    if (createdCandidateIds.length) {
      await HrCandidateNotification.destroy({ where: { candidateId: createdCandidateIds } });
      await HrCandidateStageHistory.destroy({ where: { candidateId: createdCandidateIds } });
      await HrOnboardingTask.destroy({ where: { candidateId: createdCandidateIds } });
    }
    if (createdOfferIds.length) {
      await hrSequelize.query(
        'DELETE FROM audit_logs WHERE entity_type = :entityType AND entity_id IN (:ids)',
        { replacements: { entityType: 'HrOffer', ids: createdOfferIds.map(String) } },
      );
      await HrOffer.destroy({ where: { id: createdOfferIds } });
    }
    if (createdCandidateIds.length) await HrCandidate.destroy({ where: { id: createdCandidateIds } });
  });

  it('accepts a valid offer once and creates the configured candidate onboarding tasks', async () => {
    const { candidateId, offerId, token } = await createIssuedOffer('2099-11-15');

    const response = await supertest(app)
      .post(`/api/v1/public/hr/recruitment/offers/${token}/decision`)
      .send({ decision: 'ACCEPT' })
      .expect(200);
    expect(response.body.data.status).toBe('ACCEPTED');
    expect((await HrOffer.findByPk(offerId))?.status).toBe('ACCEPTED');
    expect((await HrCandidate.findByPk(candidateId))?.status).toBe('ONBOARDING');
    expect(await HrOnboardingTask.count({ where: { candidateId } })).toBe((template.items as unknown[]).length);
    expect(await HrCandidateNotification.count({ where: { candidateId, eventType: 'OFFER_ACCEPT' } })).toBe(1);
    const [auditRows] = await hrSequelize.query(
      'SELECT id FROM audit_logs WHERE action = :action AND entity_type = :entityType AND entity_id = :entityId',
      { replacements: { action: 'HR_RECRUITMENT_OFFER_ACCEPT', entityType: 'HrOffer', entityId: String(offerId) } },
    );
    expect(auditRows).toHaveLength(1);
    await supertest(app)
      .post(`/api/v1/public/hr/recruitment/offers/${token}/decision`)
      .send({ decision: 'ACCEPT' })
      .expect(404);
  });

  it('marks an expired offer as expired and prevents candidate acceptance', async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const expiresOn = yesterday.toISOString().slice(0, 10);
    const { candidateId, offerId, token } = await createIssuedOffer(expiresOn);

    await supertest(app)
      .post(`/api/v1/public/hr/recruitment/offers/${token}/decision`)
      .send({ decision: 'ACCEPT' })
      .expect(409);

    expect((await HrOffer.findByPk(offerId))?.status).toBe('EXPIRED');
    expect((await HrCandidate.findByPk(candidateId))?.status).toBe('OFFER_DECLINED');
  });
});
