import type { Request, Response } from 'express';
import { z } from 'zod';
import { getHrDatabaseName, isHrmsDevelopmentDatabase } from '../../../../db/hrConnection.js';
import { HrQaRequirement, HrQaRun, HrQaResult } from '../models/qa.js';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

const HR_MODULE_REQUIREMENTS: Array<{ moduleCode: string; requirementKey: string; title: string; requirementText: string }> = [
  { moduleCode: 'recruitment-requisitions', requirementKey: 'REQ-LIFECYCLE', title: 'Complete requisition lifecycle', requirementText: 'Create, submit, correct, approve, reject, open, fill, close and cancel requisitions with server-side transition validation.' },
  { moduleCode: 'recruitment-requisitions', requirementKey: 'REQ-APPROVAL-HISTORY', title: 'Approval history and configurable chain', requirementText: 'Record stage decisions, approver, timestamp and remarks without duplicate approvals.' },
  { moduleCode: 'recruitment-requisitions', requirementKey: 'REQ-HEADCOUNT', title: 'Strict and advisory headcount validation', requirementText: 'Validate position headcount and concurrent requisition volume transactionally.' },
  { moduleCode: 'recruitment-requisitions', requirementKey: 'REQ-PERMISSIONS', title: 'Role and department scope security', requirementText: 'Enforce permissions, department scope, requester separation and approval authority.' },
  { moduleCode: 'recruitment-requisitions', requirementKey: 'REQ-FRONTEND', title: 'Frontend requisition functionality', requirementText: 'Provide listing, form, detail, timeline and workflow actions using live APIs.' },
];

function ensureQaEnabled(): void {
  if (!isHrmsDevelopmentDatabase) {
    throw new HrError('HR QA dashboard is available only on the local CMS development database', 404);
  }
}

async function ensureRequirements(): Promise<void> {
  for (const requirement of HR_MODULE_REQUIREMENTS) {
    await HrQaRequirement.findOrCreate({
      where: { moduleCode: requirement.moduleCode, requirementKey: requirement.requirementKey },
      defaults: requirement,
    });
  }
}

export async function getHrQaOverviewHandler(_request: Request, response: Response): Promise<void> {
  ensureQaEnabled();
  await ensureRequirements();
  const [requirements, runs] = await Promise.all([
    HrQaRequirement.findAll({ order: [['moduleCode', 'ASC'], ['requirementKey', 'ASC']] }),
    HrQaRun.findAll({ order: [['startedAt', 'DESC']], limit: 25 }),
  ]);
  const results = runs.length
    ? await HrQaResult.findAll({ where: { runId: runs.map((run) => run.id) }, order: [['createdAt', 'DESC']] })
    : [];
  const latestRunResults = runs.length
    ? results.filter((result) => Number(result.runId) === Number(runs[0].id))
    : [];
  const latestSummary = runs[0]?.summary && typeof runs[0].summary === 'object'
    ? runs[0].summary as Record<string, unknown>
    : {};
  const verified = requirements.filter((row) => row.verificationStatus === 'VERIFIED').length;
  const modules = [...new Set(requirements.map((row) => row.moduleCode))];
  const countResults = (status: string) => latestRunResults.filter((result) => result.status === status).length;
  ok(response, 'HR QA overview retrieved', {
    environment: 'LOCAL_CMS_DEVELOPMENT_DATABASE',
    databaseName: getHrDatabaseName(),
    requirements: requirements.map((row) => row.toJSON()),
    recentRuns: runs.map((row) => row.toJSON()),
    recentResults: results.map((row) => row.toJSON()),
    summary: {
      moduleCount: modules.length,
      requirementCount: requirements.length,
      verifiedCount: verified,
      pendingCount: requirements.length - verified,
      runCount: runs.length,
      passedTestCount: Number(latestSummary.passedTests ?? countResults('PASSED')),
      failedTestCount: Number(latestSummary.failedTests ?? countResults('FAILED')),
      blockedRequirementCount: Number(latestSummary.blockedRequirementCount ?? requirements.filter((row) => row.verificationStatus === 'BLOCKED').length),
    },
  });
}

