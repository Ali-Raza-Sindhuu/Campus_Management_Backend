import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config } from '../config/env.js';
import { sequelize } from './connection.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';
import { HrQaRequirement, HrQaResult, HrQaRun } from '../models/hr/qa.js';

type AssertionResult = { title: string; status: string; duration?: number; ancestorTitles?: string[] };
type ReporterResult = {
  testResults: Array<{ name: string; status: string; assertionResults: AssertionResult[] }>;
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
};

const REQUIREMENT_TESTS: Record<string, { patterns: string[]; fullyCovered: boolean }> = {
  'REQ-LIFECYCLE': {
    patterns: [
      'preserves decision history when a returned requisition is resubmitted and approved again',
      'allows submit only from DRAFT and resubmit only after correction',
      'rejects approval from a draft and cancellation from a filled requisition',
      'allows resubmit only after correction and open only after approval',
    ],
    fullyCovered: false,
  },
  'REQ-APPROVAL-HISTORY': {
    patterns: ['preserves decision history when a returned requisition is resubmitted and approved again'],
    fullyCovered: true,
  },
  'REQ-APPROVAL-INBOX': {
    patterns: [
      'routes HOD, Dean, then HR Manager, records decisions and targets in-app notifications to each approver',
      'persists a blocked routing error instead of skipping a missing HOD assignment',
      'preserves returned history on resubmission and prevents empty rejection reasons and duplicate decisions',
      'blocks self-approval when the requester is also the configured department head',
    ],
    fullyCovered: true,
  },
  'REQ-HEADCOUNT': {
    patterns: [
      'blocks strict excess headcount but permits advisory excess with recorded warnings',
      'serializes competing strict submissions against the same authorized headcount',
    ],
    fullyCovered: true,
  },
  'REQ-PERMISSIONS': {
    patterns: [
      'requires authentication for all requisition decisions',
      'preserves decision history when a returned requisition is resubmitted and approved again',
      'grants configured department heads the permission required by the default approval stage',
    ],
    fullyCovered: false,
  },
  'REQ-FRONTEND': { patterns: [], fullyCovered: false },
};

function assertDevelopmentDatabase(): void {
  if (process.env.CMS_ENABLE_DB_TESTS !== 'true') {
    throw new Error('Set CMS_ENABLE_DB_TESTS=true to run HR QA against the configured CMS database.');
  }
  if (config.nodeEnv === 'production' || !isLocalDevelopmentDatabase()) {
    throw new Error('HR QA is permitted only against the configured local non-production CMS database.');
  }
}

