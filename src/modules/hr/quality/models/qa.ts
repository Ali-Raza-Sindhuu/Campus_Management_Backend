import { A, define } from '../../people/models/define.js';

export const HrQaRequirement = define('HrQaRequirement', 'hr_qa_requirements', {
  id: A.id,
  moduleCode: A.str(60, false),
  requirementKey: A.str(100, false),
  title: A.str(200, false),
  requirementText: A.text(false),
  verificationStatus: A.en(['PENDING', 'PARTIAL', 'VERIFIED', 'BLOCKED'], false, 'PENDING'),
  testFile: A.str(255),
  testName: A.str(255),
  evidence: A.json('evidence'),
});

export const HrQaRun = define('HrQaRun', 'hr_qa_runs', {
  id: A.id,
  moduleCode: A.str(60, false),
  runLabel: A.str(150, false),
  environment: A.str(30, false),
  status: A.en(['RUNNING', 'PASSED', 'FAILED', 'BLOCKED'], false, 'RUNNING'),
  initiatedBy: A.uint(),
  mockAdapters: A.json('mockAdapters'),
  summary: A.json('summary'),
  startedAt: A.dt(false),
  completedAt: A.dt(),
}, { timestamps: false });

export const HrQaResult = define('HrQaResult', 'hr_qa_results', {
  id: A.id,
  runId: A.uint(false),
  requirementKey: A.str(100, false),
  testFile: A.str(255),
  testName: A.str(255),
  status: A.en(['PASSED', 'FAILED', 'SKIPPED', 'BLOCKED'], false),
  evidence: A.json('evidence'),
  durationMs: A.uint(),
});