export async function createHrQaRunHandler(request: Request, response: Response): Promise<void> {
  ensureQaEnabled();
  const data = parseBody(z.object({
    moduleCode: z.string().trim().min(1).max(60),
    runLabel: z.string().trim().min(1).max(150),
    mockAdapters: z.record(z.string(), z.boolean()).optional(),
  }).strict(), request.body);
  const run = await HrQaRun.create({
    moduleCode: data.moduleCode,
    runLabel: data.runLabel,
    environment: 'TEST',
    status: 'RUNNING',
    initiatedBy: request.authenticatedUser?.id ?? null,
    mockAdapters: data.mockAdapters ?? {},
    summary: {},
    startedAt: new Date(),
  });
  created(response, 'HR QA run created', run.toJSON());
}

export async function completeHrQaRunHandler(request: Request, response: Response): Promise<void> {
  ensureQaEnabled();
  const id = paramId(request);
  const data = parseBody(z.object({
    status: z.enum(['PASSED', 'FAILED', 'BLOCKED']),
    summary: z.record(z.string(), z.any()).optional(),
  }).strict(), request.body);
  const run = await HrQaRun.findByPk(id);
  if (!run) throw new HrError('QA run not found', 404);
  await run.update({ status: data.status, summary: data.summary ?? {}, completedAt: new Date() });
  ok(response, 'HR QA run completed', run.toJSON());
}

export async function submitHrQaResultHandler(request: Request, response: Response): Promise<void> {
  ensureQaEnabled();
  const runId = paramId(request);
  const data = parseBody(z.object({
    requirementKey: z.string().trim().min(1).max(100),
    testFile: z.string().trim().max(255).nullable().optional(),
    testName: z.string().trim().max(255).nullable().optional(),
    status: z.enum(['PASSED', 'FAILED', 'SKIPPED', 'BLOCKED']),
    evidence: z.record(z.string(), z.any()).optional(),
    durationMs: z.number().int().min(0).optional(),
  }).strict(), request.body);
  const run = await HrQaRun.findByPk(runId);
  if (!run) throw new HrError('QA run not found', 404);
  const [result] = await HrQaResult.findOrCreate({
    where: { runId, requirementKey: data.requirementKey },
    defaults: {
      runId,
      requirementKey: data.requirementKey,
      testFile: data.testFile ?? null,
      testName: data.testName ?? null,
      status: data.status,
      evidence: data.evidence ?? {},
      durationMs: data.durationMs ?? null,
    },
  });
  await result.update({
    testFile: data.testFile ?? null,
    testName: data.testName ?? null,
    status: data.status,
    evidence: data.evidence ?? {},
    durationMs: data.durationMs ?? null,
  });
  const requirement = await HrQaRequirement.findOne({ where: { moduleCode: run.moduleCode, requirementKey: data.requirementKey } });
  if (requirement) {
    await requirement.update({
      verificationStatus: data.status === 'FAILED' || data.status === 'BLOCKED' ? 'BLOCKED' : 'PARTIAL',
      testFile: data.testFile ?? null,
      testName: data.testName ?? null,
      evidence: data.evidence ?? {},
    });
  }
  created(response, 'HR QA result recorded', result.toJSON());
}

export async function getHrQaRunHandler(request: Request, response: Response): Promise<void> {
  ensureQaEnabled();
  const id = paramId(request);
  const run = await HrQaRun.findByPk(id);
  if (!run) throw new HrError('QA run not found', 404);
  const results = await HrQaResult.findAll({ where: { runId: id }, order: [['requirementKey', 'ASC']] });
  ok(response, 'HR QA run retrieved', { run: run.toJSON(), results: results.map((row) => row.toJSON()) });
}

export async function listHrQaMockAdaptersHandler(_request: Request, response: Response): Promise<void> {
  ensureQaEnabled();
  ok(response, 'HR QA mock adapters retrieved', [
    { code: 'academic-management', name: 'Academic Management dependency', status: 'MOCK_REQUIRED', enabledByDefault: true },
    { code: 'finance', name: 'Finance dependency', status: 'MOCK_REQUIRED', enabledByDefault: true },
    { code: 'lms', name: 'Learning Management dependency', status: 'MOCK_REQUIRED', enabledByDefault: true },
    { code: 'employee-management', name: 'Employee Management dependency', status: 'MOCK', enabledByDefault: false },
  ]);
}