async function run(): Promise<void> {
  assertDevelopmentDatabase();
  await sequelize.authenticate();
  console.log(`Running HR QA against configured database ${config.database.name} at ${config.database.host}:${config.database.port}.`);
  const run = await HrQaRun.create({
    moduleCode: 'recruitment-requisitions',
    runLabel: `Recruitment QA ${new Date().toISOString()}`,
    environment: 'DEVELOPMENT',
    status: 'RUNNING',
    initiatedBy: null,
    mockAdapters: { academicManagement: true, finance: true, lms: true },
    summary: {},
    startedAt: new Date(),
  });

  const reportPath = join(tmpdir(), `hr-qa-${randomUUID()}.json`);
  try {
    const child = spawnSync(process.execPath, [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--maxWorkers=1',
      'tests/hr-requisition-workflow.test.ts',
      'tests/hr-recruitment-db.test.ts',
      'tests/hr-approval-inbox-db.test.ts',
      '--reporter=json',
      '--outputFile',
      reportPath,
    ], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
      },
      maxBuffer: 20 * 1024 * 1024,
      timeout: 300_000,
    });

    const reporter = JSON.parse(await readFile(reportPath, 'utf8')) as ReporterResult;
    const assertions = reporter.testResults.flatMap((suite) => suite.assertionResults.map((assertion) => ({
      ...assertion,
      testFile: suite.name,
    })));
    const results: Array<Record<string, unknown>> = [];
    let verifiedRequirementCount = 0;

    for (const requirement of await HrQaRequirement.findAll({ where: { moduleCode: 'recruitment-requisitions' } })) {
      const definition = REQUIREMENT_TESTS[String(requirement.requirementKey)];
      const matched = definition?.patterns.length
        ? assertions.filter((assertion) => definition.patterns.includes(assertion.title))
        : [];
      const fullyMatched = !!definition && definition.patterns.length > 0
        && definition.patterns.every((pattern) => matched.some((assertion) => assertion.title === pattern));
      const status = !matched.length ? 'BLOCKED' : matched.some((assertion) => assertion.status !== 'passed') ? 'FAILED' : 'PASSED';
      const verificationStatus = status === 'FAILED'
        ? 'BLOCKED'
        : status === 'PASSED' && fullyMatched && definition?.fullyCovered
          ? 'VERIFIED'
          : status === 'PASSED'
            ? 'PARTIAL'
            : 'BLOCKED';
      if (verificationStatus === 'VERIFIED') verifiedRequirementCount += 1;
      const evidence = {
        testCount: matched.length,
        testNames: matched.map((assertion) => assertion.title),
        reason: matched.length ? null : 'No automated test currently covers this requirement.',
      };
      const durationMs = matched.reduce((sum, assertion) => sum + Number(assertion.duration ?? 0), 0);
      const testFile = matched[0]?.testFile ?? null;
      const testName = matched.map((assertion) => assertion.title).join('; ').slice(0, 255) || null;
      const [result] = await HrQaResult.findOrCreate({
        where: { runId: run.id, requirementKey: requirement.requirementKey },
        defaults: {
          runId: run.id,
          requirementKey: requirement.requirementKey,
          testFile,
          testName,
          status,
          evidence,
          durationMs,
        },
      });
      await result.update({ testFile, testName, status, evidence, durationMs });
      await requirement.update({ verificationStatus, testFile, testName, evidence });
      results.push({ requirementKey: requirement.requirementKey, status, verificationStatus, ...evidence });
    }

    const failedTests = Number(reporter.numFailedTests ?? 0);
    const summary = {
      totalTests: Number(reporter.numTotalTests ?? assertions.length),
      passedTests: Number(reporter.numPassedTests ?? assertions.filter((assertion) => assertion.status === 'passed').length),
      failedTests,
      skippedTests: Number(reporter.numPendingTests ?? assertions.filter((assertion) => assertion.status !== 'passed' && assertion.status !== 'failed').length),
      requirementCount: results.length,
      verifiedRequirementCount,
      blockedRequirementCount: results.filter((result) => result.verificationStatus === 'BLOCKED').length,
      results,
    };
    const runStatus = child.error || child.status === null ? 'BLOCKED' : failedTests > 0 || child.status !== 0 ? 'FAILED' : 'PASSED';
    await run.update({ status: runStatus, summary, completedAt: new Date() });
    if (child.stdout) process.stdout.write(child.stdout);
    if (child.stderr) process.stderr.write(child.stderr);
    console.log(JSON.stringify({ runId: run.id, status: runStatus, ...summary }));
    if (runStatus !== 'PASSED') process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const requirement of await HrQaRequirement.findAll({ where: { moduleCode: 'recruitment-requisitions' } })) {
      const evidence = { runId: run.id, reason: message };
      const [result] = await HrQaResult.findOrCreate({
        where: { runId: run.id, requirementKey: requirement.requirementKey },
        defaults: {
          runId: run.id,
          requirementKey: requirement.requirementKey,
          testFile: 'src/db/runHrQa.ts',
          testName: 'QA suite execution failed',
          status: 'BLOCKED',
          evidence,
        },
      });
      await result.update({
        testFile: 'src/db/runHrQa.ts',
        testName: 'QA suite execution failed',
        status: 'BLOCKED',
        evidence,
      });
      await requirement.update({
        verificationStatus: 'BLOCKED',
        testFile: 'src/db/runHrQa.ts',
        testName: 'QA suite execution failed',
        evidence,
      });
    }
    await run.update({
      status: 'FAILED',
      summary: { error: message },
      completedAt: new Date(),
    });
    throw error;
  } finally {
    await unlink(reportPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await sequelize.close();
  }
}

run().catch((error: unknown) => {
  console.error('HR QA run failed.', error);
  process.exitCode = 1;
});
