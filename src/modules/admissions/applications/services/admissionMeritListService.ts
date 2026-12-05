import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';
import {
  AdmissionMeritFormulaError,
  previewMeritFormula,
  type MeritFormulaInput,
} from './admissionMeritFormulaService.js';

type JsonRecord = Record<string, unknown>;
type FormulaComponent = MeritFormulaInput['components'][number];
type MeritFormula = {
  id: number;
  cycleId: number;
  programId: number;
  quotaTypeId: number | null;
  components: FormulaComponent[];
  tieBreakOrder: MeritFormulaInput['tieBreakOrder'];
  randomSeed: string;
  lockedAt: Date | string | null;
};
type MeritResult = ReturnType<typeof previewMeritFormula>;
type Preference = {
  offeringId: number;
  programId: number;
  preferenceRank: number;
  eligibilitySnapshot: unknown;
};
type ApplicationRow = {
  id: number;
  programAdmissionSessionId: number;
  applicationStatus: string;
  submittedAt: Date | string | null;
  applicantType: string;
  admissionCategory: string;
  extraMarks: unknown;
  quotaClaim: unknown;
  quotaClaims?: Array<{ quotaCode: string; quotaTypeId: number; status: string }>;
};
type QuotaRow = {
  offeringId: number;
  programId: number;
  totalSeats: number;
  id: number;
  quotaCode: string;
  quotaTypeId: number;
  seats: number;
  priority: number;
  applicantTypes: unknown;
  minimumPercentageOverride: number | string | null;
  requiresVerification: number | boolean;
  unusedSeatsPolicy: string;
  releaseUnusedFrom: string | null;
  releaseAfterRound: number | null;
};
type TestResultRow = {
  applicationId: number;
  offeringId: number | null;
  sessionId: number;
  marksObtained: number | string | null;
  totalMarks: number | string;
  isAbsent: number | boolean | null;
  marksStatus: string | null;
};
type InterviewResultRow = {
  applicationId: number;
  offeringId: number;
  roundId: number;
  roundStatus: string;
  lockedAt: Date | string | null;
  dropHighLow: number | boolean;
  slotStatus: string;
  totalScore: number | string | null;
};

export class AdmissionMeritListError extends Error {
  constructor(
    public status: number,
    message: string,
    public errors: Array<Record<string, unknown>> = [],
  ) {
    super(message);
  }
}

function pairKey(first: number, second: number): string {
  return `${first}:${second}`;
}

function quotaKey(offeringId: number, quotaCode: string): string {
  return `${offeringId}:${quotaCode}`;
}

function parseJson(value: unknown, field: string): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new AdmissionMeritListError(409, `Stored ${field} data is invalid.`, [{ field }]);
  }
}

function recordValue(value: unknown): JsonRecord | null {
  const parsed = parseJson(value, 'snapshot');
  return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as JsonRecord
    : null;
}

function asNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeScoreInput(rows: Array<{ score: number; maximumScore: number }> | null): { score: number; maximumScore: number } | undefined {
  if (!rows?.length) return undefined;
  if (rows.some((row) => row.score < 0 || row.maximumScore <= 0 || row.score > row.maximumScore)) return undefined;
  const score = rows.reduce((total, row) => total + row.score, 0);
  const maximumScore = rows.reduce((total, row) => total + row.maximumScore, 0);
  return maximumScore > 0 ? { score, maximumScore } : undefined;
}

export interface MeritApplicationScores {
  applicationId: number;
  educationPercentage: number | null;
  testScores: Array<{ score: number; maximumScore: number }>;
  interviewScores: Array<{ score: number; maximumScore: number }>;
  extraMarks: Array<{ score: number; maximumScore: number }>;
  committeeScore: number | null;
  submittedAt: string | null;
}

export interface ComputedMerit {
  score: number;
  eligibleByComponentThresholds: boolean;
  breakdown: MeritResult['breakdown'];
  tieBreakOrder: MeritResult['tieBreakOrder'];
  tieBreakValues: MeritResult['tieBreakValues'];
}

/** The single service entry point that computes a candidate's merit score and breakdown. */
export function computeMerit(application: MeritApplicationScores, formula: MeritFormula): ComputedMerit {
  const test = normalizeScoreInput(application.testScores);
  const interview = normalizeScoreInput(application.interviewScores);
  const extra = normalizeScoreInput(application.extraMarks);
  const scores: Parameters<typeof previewMeritFormula>[1]['scores'] = {};
  for (const component of formula.components) {
    if (component.type === 'PREVIOUS_EDUCATION_PERCENTAGE') {
      if (application.educationPercentage == null) {
        throw new AdmissionMeritListError(409, 'An education percentage is required by the merit formula.', [{ field: 'educationRecords', applicationId: application.applicationId }]);
      }
      scores.PREVIOUS_EDUCATION_PERCENTAGE = application.educationPercentage;
    } else if (component.type === 'ENTRY_TEST') {
      if (!test) throw new AdmissionMeritListError(409, 'A complete, locked test result is required by the merit formula.', [{ field: 'entryTest', applicationId: application.applicationId }]);
      scores.ENTRY_TEST = test;
    } else if (component.type === 'INTERVIEW_SCORE') {
      if (!interview) throw new AdmissionMeritListError(409, 'A complete, locked interview result is required by the merit formula.', [{ field: 'interview', applicationId: application.applicationId }]);
      scores.INTERVIEW_SCORE = interview;
    } else if (component.type === 'COMMITTEE_SCORE') {
      if (application.committeeScore == null) {
        throw new AdmissionMeritListError(409, 'A consolidated committee score is required by the merit formula.', [{ field: 'committeeReview', applicationId: application.applicationId }]);
      }
      scores.COMMITTEE_SCORE = application.committeeScore;
    } else {
      if (!extra) throw new AdmissionMeritListError(409, 'Valid extra marks are required by the merit formula.', [{ field: 'extraMarks', applicationId: application.applicationId }]);
      scores.EXTRA_MARKS = extra;
    }
  }
  const result = previewMeritFormula({
    components: formula.components,
    tieBreakOrder: formula.tieBreakOrder,
    randomSeed: formula.randomSeed,
  }, {
    applicationId: application.applicationId,
    scores,
    ...(application.submittedAt ? { submittedAt: application.submittedAt } : {}),
  });
  return result;
}

function educationRank(level: unknown): number {
  const ranks: Record<string, number> = {
    MATRIC: 1,
    INTERMEDIATE: 2,
    DIPLOMA: 2,
    BACHELOR: 3,
    MASTER: 4,
    MPHIL: 5,
    PHD: 6,
    POST_DOC: 7,
  };
  return ranks[String(level ?? '').trim().toUpperCase()] ?? 0;
}

function getEducationPercentage(records: Array<{
  id: number;
  qualificationLevel: string;
  passingYear: number | null;
  percentage: number | string | null;
  obtainedMarks: number | null;
  totalMarks: number | null;
}>): number | null {
  const ordered = [...records].sort((a, b) =>
    educationRank(b.qualificationLevel) - educationRank(a.qualificationLevel)
    || Number(b.passingYear ?? 0) - Number(a.passingYear ?? 0)
    || a.id - b.id,
  );
  for (const record of ordered) {
    const stored = asNumber(record.percentage);
    if (stored != null && stored >= 0 && stored <= 100) return stored;
    if (record.obtainedMarks != null && record.totalMarks != null && record.totalMarks > 0
      && record.obtainedMarks >= 0 && record.obtainedMarks <= record.totalMarks) {
      return Number((record.obtainedMarks / record.totalMarks * 100).toFixed(4));
    }
  }
  return null;
}

function parseExtraMarks(value: unknown, applicationId: number): Array<{ score: number; maximumScore: number }> {
  const parsed = parseJson(value, 'extra marks');
  if (parsed == null) return [];
  const items = Array.isArray(parsed) ? parsed : [parsed];
  const result: Array<{ score: number; maximumScore: number }> = [];
  for (const item of items) {
    if (typeof item !== 'object' || item == null || Array.isArray(item)) {
      throw new AdmissionMeritListError(409, 'Stored extra marks must contain score and maximumScore values.', [{ field: 'extraMarks', applicationId }]);
    }
    const row = item as JsonRecord;
    const score = asNumber(row.score ?? row.marks);
    const maximumScore = asNumber(row.maximumScore ?? row.maximumMarks);
    if (score == null || maximumScore == null || maximumScore <= 0 || score < 0 || score > maximumScore) {
      throw new AdmissionMeritListError(409, 'Stored extra marks contain an invalid score.', [{ field: 'extraMarks', applicationId }]);
    }
    result.push({ score, maximumScore });
  }
  return result;
}

function parseQuotaClaim(value: unknown): { claimed: Set<string>; verified: Set<string> } {
  const parsed = parseJson(value, 'quota claim');
  const claimed = new Set<string>();
  const verified = new Set<string>();
  const addClaim = (code: unknown, id: unknown, isVerified: unknown) => {
    const keys = [
      ...(typeof code === 'string' && code.trim() ? [code.trim().toUpperCase()] : []),
      ...(id != null && Number.isInteger(Number(id)) ? [`ID:${Number(id)}`] : []),
    ];
    for (const key of keys) {
      claimed.add(key);
      if (isVerified === true || isVerified === 1) verified.add(key);
    }
  };
  const rows = Array.isArray(parsed) ? parsed : parsed == null ? [] : [parsed];
  for (const item of rows) {
    if (typeof item === 'string') addClaim(item, null, false);
    else if (typeof item === 'object' && item != null) {
      const row = item as JsonRecord;
      if (row.quotaCode != null || row.code != null || row.quotaTypeId != null || row.id != null) {
        addClaim(row.quotaCode ?? row.code, row.quotaTypeId ?? row.id, row.verified ?? row.status === 'VERIFIED');
      } else {
        for (const [code, detail] of Object.entries(row)) {
          const verified = detail === true
            || (typeof detail === 'object' && detail != null && !Array.isArray(detail)
              && ((detail as JsonRecord).verified === true || (detail as JsonRecord).status === 'VERIFIED'));
          addClaim(code, null, verified);
        }
      }
    }
  }
  return { claimed, verified };
}

function quotaMatchesApplicantType(applicantTypes: unknown, applicantType: string): boolean {
  const parsed = parseJson(applicantTypes, 'quota applicant types');
  return Array.isArray(parsed) && parsed.some((value) => String(value).toUpperCase() === applicantType.toUpperCase());
}

function applicationClaimsQuota(application: ApplicationRow, quota: QuotaRow): boolean {
  if (quota.quotaCode.toUpperCase() === 'OPEN_MERIT') return true;
  const claims = parseQuotaClaim(application.quotaClaim);
  const keys = [quota.quotaCode.toUpperCase(), `ID:${quota.quotaTypeId}`];
  const persisted = application.quotaClaims?.find((claim) =>
    claim.quotaCode.toUpperCase() === quota.quotaCode.toUpperCase()
      || claim.quotaTypeId === quota.quotaTypeId,
  );
  if (persisted) return !Boolean(quota.requiresVerification) || persisted.status === 'VERIFIED';
  if (Boolean(quota.requiresVerification)) return false;
  const explicitClaim = keys.some((key) => claims.claimed.has(key));
  const explicitVerified = keys.some((key) => claims.verified.has(key));
  const matchesType = quotaMatchesApplicantType(quota.applicantTypes, application.applicantType);
  if (matchesType) return true;
  return explicitClaim && explicitVerified;
}

function preferenceEligibility(
  application: ApplicationRow,
  preference: Preference,
  ruleSets: Map<number, { id: number; version: number; lockedAt: Date | string | null }>,
  evaluations: Map<string, { ruleSetId: number; version: number; outcome: string; snapshot: unknown }>,
): { ruleSetId: number; version: number; outcome: 'PASS' | 'FAIL'; snapshot: unknown } {
  const applicationId = application.id;
  const ruleSet = ruleSets.get(preference.programId);
  if (!ruleSet) {
    throw new AdmissionMeritListError(409, 'An eligibility rule set is required for every included program preference.', [{ field: 'eligibility', applicationId, offeringId: preference.offeringId }]);
  }
  if (!ruleSet.lockedAt) {
    throw new AdmissionMeritListError(409, 'Eligibility rules must be locked by an evaluation before merit generation.', [{ field: 'eligibility', applicationId, offeringId: preference.offeringId, ruleSetId: ruleSet.id }]);
  }
  let evaluation = evaluations.get(pairKey(applicationId, ruleSet.id));
  const evaluationSnapshot = evaluation ? recordValue(evaluation.snapshot) : null;
  const evaluatedOfferingId = asNumber(evaluationSnapshot?.programOfferingId);
  if (evaluation && (
    (evaluatedOfferingId != null && evaluatedOfferingId !== preference.offeringId)
    || (evaluatedOfferingId == null && preference.offeringId !== application.programAdmissionSessionId)
  )) evaluation = undefined;
  if (evaluation) {
    if (evaluation.version !== ruleSet.version) {
      throw new AdmissionMeritListError(409, 'An application eligibility evaluation uses a stale rule version.', [{ field: 'eligibility', applicationId, offeringId: preference.offeringId }]);
    }
    return {
      ruleSetId: ruleSet.id,
      version: ruleSet.version,
      outcome: evaluation.outcome === 'PASS' ? 'PASS' : 'FAIL',
      snapshot: evaluation.snapshot,
    };
  }
  const snapshot = recordValue(preference.eligibilitySnapshot);
  const snapshotVersion = asNumber(snapshot?.version);
  const snapshotRuleSetId = asNumber(snapshot?.ruleSetId);
  const passed = snapshot?.passed === true
    || recordValue(snapshot?.result)?.passed === true;
  if (snapshot && snapshotRuleSetId === ruleSet.id && snapshotVersion === ruleSet.version) {
    return { ruleSetId: ruleSet.id, version: ruleSet.version, outcome: passed ? 'PASS' : 'FAIL', snapshot };
  }
  throw new AdmissionMeritListError(409, 'Evaluate eligibility for every program preference before merit generation.', [{ field: 'eligibility', applicationId, offeringId: preference.offeringId, ruleSetId: ruleSet.id, version: ruleSet.version }]);
}

function compareTieValues(a: unknown, b: unknown, criterion: string): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (criterion === 'SUBMITTED_AT' || criterion === 'APPLICATION_ID' || criterion === 'SEEDED_RANDOM') {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b));
  }
  const left = Number(a);
  const right = Number(b);
  if (Number.isFinite(left) && Number.isFinite(right)) return right - left;
  return String(a).localeCompare(String(b));
}

function compareCandidates(
  left: Candidate,
  right: Candidate,
): number {
  if (left.globalMerit.score !== right.globalMerit.score) return right.globalMerit.score - left.globalMerit.score;
  if (left.globalFormula.id !== right.globalFormula.id) return left.globalFormula.id - right.globalFormula.id;
  for (const criterion of left.globalFormula.tieBreakOrder) {
    const difference = compareTieValues(
      left.globalMerit.tieBreakValues[criterion],
      right.globalMerit.tieBreakValues[criterion],
      criterion,
    );
    if (difference) return difference;
  }
  return left.application.id - right.application.id;
}

type CandidatePreference = Preference & {
  eligibility: ReturnType<typeof preferenceEligibility>;
  quotas: QuotaRow[];
};
type Candidate = {
  application: ApplicationRow;
  preferences: CandidatePreference[];
  globalFormula: MeritFormula;
  globalMerit: ComputedMerit;
  scores: MeritApplicationScores;
  scoresByOffering: Map<number, MeritApplicationScores>;
  preferenceMerits: Map<string, { formula: MeritFormula; merit: ComputedMerit }>;
  rank: number;
};
type DraftEntry = {
  applicationId: number;
  offeringId: number | null;
  quotaCode: string | null;
  outcome: 'SELECTED' | 'WAITLISTED' | 'NOT_SELECTED';
  rank: number | null;
  preferenceRank: number | null;
  meritScore: number | null;
  scoreBreakdown: JsonRecord;
  frozenInputs: JsonRecord;
};

async function selectRows<T extends object>(
  sql: string,
  replacements: Record<string, unknown>,
  transaction?: Transaction,
): Promise<T[]> {
  return sequelize.query<T>(sql, { replacements, type: QueryTypes.SELECT, transaction });
}

function formulaFor(
  formulas: MeritFormula[],
  cycleId: number,
  programId: number,
  quotaTypeId: number,
): MeritFormula {
  const formula = formulas.find((item) => item.cycleId === cycleId && item.programId === programId && item.quotaTypeId === quotaTypeId)
    ?? formulas.find((item) => item.cycleId === cycleId && item.programId === programId && item.quotaTypeId == null);
  if (!formula) {
    throw new AdmissionMeritListError(409, 'A merit formula is missing for an eligible program and quota.', [{ field: 'meritFormula', programId, quotaTypeId }]);
  }
  return formula;
}

function meritForPreference(
  candidate: Candidate,
  preference: CandidatePreference,
  quota: QuotaRow,
  cycleId: number,
  formulas: MeritFormula[],
): { formula: MeritFormula; merit: ComputedMerit } {
  const formula = formulaFor(formulas, cycleId, preference.programId, quota.quotaTypeId);
  const key = `${preference.offeringId}:${quota.quotaTypeId}:${formula.id}`;
  let result = candidate.preferenceMerits.get(key);
  if (!result) {
    const scores = candidate.scoresByOffering.get(preference.offeringId);
    if (!scores) throw new AdmissionMeritListError(409, 'Merit inputs are missing for a program preference.', [{ field: 'meritInputs', applicationId: candidate.application.id, offeringId: preference.offeringId }]);
    result = { formula, merit: computeMerit(scores, formula) };
    candidate.preferenceMerits.set(key, result);
  }
  return result;
}

function frozenMeritInputs(candidate: Candidate): JsonRecord {
  return {
    globalFormula: candidate.globalFormula,
    globalMerit: candidate.globalMerit,
    preferenceMerits: [...candidate.preferenceMerits.entries()].map(([key, value]) => ({
      key,
      formula: value.formula,
      merit: value.merit,
    })),
    scoreInputsByOffering: [...candidate.scoresByOffering.entries()].map(([offeringId, scoreInputs]) => ({ offeringId, scoreInputs })),
    preferences: candidate.preferences.map((item) => ({
      offeringId: item.offeringId,
      preferenceRank: item.preferenceRank,
      eligibility: item.eligibility,
    })),
  };
}

async function buildCandidates(
  cycleId: number,
  scopeOfferingId: number | null,
  transaction: Transaction,
): Promise<{
  candidates: Candidate[];
  ineligibleEntries: DraftEntry[];
  formulas: MeritFormula[];
  ruleSetVersions: JsonRecord[];
  formulaIds: number[];
  lockedResultRefs: { testSessionIds: number[]; interviewRoundIds: number[] };
}> {
  const applications = await selectRows<ApplicationRow>(
    `SELECT id, program_admission_session_id AS programAdmissionSessionId,
            application_status AS applicationStatus, submitted_at AS submittedAt,
            applicant_type AS applicantType, admission_category AS admissionCategory,
            extra_marks AS extraMarks, quota_claim AS quotaClaim
       FROM admission_applications
      WHERE admission_session_id = :cycleId AND application_status = 'VERIFIED'
        AND NOT EXISTS (
          SELECT 1 FROM admission_seat_allocations allocation
           WHERE allocation.application_id = admission_applications.id
             AND allocation.status IN ('HELD', 'CONFIRMED')
        )
      ORDER BY id ASC FOR UPDATE`,
    { cycleId },
    transaction,
  );
  if (!applications.length) {
    return { candidates: [], ineligibleEntries: [], formulas: [], ruleSetVersions: [], formulaIds: [], lockedResultRefs: { testSessionIds: [], interviewRoundIds: [] } };
  }

  const applicationIds = applications.map((application) => application.id);
  const persistedClaims = await selectRows<{
    applicationId: number;
    quotaTypeId: number;
    quotaCode: string;
    status: string;
  }>(
    `SELECT claim.application_id AS applicationId, claim.quota_type_id AS quotaTypeId,
            quota.code AS quotaCode, claim.status
       FROM admission_quota_claims claim
       JOIN admission_quota_types quota ON quota.id=claim.quota_type_id
      WHERE claim.application_id IN (:applicationIds)`,
    { applicationIds },
    transaction,
  );
  const claimsByApplication = new Map<number, typeof persistedClaims>();
  for (const claim of persistedClaims) {
    const current = claimsByApplication.get(claim.applicationId) ?? [];
    current.push(claim);
    claimsByApplication.set(claim.applicationId, current);
  }
  for (const application of applications) {
    application.quotaClaims = claimsByApplication.get(application.id) ?? [];
  }
  const preferences = await selectRows<Preference & { applicationId: number }>(
    `SELECT pref.application_id AS applicationId,
            COALESCE(pref.program_admission_session_id, app.program_admission_session_id) AS offeringId,
            pref.preference_rank AS preferenceRank,
            pref.eligibility_snapshot AS eligibilitySnapshot,
            offering.program_id AS programId
       FROM admission_applications app
       LEFT JOIN admission_application_preferences pref ON pref.application_id = app.id
       JOIN program_admission_sessions offering
         ON offering.id = COALESCE(pref.program_admission_session_id, app.program_admission_session_id)
      WHERE app.id IN (:applicationIds)
        AND (:scopeOfferingId IS NULL OR offering.id = :scopeOfferingId)
      ORDER BY pref.application_id, pref.preference_rank, offering.id`,
    { applicationIds, scopeOfferingId },
    transaction,
  );
  const preferencesByApplication = new Map<number, Preference[]>();
  for (const row of preferences) {
    const list = preferencesByApplication.get(row.applicationId) ?? [];
    list.push({
      offeringId: row.offeringId,
      programId: row.programId,
      preferenceRank: Number(row.preferenceRank ?? 1),
      eligibilitySnapshot: row.eligibilitySnapshot,
    });
    preferencesByApplication.set(row.applicationId, list);
  }

  const scopedApplicationIds = scopeOfferingId == null
    ? applicationIds
    : applications.filter((application) => preferencesByApplication.has(application.id)).map((application) => application.id);
  const scopedApplications = applications.filter((application) => scopedApplicationIds.includes(application.id));
  if (!scopedApplications.length) {
    return { candidates: [], ineligibleEntries: [], formulas: [], ruleSetVersions: [], formulaIds: [], lockedResultRefs: { testSessionIds: [], interviewRoundIds: [] } };
  }

  const scopedOfferingIds = [...new Set(scopedApplications.flatMap((application) => (preferencesByApplication.get(application.id) ?? []).map((preference) => preference.offeringId)))];
  const offerings = await selectRows<{ id: number; programId: number; totalSeats: number }>(
    `SELECT id, program_id AS programId, available_seats AS totalSeats
       FROM program_admission_sessions WHERE id IN (:offeringIds) ORDER BY id FOR UPDATE`,
    { offeringIds: scopedOfferingIds },
    transaction,
  );
  const offeringPrograms = new Map(offerings.map((offering) => [offering.id, offering.programId]));
  for (const application of scopedApplications) {
    const list = preferencesByApplication.get(application.id) ?? [];
    for (const preference of list) {
      const programId = offeringPrograms.get(preference.offeringId);
      if (programId == null) throw new AdmissionMeritListError(409, 'A program preference references an unavailable offering.', [{ applicationId: application.id, offeringId: preference.offeringId }]);
      preference.programId = programId;
    }
  }

  const quotaRows = await selectRows<QuotaRow>(
    `SELECT offering.id AS offeringId, offering.program_id AS programId,
            offering.available_seats AS totalSeats, quota.id,
            quota.quota_code AS quotaCode, quota.quota_type_id AS quotaTypeId,
            quota.seats, quota_type.priority,
            quota.applicant_types AS applicantTypes,
            quota.minimum_percentage_override AS minimumPercentageOverride,
            quota.requires_verification AS requiresVerification,
            quota.unused_seats_policy AS unusedSeatsPolicy,
            quota.release_unused_from AS releaseUnusedFrom,
            quota.release_after_round AS releaseAfterRound
       FROM program_admission_sessions offering
       JOIN program_seat_quotas quota ON quota.program_admission_session_id = offering.id
       JOIN admission_quota_types quota_type ON quota_type.id = quota.quota_type_id
      WHERE offering.id IN (:offeringIds)
      ORDER BY offering.id, quota_type.priority, quota.quota_type_id`,
    { offeringIds: scopedOfferingIds },
    transaction,
  );
  const quotasByOffering = new Map<number, QuotaRow[]>();
  for (const quota of quotaRows) {
    const list = quotasByOffering.get(quota.offeringId) ?? [];
    list.push(quota);
    quotasByOffering.set(quota.offeringId, list);
  }

  const ruleSetRows = await selectRows<{ id: number; programId: number; version: number; lockedAt: Date | string | null }>(
    `SELECT ruleset.id, ruleset.program_id AS programId, ruleset.version, ruleset.locked_at AS lockedAt
       FROM admission_eligibility_rule_sets ruleset
       JOIN (
         SELECT program_id, MAX(version) AS version
           FROM admission_eligibility_rule_sets
          WHERE cycle_id = :cycleId
          GROUP BY program_id
       ) latest ON latest.program_id = ruleset.program_id AND latest.version = ruleset.version
      WHERE ruleset.cycle_id = :cycleId`,
    { cycleId },
    transaction,
  );
  const includedProgramIds = new Set(scopedApplications.flatMap((application) =>
    (preferencesByApplication.get(application.id) ?? []).map((preference) => offeringPrograms.get(preference.offeringId) ?? preference.programId),
  ));
  const includedRuleSetRows = ruleSetRows.filter((row) => includedProgramIds.has(row.programId));
  const ruleSets = new Map(includedRuleSetRows.map((row) => [row.programId, row]));
  if (includedRuleSetRows.length) {
    await selectRows<{ id: number }>(
      'SELECT id FROM admission_eligibility_rule_sets WHERE id IN (:ids) ORDER BY id FOR UPDATE',
      { ids: includedRuleSetRows.map((row) => row.id) },
      transaction,
    );
  }
  const evaluations = await selectRows<{
    applicationId: number; ruleSetId: number; version: number; outcome: string; snapshot: unknown;
  }>(
    `SELECT application_id AS applicationId, rule_set_id AS ruleSetId,
            rule_set_version AS version, outcome, snapshot
       FROM admission_eligibility_evaluations
      WHERE application_id IN (:applicationIds)
      ORDER BY evaluated_at DESC, id DESC`,
    { applicationIds: scopedApplicationIds },
    transaction,
  );
  const evaluationByApplicationAndRuleSet = new Map<string, typeof evaluations[number]>();
  for (const evaluation of evaluations) {
    const key = pairKey(evaluation.applicationId, evaluation.ruleSetId);
    if (!evaluationByApplicationAndRuleSet.has(key)) evaluationByApplicationAndRuleSet.set(key, evaluation);
  }

  const formulas = await selectRows<MeritFormula>(
    `SELECT id, cycle_id AS cycleId, program_id AS programId,
            quota_type_id AS quotaTypeId, components, tie_break_order AS tieBreakOrder,
            random_seed AS randomSeed, locked_at AS lockedAt
       FROM admission_merit_formulas
      WHERE cycle_id = :cycleId AND program_id IN (:programIds)
       ORDER BY program_id, quota_type_id, id FOR UPDATE`,
    { cycleId, programIds: [...new Set(offerings.map((offering) => offering.programId))] },
    transaction,
  );
  for (const formula of formulas) {
    formula.components = parseJson(formula.components, 'merit formula components') as FormulaComponent[];
    formula.tieBreakOrder = parseJson(formula.tieBreakOrder, 'merit formula tie-break order') as MeritFormula['tieBreakOrder'];
    formula.randomSeed = String(formula.randomSeed);
    if (!formula.components.length || !formula.tieBreakOrder.length || formula.tieBreakOrder[formula.tieBreakOrder.length - 1] !== 'SEEDED_RANDOM') {
      throw new AdmissionMeritListError(409, 'A configured merit formula is invalid.', [{ field: 'meritFormula', formulaId: formula.id }]);
    }
  }

  const educationRows = await selectRows<{
    id: number; applicationId: number; qualificationLevel: string; passingYear: number | null;
    percentage: number | string | null; obtainedMarks: number | null; totalMarks: number | null;
  }>(
    `SELECT id, application_id AS applicationId, qualification_level AS qualificationLevel,
            passing_year AS passingYear, percentage, obtained_marks AS obtainedMarks, total_marks AS totalMarks
       FROM academic_records WHERE application_id IN (:applicationIds)
        AND result_status = 'DECLARED'
      ORDER BY application_id, passing_year DESC, id ASC`,
    { applicationIds: scopedApplicationIds },
    transaction,
  );
  const educationByApplication = new Map<number, typeof educationRows>();
  for (const record of educationRows) {
    const list = educationByApplication.get(record.applicationId) ?? [];
    list.push(record);
    educationByApplication.set(record.applicationId, list);
  }

  const testRows = await selectRows<TestResultRow>(
    `SELECT candidate.application_id AS applicationId, scope.program_admission_session_id AS offeringId,
            session.id AS sessionId, marks.marks_obtained AS marksObtained,
            test.total_marks AS totalMarks, marks.is_absent AS isAbsent,
            session.marks_status AS marksStatus
       FROM admission_test_candidates candidate
       JOIN admission_entry_tests test ON test.id = candidate.test_id AND test.cycle_id = :cycleId
       JOIN admission_test_sessions session ON session.id = candidate.session_id
       LEFT JOIN admission_test_marks marks ON marks.candidate_id = candidate.id
       LEFT JOIN admission_entry_test_program_scopes scope ON scope.test_id = test.id
      WHERE candidate.application_id IN (:applicationIds)
        AND (scope.program_admission_session_id IN (:offeringIds)
             OR NOT EXISTS (SELECT 1 FROM admission_entry_test_program_scopes any_scope WHERE any_scope.test_id = test.id))
      ORDER BY candidate.application_id, session.id`,
    { cycleId, applicationIds: scopedApplicationIds, offeringIds: scopedOfferingIds },
    transaction,
  );
  const testsByApplicationAndOffering = new Map<string, TestResultRow[]>();
  for (const row of testRows) {
    const targetOfferings = row.offeringId == null ? scopedOfferingIds : [row.offeringId];
    for (const offeringId of targetOfferings) {
      const key = pairKey(row.applicationId, offeringId);
      const list = testsByApplicationAndOffering.get(key) ?? [];
      list.push({ ...row, offeringId });
      testsByApplicationAndOffering.set(key, list);
    }
  }

  const interviewRows = await selectRows<InterviewResultRow>(
    `SELECT slot.application_id AS applicationId,
            round.program_admission_session_id AS offeringId,
            round.id AS roundId, round.status AS roundStatus, round.locked_at AS lockedAt,
            round.drop_high_low AS dropHighLow, slot.status AS slotStatus,
            score.total_score AS totalScore
       FROM admission_interview_rounds round
       JOIN admission_interview_slots slot ON slot.round_id = round.id
       LEFT JOIN admission_interview_scores score ON score.slot_id = slot.id
      WHERE round.cycle_id = :cycleId
        AND round.program_admission_session_id IN (:offeringIds)
        AND slot.application_id IN (:applicationIds)
      ORDER BY slot.application_id, round.id, score.total_score`,
    { cycleId, offeringIds: scopedOfferingIds, applicationIds: scopedApplicationIds },
    transaction,
  );
  const interviewsByApplicationAndOffering = new Map<string, InterviewResultRow[]>();
  for (const row of interviewRows) {
    const key = pairKey(row.applicationId, row.offeringId);
    const list = interviewsByApplicationAndOffering.get(key) ?? [];
    list.push(row);
    interviewsByApplicationAndOffering.set(key, list);
  }

  const committeeRows = await selectRows<{ applicationId: number; offeringId: number; score: number | string }>(
    `SELECT application_id AS applicationId,
            program_admission_session_id AS offeringId,
            consolidated_score AS score
       FROM admission_committee_reviews
      WHERE program_admission_session_id IN (:offeringIds)
        AND application_id IN (:applicationIds)
        AND status IN ('CONSOLIDATED', 'DECIDED')
        AND consolidated_score IS NOT NULL`,
    { offeringIds: scopedOfferingIds, applicationIds: scopedApplicationIds },
    transaction,
  );
  const committeeScoresByApplicationAndOffering = new Map<string, number>();
  for (const row of committeeRows) {
    committeeScoresByApplicationAndOffering.set(pairKey(row.applicationId, row.offeringId), Number(row.score));
  }

  const candidates: Candidate[] = [];
  const ineligibleEntries: DraftEntry[] = [];
  const formulaIds = new Set<number>();
  const testSessionIds = new Set<number>();
  const interviewRoundIds = new Set<number>();
  for (const application of scopedApplications) {
    const preferencesForApp = preferencesByApplication.get(application.id) ?? [];
    if (!preferencesForApp.length) {
      throw new AdmissionMeritListError(409, 'Verified applications need at least one program preference before merit generation.', [{ field: 'programPreferences', applicationId: application.id }]);
    }
    const scoredPreferences: CandidatePreference[] = preferencesForApp.map((preference) => {
      const eligibility = preferenceEligibility(application, preference, ruleSets, evaluationByApplicationAndRuleSet);
      const quotas = (quotasByOffering.get(preference.offeringId) ?? [])
        .filter((quota) => applicationClaimsQuota(application, quota))
        .sort((a, b) => {
          const aOpen = a.quotaCode.toUpperCase() === 'OPEN_MERIT';
          const bOpen = b.quotaCode.toUpperCase() === 'OPEN_MERIT';
          return Number(aOpen) - Number(bOpen) || a.priority - b.priority || a.quotaTypeId - b.quotaTypeId;
        });
      if (!quotas.some((quota) => quota.quotaCode.toUpperCase() === 'OPEN_MERIT')) {
        const open = (quotasByOffering.get(preference.offeringId) ?? []).find((quota) => quota.quotaCode.toUpperCase() === 'OPEN_MERIT');
        if (open) quotas.push(open);
      }
      return { ...preference, eligibility, quotas };
    }).sort((a, b) => a.preferenceRank - b.preferenceRank || a.offeringId - b.offeringId);

    if (!scoredPreferences.some((preference) => preference.eligibility.outcome === 'PASS')) {
      const top = scoredPreferences[0];
      ineligibleEntries.push({
        applicationId: application.id,
        offeringId: top?.offeringId ?? null,
        quotaCode: null,
        outcome: 'NOT_SELECTED',
        rank: null,
        preferenceRank: top?.preferenceRank ?? null,
        meritScore: null,
        scoreBreakdown: { reason: 'NO_ELIGIBLE_PROGRAM_PREFERENCE' },
        frozenInputs: {
          preferences: scoredPreferences.map((preference) => ({
            offeringId: preference.offeringId,
            preferenceRank: preference.preferenceRank,
            eligibility: preference.eligibility,
          })),
        },
      });
      continue;
    }

    const extraMarks = parseExtraMarks(application.extraMarks, application.id);
    const records = educationByApplication.get(application.id) ?? [];
    const testScoresByOffering = new Map<number, Array<{ score: number; maximumScore: number }>>();
    for (const preference of scoredPreferences) {
      const rows = testsByApplicationAndOffering.get(pairKey(application.id, preference.offeringId)) ?? [];
      const validRows: Array<{ score: number; maximumScore: number }> = [];
      for (const row of rows) {
        if (row.marksStatus !== 'LOCKED') continue;
        const score = asNumber(row.marksObtained);
        const maximumScore = asNumber(row.totalMarks);
        if (!row.isAbsent && score != null && maximumScore != null && maximumScore > 0 && score <= maximumScore) validRows.push({ score, maximumScore });
      }
      testScoresByOffering.set(preference.offeringId, validRows);
    }
    const interviewScoresByOffering = new Map<number, Array<{ score: number; maximumScore: number }>>();
    for (const preference of scoredPreferences) {
      const rows = interviewsByApplicationAndOffering.get(pairKey(application.id, preference.offeringId)) ?? [];
      const byRound = new Map<number, InterviewResultRow[]>();
      for (const row of rows) {
        const list = byRound.get(row.roundId) ?? [];
        list.push(row);
        byRound.set(row.roundId, list);
      }
      const roundScores: number[] = [];
      for (const roundRows of byRound.values()) {
        const first = roundRows[0];
        if (!first.lockedAt || first.roundStatus !== 'LOCKED') continue;
        const values = roundRows.map((row) => asNumber(row.totalScore)).filter((score): score is number => score != null).sort((a, b) => a - b);
        if (values.length) {
          const used = Boolean(first.dropHighLow) && values.length >= 5 ? values.slice(1, -1) : values;
          roundScores.push(used.reduce((sum, score) => sum + score, 0) / used.length);
        }
      }
      if (roundScores.length) interviewScoresByOffering.set(preference.offeringId, [{ score: roundScores.reduce((sum, score) => sum + score, 0) / roundScores.length, maximumScore: 100 }]);
      else interviewScoresByOffering.set(preference.offeringId, []);
    }

    const scoresForOffering = (offeringId: number): MeritApplicationScores => ({
      applicationId: application.id,
      educationPercentage: getEducationPercentage(records),
      testScores: testScoresByOffering.get(offeringId) ?? [],
      interviewScores: interviewScoresByOffering.get(offeringId) ?? [],
      extraMarks,
      committeeScore: committeeScoresByApplicationAndOffering.get(pairKey(application.id, offeringId)) ?? null,
      submittedAt: application.submittedAt ? new Date(application.submittedAt).toISOString() : null,
    });
    const firstPreference = scoredPreferences.find((preference) => preference.eligibility.outcome === 'PASS');
    if (!firstPreference) continue;
    const scoresByOffering = new Map(scoredPreferences.map((preference) => [preference.offeringId, scoresForOffering(preference.offeringId)]));
    const baseQuota = firstPreference.quotas[0]
      ?? (quotasByOffering.get(firstPreference.offeringId) ?? []).find((quota) => quota.quotaCode.toUpperCase() === 'OPEN_MERIT');
    if (!baseQuota) {
      throw new AdmissionMeritListError(409, 'An open-merit quota row is required for the program offering.', [{ field: 'programSeats', offeringId: firstPreference.offeringId }]);
    }
    const globalFormula = formulaFor(formulas, cycleId, firstPreference.programId, baseQuota.quotaTypeId);
    formulaIds.add(globalFormula.id);
    const scores = scoresByOffering.get(firstPreference.offeringId);
    if (!scores) throw new AdmissionMeritListError(409, 'Merit inputs are missing for the first program preference.', [{ field: 'meritInputs', applicationId: application.id }]);
    if (globalFormula.components.some((component) => component.type === 'ENTRY_TEST')) {
      const rows = testsByApplicationAndOffering.get(pairKey(application.id, firstPreference.offeringId)) ?? [];
      if (rows.some((row) => row.marksStatus !== 'LOCKED')) {
        throw new AdmissionMeritListError(409, 'Every included test result must be locked before merit generation.', [{ field: 'entryTest', applicationId: application.id, offeringId: firstPreference.offeringId }]);
      }
      for (const row of rows) testSessionIds.add(row.sessionId);
    }
    if (globalFormula.components.some((component) => component.type === 'INTERVIEW_SCORE')) {
      const rows = interviewsByApplicationAndOffering.get(pairKey(application.id, firstPreference.offeringId)) ?? [];
      if (rows.some((row) => row.roundStatus !== 'LOCKED' || !row.lockedAt)) {
        throw new AdmissionMeritListError(409, 'Every included interview result must be locked before merit generation.', [{ field: 'interview', applicationId: application.id, offeringId: firstPreference.offeringId }]);
      }
      for (const row of rows) interviewRoundIds.add(row.roundId);
    }
    const globalMerit = computeMerit(scores, globalFormula);
    const candidate: Candidate = {
      application,
      preferences: scoredPreferences,
      globalFormula,
      globalMerit,
      scores,
      scoresByOffering,
      preferenceMerits: new Map(),
      rank: 0,
    };
    candidate.preferenceMerits.set(`${firstPreference.offeringId}:${baseQuota.quotaTypeId}:${globalFormula.id}`, { formula: globalFormula, merit: globalMerit });
    for (const preference of scoredPreferences) {
      for (const quota of preference.quotas) {
        if (!preference.eligibility || preference.eligibility.outcome !== 'PASS') continue;
        const formula = formulaFor(formulas, cycleId, preference.programId, quota.quotaTypeId);
        if (formula.components.some((component) => component.type === 'ENTRY_TEST')) {
          const rows = testsByApplicationAndOffering.get(pairKey(application.id, preference.offeringId)) ?? [];
          if (rows.some((row) => row.marksStatus !== 'LOCKED')) {
            throw new AdmissionMeritListError(409, 'Every included test result must be locked before merit generation.', [{ field: 'entryTest', applicationId: application.id, offeringId: preference.offeringId }]);
          }
          for (const row of rows) testSessionIds.add(row.sessionId);
        }
        if (formula.components.some((component) => component.type === 'INTERVIEW_SCORE')) {
          const rows = interviewsByApplicationAndOffering.get(pairKey(application.id, preference.offeringId)) ?? [];
          if (rows.some((row) => row.roundStatus !== 'LOCKED' || !row.lockedAt)) {
            throw new AdmissionMeritListError(409, 'Every included interview result must be locked before merit generation.', [{ field: 'interview', applicationId: application.id, offeringId: preference.offeringId }]);
          }
          for (const row of rows) interviewRoundIds.add(row.roundId);
        }
        const computed = meritForPreference(candidate, preference, quota, cycleId, formulas);
        formulaIds.add(computed.formula.id);
      }
    }
    candidates.push(candidate);
  }
  candidates.sort(compareCandidates);
  candidates.forEach((candidate, index) => { candidate.rank = index + 1; });

  const ruleSetVersions = includedRuleSetRows.map((row) => ({ ruleSetId: row.id, programId: row.programId, version: row.version, lockedAt: row.lockedAt }));
  return {
    candidates,
    ineligibleEntries,
    formulas,
    ruleSetVersions,
    formulaIds: [...formulaIds],
    lockedResultRefs: { testSessionIds: [...testSessionIds], interviewRoundIds: [...interviewRoundIds] },
  };
}

async function loadCapacity(
  offeringIds: number[],
  roundNumber: number,
  transaction: Transaction,
): Promise<Map<number, Map<string, { available: number; total: number; used: number; quotaTypeId: number }>>> {
  const quotaRows = await selectRows<QuotaRow>(
    `SELECT offering.id AS offeringId, offering.program_id AS programId,
            offering.available_seats AS totalSeats, quota.id,
            quota.quota_code AS quotaCode, quota.quota_type_id AS quotaTypeId,
            quota.seats, quota_type.priority,
            quota.applicant_types AS applicantTypes,
            quota.minimum_percentage_override AS minimumPercentageOverride,
            quota.requires_verification AS requiresVerification,
            quota.unused_seats_policy AS unusedSeatsPolicy,
            quota.release_unused_from AS releaseUnusedFrom,
            quota.release_after_round AS releaseAfterRound
       FROM program_admission_sessions offering
       JOIN program_seat_quotas quota ON quota.program_admission_session_id = offering.id
       JOIN admission_quota_types quota_type ON quota_type.id = quota.quota_type_id
      WHERE offering.id IN (:offeringIds)
      ORDER BY offering.id, quota_type.priority, quota.quota_type_id FOR UPDATE`,
    { offeringIds },
    transaction,
  );
  const usedRows = await selectRows<{ offeringId: number; quotaCode: string }>(
    `SELECT id, program_admission_session_id AS offeringId, quota_code AS quotaCode
       FROM admission_seat_allocations
      WHERE program_admission_session_id IN (:offeringIds) AND status IN ('HELD', 'CONFIRMED')
      ORDER BY program_admission_session_id, quota_code, id FOR UPDATE`,
    { offeringIds },
    transaction,
  );
  const usedByQuota = new Map<string, number>();
  for (const row of usedRows) {
    const key = quotaKey(row.offeringId, row.quotaCode);
    usedByQuota.set(key, (usedByQuota.get(key) ?? 0) + 1);
  }
  const byOffering = new Map<number, Map<string, { available: number; total: number; used: number; quotaTypeId: number }>>();
  const grouped = new Map<number, QuotaRow[]>();
  for (const row of quotaRows) {
    const list = grouped.get(row.offeringId) ?? [];
    list.push(row);
    grouped.set(row.offeringId, list);
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const [offeringId, rows] of grouped) {
    const result = new Map<string, { available: number; total: number; used: number; quotaTypeId: number }>();
    const open = rows.find((row) => row.quotaCode.toUpperCase() === 'OPEN_MERIT');
    const reserved = rows.filter((row) => row.quotaCode.toUpperCase() !== 'OPEN_MERIT');
    let converted = 0;
    let reservedCapacity = 0;
    for (const row of reserved) {
      const used = usedByQuota.get(quotaKey(offeringId, row.quotaCode)) ?? 0;
      const seats = Number(row.seats);
      const releaseByRound = row.releaseAfterRound != null && roundNumber >= Number(row.releaseAfterRound);
      const releaseByDate = row.releaseUnusedFrom != null && today >= String(row.releaseUnusedFrom).slice(0, 10);
      const release = row.unusedSeatsPolicy === 'RELEASE_TO_OPEN' && (releaseByRound || releaseByDate);
      reservedCapacity += seats;
      if (release) converted += Math.max(0, seats - used);
      result.set(row.quotaCode, {
        available: release ? 0 : Math.max(0, seats - used),
        total: seats,
        used,
        quotaTypeId: row.quotaTypeId,
      });
    }
    const usedOpen = open ? usedByQuota.get(quotaKey(offeringId, open.quotaCode)) ?? 0 : 0;
    const openCapacity = Math.max(0, (open ? Number(open.seats) : Number(rows[0]?.totalSeats ?? 0) - reservedCapacity) + converted);
    if (open) {
      result.set(open.quotaCode, {
        available: Math.max(0, openCapacity - usedOpen),
        total: openCapacity,
        used: usedOpen,
        quotaTypeId: open.quotaTypeId,
      });
    } else {
      result.set('OPEN_MERIT', {
        available: Math.max(0, openCapacity - usedOpen),
        total: openCapacity,
        used: usedOpen,
        quotaTypeId: 0,
      });
    }
    byOffering.set(offeringId, result);
  }
  return byOffering;
}

function quotaForCandidate(
  candidate: Candidate,
  preference: CandidatePreference,
  capacities: Map<number, Map<string, { available: number; total: number; used: number; quotaTypeId: number }>>,
  cycleId: number,
  formulas: MeritFormula[],
  educationPercentage: number | null,
  waitlist = false,
): { quota: QuotaRow; formula: MeritFormula; merit: ComputedMerit; available: number } | null {
  const capacityByQuota = capacities.get(preference.offeringId);
  for (const quota of preference.quotas) {
    if (quota.quotaCode.toUpperCase() !== 'OPEN_MERIT' && quota.minimumPercentageOverride != null
      && (educationPercentage == null || educationPercentage < Number(quota.minimumPercentageOverride))) continue;
    const capacity = capacityByQuota?.get(quota.quotaCode);
    if (!capacity) continue;
    const { formula, merit } = meritForPreference(candidate, preference, quota, cycleId, formulas);
    if (!merit.eligibleByComponentThresholds) continue;
    if (waitlist || capacity.available > 0) return { quota, formula, merit, available: capacity.available };
  }
  return null;
}

function entryForCandidate(
  candidate: Candidate,
  capacities: Map<number, Map<string, { available: number; total: number; used: number; quotaTypeId: number }>>,
  cycleId: number,
  formulas: MeritFormula[],
): DraftEntry {
  const applicablePreferences = candidate.preferences.filter((preference) => preference.eligibility.outcome === 'PASS');
  for (const preference of applicablePreferences) {
    const chosen = quotaForCandidate(candidate, preference, capacities, cycleId, formulas, candidate.scores.educationPercentage);
    if (!chosen) continue;
    const capacity = capacities.get(preference.offeringId)?.get(chosen.quota.quotaCode);
    if (!capacity || capacity.available <= 0) continue;
    capacity.available -= 1;
    capacity.used += 1;
    return {
      applicationId: candidate.application.id,
      offeringId: preference.offeringId,
      quotaCode: chosen.quota.quotaCode,
      outcome: 'SELECTED',
      rank: candidate.rank,
      preferenceRank: preference.preferenceRank,
      meritScore: candidate.globalMerit.score,
      scoreBreakdown: {
        globalFormulaId: candidate.globalFormula.id,
        globalBreakdown: candidate.globalMerit.breakdown,
        allocatedFormulaId: chosen.formula.id,
        allocatedBreakdown: chosen.merit.breakdown,
      },
      frozenInputs: {
        globalFormula: candidate.globalFormula,
        globalMerit: candidate.globalMerit,
        allocatedFormula: chosen.formula,
        allocatedMerit: chosen.merit,
        ...frozenMeritInputs(candidate),
      },
    };
  }

  const waitlistedPreference = applicablePreferences[0];
  if (waitlistedPreference) {
    const chosen = quotaForCandidate(candidate, waitlistedPreference, capacities, cycleId, formulas, candidate.scores.educationPercentage, true);
    if (chosen) {
      return {
        applicationId: candidate.application.id,
        offeringId: waitlistedPreference.offeringId,
        quotaCode: chosen.quota.quotaCode,
        outcome: 'WAITLISTED',
        rank: candidate.rank,
        preferenceRank: waitlistedPreference.preferenceRank,
        meritScore: candidate.globalMerit.score,
        scoreBreakdown: {
          globalFormulaId: candidate.globalFormula.id,
          globalBreakdown: candidate.globalMerit.breakdown,
          waitlistFormulaId: chosen.formula.id,
          waitlistBreakdown: chosen.merit.breakdown,
        },
        frozenInputs: {
          globalFormula: candidate.globalFormula,
          globalMerit: candidate.globalMerit,
          waitlistFormula: chosen.formula,
          waitlistMerit: chosen.merit,
          ...frozenMeritInputs(candidate),
        },
      };
    }
  }
  const top = candidate.preferences[0];
  return {
    applicationId: candidate.application.id,
    offeringId: top?.offeringId ?? null,
    quotaCode: null,
    outcome: 'NOT_SELECTED',
    rank: candidate.rank,
    preferenceRank: top?.preferenceRank ?? null,
    meritScore: candidate.globalMerit.score,
    scoreBreakdown: { formulaId: candidate.globalFormula.id, breakdown: candidate.globalMerit.breakdown },
    frozenInputs: {
      ...frozenMeritInputs(candidate),
    },
  };
}

async function insertEntries(runId: number, entries: DraftEntry[], transaction: Transaction): Promise<void> {
  for (const entry of entries) {
    await sequelize.query(
      `INSERT INTO admission_merit_list_entries
       (run_id, application_id, program_admission_session_id, quota_code, outcome,
        rank_position, preference_rank, merit_score, score_breakdown, frozen_inputs, created_at)
       VALUES
       (:runId, :applicationId, :offeringId, :quotaCode, :outcome,
        :rank, :preferenceRank, :meritScore, :scoreBreakdown, :frozenInputs, NOW())`,
      {
        replacements: {
          runId,
          applicationId: entry.applicationId,
          offeringId: entry.offeringId,
          quotaCode: entry.quotaCode,
          outcome: entry.outcome,
          rank: entry.rank,
          preferenceRank: entry.preferenceRank,
          meritScore: entry.meritScore,
          scoreBreakdown: JSON.stringify(entry.scoreBreakdown),
          frozenInputs: JSON.stringify(entry.frozenInputs),
        },
        type: QueryTypes.INSERT,
        transaction,
      },
    );
  }
}

async function syncPublishedWaitlist(
  runId: number,
  actorId: number,
  entries: Array<{
    meritListEntryId: number;
    applicationId: number;
    outcome: string;
    rank: number | null;
    meritScore: number | null;
    offeringId: number | null;
    quotaCode: string | null;
  }>,
  transaction: Transaction,
): Promise<number> {
  const offeringIds = [...new Set(entries.map((entry) => entry.offeringId).filter((id): id is number => id != null))];
  if (!offeringIds.length) return 0;
  await selectRows<{ id: number }>(
    'SELECT id FROM program_admission_sessions WHERE id IN (:offeringIds) ORDER BY id FOR UPDATE',
    { offeringIds },
    transaction,
  );

  const meritEntryByApplication = new Map(entries.map((entry) => [entry.applicationId, entry]));
  const existing = await selectRows<{
    id: number;
    applicationId: number;
    offeringId: number;
    quotaCode: string;
    rankPosition: number;
    meritRunId: number | null;
  }>(
    `SELECT id, application_id AS applicationId,
            program_admission_session_id AS offeringId, quota_code AS quotaCode,
            rank_position AS rankPosition, merit_run_id AS meritRunId
       FROM admission_waitlist_entries
      WHERE program_admission_session_id IN (:offeringIds) AND status = 'ACTIVE'
      ORDER BY program_admission_session_id, quota_code, rank_position, id
      FOR UPDATE`,
    { offeringIds },
    transaction,
  );
  const queuedApplicationIds = entries
    .filter((entry) => entry.outcome === 'WAITLISTED' && entry.offeringId != null && entry.quotaCode != null)
    .map((entry) => entry.applicationId);
  const activeOfferRows = queuedApplicationIds.length
    ? await selectRows<{ applicationId: number }>(
      `SELECT DISTINCT application_id AS applicationId
         FROM admission_offers
        WHERE application_id IN (:applicationIds)
          AND status IN ('ISSUED', 'ACCEPTED_PENDING_FEE', 'CONFIRMED', 'ACCEPTED')`,
      { applicationIds: queuedApplicationIds },
      transaction,
    )
    : [];
  const activeSeatRows = queuedApplicationIds.length
    ? await selectRows<{ applicationId: number }>(
      `SELECT DISTINCT application_id AS applicationId
         FROM admission_seat_allocations
        WHERE application_id IN (:applicationIds) AND status IN ('HELD', 'CONFIRMED')`,
      { applicationIds: queuedApplicationIds },
      transaction,
    )
    : [];
  const offeredApplications = new Set([
    ...activeOfferRows.map((row) => row.applicationId),
    ...activeSeatRows.map((row) => row.applicationId),
  ]);
  const validWaitlist = entries
    .filter((entry) =>
      entry.outcome === 'WAITLISTED'
      && entry.offeringId != null
      && entry.quotaCode != null
      && !offeredApplications.has(entry.applicationId))
    .sort((left, right) => (left.rank ?? Number.MAX_SAFE_INTEGER) - (right.rank ?? Number.MAX_SAFE_INTEGER));
  const bucketKey = (offeringId: number, quotaCode: string): string => `${offeringId}:${quotaCode}`;
  const grouped = new Map<string, { offeringId: number; quotaCode: string; entries: typeof validWaitlist }>();
  for (const entry of validWaitlist) {
    const offeringId = entry.offeringId as number;
    const quotaCode = entry.quotaCode as string;
    const key = bucketKey(offeringId, quotaCode);
    const group = grouped.get(key) ?? { offeringId, quotaCode, entries: [] };
    group.entries.push(entry);
    grouped.set(key, group);
  }
  const retainedApplicationIds = new Set(validWaitlist.map((entry) => entry.applicationId));
  for (const row of existing) {
    const runEntry = meritEntryByApplication.get(row.applicationId);
    if (
      row.meritRunId != null
      || (runEntry && (!retainedApplicationIds.has(row.applicationId) || offeredApplications.has(row.applicationId)))
    ) {
      if (retainedApplicationIds.has(row.applicationId)) continue;
      await sequelize.query(
        `UPDATE admission_waitlist_entries
            SET status = 'REMOVED', remarks = :remarks, updated_at = NOW()
          WHERE id = :id AND status = 'ACTIVE'`,
        {
          replacements: { id: row.id, remarks: `Removed when merit run ${runId} was published.` },
          type: QueryTypes.UPDATE,
          transaction,
        },
      );
    }
  }

  for (const group of grouped.values()) {
    const { offeringId, quotaCode, entries: bucket } = group;
    const manualRows = existing.filter((row) =>
      row.offeringId === offeringId
      && row.quotaCode === quotaCode
      && row.meritRunId == null
      && !meritEntryByApplication.has(row.applicationId));
    for (const manual of manualRows) {
      await sequelize.query(
        `UPDATE admission_waitlist_entries SET rank_position = :rankPosition, updated_at = NOW() WHERE id = :id`,
        {
          replacements: { id: manual.id, rankPosition: bucket.length + manual.rankPosition },
          type: QueryTypes.UPDATE,
          transaction,
        },
      );
    }
    for (const [index, entry] of bucket.entries()) {
      const rankPosition = index + 1;
      const current = existing.find((row) => row.applicationId === entry.applicationId);
      if (current) {
        await sequelize.query(
          `UPDATE admission_waitlist_entries
              SET program_admission_session_id = :offeringId, quota_code = :quotaCode,
                  rank_position = :rankPosition, merit_score = :meritScore, status = 'ACTIVE',
                  added_by = :actorId, promoted_offer_id = NULL, merit_run_id = :runId,
                  merit_list_entry_id = :meritListEntryId, remarks = :remarks, updated_at = NOW()
            WHERE id = :id`,
          {
            replacements: {
              id: current.id,
              offeringId,
              quotaCode,
              rankPosition,
              meritScore: entry.meritScore,
              actorId,
              runId,
              meritListEntryId: entry.meritListEntryId,
              remarks: `Published merit rank ${entry.rank ?? rankPosition}.`,
            },
            type: QueryTypes.UPDATE,
            transaction,
          },
        );
      } else {
        await sequelize.query(
          `INSERT INTO admission_waitlist_entries
           (application_id, program_admission_session_id, quota_code, rank_position, merit_score,
            status, added_by, promoted_offer_id, merit_run_id, merit_list_entry_id, remarks, created_at, updated_at)
           VALUES
           (:applicationId, :offeringId, :quotaCode, :rankPosition, :meritScore,
            'ACTIVE', :actorId, NULL, :runId, :meritListEntryId, :remarks, NOW(), NOW())`,
          {
            replacements: {
              applicationId: entry.applicationId,
              offeringId,
              quotaCode,
              rankPosition,
              meritScore: entry.meritScore,
              actorId,
              runId,
              meritListEntryId: entry.meritListEntryId,
              remarks: `Published merit rank ${entry.rank ?? rankPosition}.`,
            },
            type: QueryTypes.INSERT,
            transaction,
          },
        );
      }
    }
  }
  return validWaitlist.length;
}

export async function createOrRegenerateMeritRun(input: {
  cycleId: number;
  roundNumber: number;
  programOfferingId: number | null;
  actorId: number | null;
}) {
  if (!input.actorId) throw new AdmissionMeritListError(403, 'Authentication required.');
  const scopeType = input.programOfferingId == null ? 'ALL_PROGRAMS' : 'PROGRAM';
  const scopeKey = input.programOfferingId == null ? 'ALL' : `OFFERING_${input.programOfferingId}`;
  const transaction = await sequelize.transaction();
  try {
    const cycle = await selectRows<{ id: number }>(
      'SELECT id FROM admission_sessions WHERE id = :cycleId FOR UPDATE',
      { cycleId: input.cycleId },
      transaction,
    );
    if (!cycle[0]) throw new AdmissionMeritListError(404, 'Admission cycle not found.');
    if (input.programOfferingId != null) {
      const offering = await selectRows<{ id: number }>(
        'SELECT id FROM program_admission_sessions WHERE id = :offeringId AND admission_session_id = :cycleId FOR UPDATE',
        { offeringId: input.programOfferingId, cycleId: input.cycleId },
        transaction,
      );
      if (!offering[0]) throw new AdmissionMeritListError(404, 'Program offering was not found in this cycle.');
    }
    const existing = await selectRows<{ id: number; status: string }>(
      `SELECT id, status FROM admission_merit_runs
        WHERE cycle_id = :cycleId AND round_number = :roundNumber AND scope_key = :scopeKey
        FOR UPDATE`,
      { cycleId: input.cycleId, roundNumber: input.roundNumber, scopeKey },
      transaction,
    );
    if (existing[0] && existing[0].status !== 'DRAFT') {
      throw new AdmissionMeritListError(409, 'Only a draft merit run can be regenerated.');
    }
    const built = await buildCandidates(input.cycleId, input.programOfferingId, transaction);
    const formulaIds = built.formulaIds;
    const formulaLockedAt = new Date();
    for (const formula of built.formulas) {
      if (formulaIds.includes(formula.id) && !formula.lockedAt) formula.lockedAt = formulaLockedAt;
    }
    const offeringIds = [...new Set(built.candidates.flatMap((candidate) => candidate.preferences.map((preference) => preference.offeringId)))];
    const capacities = offeringIds.length ? await loadCapacity(offeringIds, input.roundNumber, transaction) : new Map();
    const allocatedCandidates = built.candidates.filter((candidate) => candidate.application.applicationStatus === 'VERIFIED');
    const alreadyAllocated = await selectRows<{ applicationId: number }>(
      `SELECT application_id AS applicationId
         FROM admission_seat_allocations
        WHERE application_id IN (:applicationIds) AND status IN ('HELD', 'CONFIRMED')`,
      { applicationIds: allocatedCandidates.map((candidate) => candidate.application.id) },
      transaction,
    );
    const alreadyAllocatedIds = new Set(alreadyAllocated.map((row) => row.applicationId));
    const eligibleCandidates = allocatedCandidates.filter((candidate) => !alreadyAllocatedIds.has(candidate.application.id));
    const entries = [
      ...eligibleCandidates.map((candidate) => entryForCandidate(candidate, capacities, input.cycleId, built.formulas)),
      ...built.ineligibleEntries,
    ];
    if (formulaIds.length) {
      await sequelize.query(
        `UPDATE admission_merit_formulas
            SET locked_at = COALESCE(locked_at, NOW()), updated_at = NOW()
          WHERE id IN (:formulaIds)`,
        { replacements: { formulaIds }, type: QueryTypes.UPDATE, transaction },
      );
    }
    if (!entries.length || !formulaIds.length) {
        throw new AdmissionMeritListError(409, 'No eligible, scored applications are ready for a merit list.', [{ field: 'applications', message: 'Verify applications, evaluate eligibility, and configure a valid formula before generation.' }]);
    }

    const frozenSnapshot = {
      algorithm: 'GLOBAL_MERIT_ORDER_THEN_HIGHEST_AVAILABLE_PREFERENCE_V1',
      cycleId: input.cycleId,
      roundNumber: input.roundNumber,
      scopeType,
      programOfferingId: input.programOfferingId,
      generatedBy: input.actorId,
      formulas: built.formulas
        .filter((formula) => formulaIds.includes(formula.id))
        .map((formula) => ({ ...formula, lockedAt: formula.lockedAt ?? new Date().toISOString() })),
      eligibilityRuleVersions: built.ruleSetVersions,
      lockedResultRefs: built.lockedResultRefs,
      excludedBecauseAlreadyOfferedOrConfirmed: [...alreadyAllocatedIds],
      seatCapacitiesAtGeneration: [...capacities.entries()].map(([offeringId, quotas]) => ({
        offeringId,
        quotas: [...quotas.entries()].map(([quotaCode, capacity]) => ({ quotaCode, ...capacity })),
      })),
    };
    let runId: number;
    if (existing[0]) {
      runId = existing[0].id;
      await sequelize.query('DELETE FROM admission_merit_list_entries WHERE run_id = :runId', { replacements: { runId }, type: QueryTypes.DELETE, transaction });
      await sequelize.query(
        `UPDATE admission_merit_runs
            SET frozen_snapshot = :snapshot, generated_by = :actorId, generated_at = NOW(),
                reviewed_by = NULL, reviewed_at = NULL, approved_by = NULL, approved_at = NULL,
                updated_at = NOW()
          WHERE id = :runId`,
        { replacements: { snapshot: JSON.stringify(frozenSnapshot), actorId: input.actorId, runId }, type: QueryTypes.UPDATE, transaction },
      );
    } else {
      await sequelize.query(
        `INSERT INTO admission_merit_runs
         (cycle_id, round_number, scope_type, program_offering_id, scope_key, status,
          frozen_snapshot, generated_by, generated_at, created_at, updated_at)
         VALUES (:cycleId, :roundNumber, :scopeType, :offeringId, :scopeKey, 'DRAFT',
                 :snapshot, :actorId, NOW(), NOW(), NOW())`,
        {
          replacements: {
            cycleId: input.cycleId,
            roundNumber: input.roundNumber,
            scopeType,
            offeringId: input.programOfferingId,
            scopeKey,
            snapshot: JSON.stringify(frozenSnapshot),
            actorId: input.actorId,
          },
          type: QueryTypes.INSERT,
          transaction,
        },
      );
      const created = await selectRows<{ id: number }>('SELECT LAST_INSERT_ID() AS id', {}, transaction);
      runId = Number(created[0]?.id);
    }
    await insertEntries(runId, entries, transaction);
    await audit(input.actorId, existing[0] ? 'ADMISSION_MERIT_RUN_REGENERATED' : 'ADMISSION_MERIT_RUN_CREATED', 'AdmissionMeritRun', runId, {
      cycleId: input.cycleId,
      roundNumber: input.roundNumber,
      scopeKey,
      candidateCount: entries.length,
      formulaIds,
    }, transaction);
    await transaction.commit();
    return getMeritRun(runId);
  } catch (error) {
    await transaction.rollback();
    throw normalizeFormulaError(error);
  }
}

function normalizeFormulaError(error: unknown): unknown {
  if (error instanceof AdmissionMeritFormulaError) {
    return new AdmissionMeritListError(error.status, error.message, error.errors);
  }
  return error;
}

export async function listMeritRuns(input: {
  cycleId?: number; status?: string; page: number; pageSize: number;
}) {
  const filters: string[] = [];
  const replacements: Record<string, unknown> = {
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  };
  if (input.cycleId != null) { filters.push('cycle_id = :cycleId'); replacements.cycleId = input.cycleId; }
  if (input.status) { filters.push('status = :status'); replacements.status = input.status; }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const rows = await selectRows<JsonRecord>(
    `SELECT id, cycle_id AS cycleId, round_number AS roundNumber, scope_type AS scopeType,
            program_offering_id AS programOfferingId, scope_key AS scopeKey, status,
            generated_by AS generatedBy, generated_at AS generatedAt,
            reviewed_by AS reviewedBy, reviewed_at AS reviewedAt,
            approved_by AS approvedBy, approved_at AS approvedAt,
            published_by AS publishedBy, published_at AS publishedAt
       FROM admission_merit_runs ${where}
      ORDER BY cycle_id DESC, round_number DESC, id DESC LIMIT :limit OFFSET :offset`,
    replacements,
  );
  const counts = await selectRows<{ total: number }>(
    `SELECT COUNT(*) AS total FROM admission_merit_runs ${where}`,
    Object.fromEntries(Object.entries(replacements).filter(([key]) => key !== 'limit' && key !== 'offset')),
  );
  return { data: rows, meta: { total: Number(counts[0]?.total ?? 0), page: input.page, pageSize: input.pageSize } };
}

export async function getMeritRun(runId: number) {
  const runs = await selectRows<JsonRecord>(
    `SELECT id, cycle_id AS cycleId, round_number AS roundNumber, scope_type AS scopeType,
            program_offering_id AS programOfferingId, scope_key AS scopeKey, status,
            frozen_snapshot AS frozenSnapshot, generated_by AS generatedBy, generated_at AS generatedAt,
            reviewed_by AS reviewedBy, reviewed_at AS reviewedAt, approved_by AS approvedBy,
            approved_at AS approvedAt, published_by AS publishedBy, published_at AS publishedAt,
            superseded_by AS supersededBy
       FROM admission_merit_runs WHERE id = :runId`,
    { runId },
  );
  if (!runs[0]) throw new AdmissionMeritListError(404, 'Merit run not found.');
  return runs[0];
}

export async function getMeritRunEntries(input: {
  runId: number; outcome?: string; offeringId?: number; quotaCode?: string; page: number; pageSize: number;
}) {
  const filters = ['run_id = :runId'];
  const replacements: Record<string, unknown> = { runId: input.runId, limit: input.pageSize, offset: (input.page - 1) * input.pageSize };
  if (input.outcome) { filters.push('outcome = :outcome'); replacements.outcome = input.outcome; }
  if (input.offeringId != null) { filters.push('program_admission_session_id = :offeringId'); replacements.offeringId = input.offeringId; }
  if (input.quotaCode) { filters.push('quota_code = :quotaCode'); replacements.quotaCode = input.quotaCode; }
  const where = filters.join(' AND ');
  const data = await selectRows<JsonRecord>(
    `SELECT id, run_id AS runId, application_id AS applicationId,
            program_admission_session_id AS programOfferingId, quota_code AS quotaCode,
            outcome, rank_position AS rank, preference_rank AS preferenceRank,
            merit_score AS meritScore, score_breakdown AS scoreBreakdown, frozen_inputs AS frozenInputs
       FROM admission_merit_list_entries WHERE ${where}
      ORDER BY rank_position, application_id LIMIT :limit OFFSET :offset`,
    replacements,
  );
  const counts = await selectRows<{ total: number }>(
    `SELECT COUNT(*) AS total FROM admission_merit_list_entries WHERE ${where}`,
    Object.fromEntries(Object.entries(replacements).filter(([key]) => key !== 'limit' && key !== 'offset')),
  );
  return { data, meta: { total: Number(counts[0]?.total ?? 0), page: input.page, pageSize: input.pageSize } };
}

export async function reviewMeritRun(runId: number, actorId: number | null) {
  if (!actorId) throw new AdmissionMeritListError(403, 'Authentication required.');
  const transaction = await sequelize.transaction();
  try {
    const rows = await selectRows<{ id: number; status: string }>(
      'SELECT id, status FROM admission_merit_runs WHERE id = :runId FOR UPDATE',
      { runId },
      transaction,
    );
    if (!rows[0]) throw new AdmissionMeritListError(404, 'Merit run not found.');
    if (rows[0].status !== 'DRAFT') throw new AdmissionMeritListError(409, 'Only a draft merit run can be reviewed.');
    await sequelize.query(
      `UPDATE admission_merit_runs SET status = 'REVIEWED', reviewed_by = :actorId,
              reviewed_at = NOW(), updated_at = NOW() WHERE id = :runId`,
      { replacements: { runId, actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ADMISSION_MERIT_RUN_REVIEWED', 'AdmissionMeritRun', runId, {}, transaction);
    await transaction.commit();
    return getMeritRun(runId);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function approveMeritRun(runId: number, actorId: number | null) {
  if (!actorId) throw new AdmissionMeritListError(403, 'Authentication required.');
  const transaction = await sequelize.transaction();
  try {
    const rows = await selectRows<{ id: number; status: string }>(
      'SELECT id, status FROM admission_merit_runs WHERE id = :runId FOR UPDATE',
      { runId },
      transaction,
    );
    if (!rows[0]) throw new AdmissionMeritListError(404, 'Merit run not found.');
    if (rows[0].status !== 'REVIEWED') throw new AdmissionMeritListError(409, 'A reviewed merit run is required for approval.');
    await sequelize.query(
      `UPDATE admission_merit_runs SET status = 'APPROVED', approved_by = :actorId,
              approved_at = NOW(), updated_at = NOW() WHERE id = :runId`,
      { replacements: { runId, actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ADMISSION_MERIT_RUN_APPROVED', 'AdmissionMeritRun', runId, {}, transaction);
    await transaction.commit();
    return getMeritRun(runId);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function assertPublishGuards(runId: number, run: {
  cycleId: number; roundNumber: number; status: string; frozenSnapshot: unknown; generatedBy: number | null;
}, actorId: number, hasOverride: boolean, transaction: Transaction): Promise<void> {
  if (run.status !== 'APPROVED') throw new AdmissionMeritListError(409, 'Only an approved merit run can be published.');
  if (run.generatedBy === actorId && !hasOverride) {
    throw new AdmissionMeritListError(403, 'The generator cannot publish this run without admission.merit_list.override.');
  }
  const snapshot = recordValue(run.frozenSnapshot);
  if (!snapshot) throw new AdmissionMeritListError(409, 'The merit run snapshot is missing or invalid.');
  const formulas = Array.isArray(snapshot.formulas) ? snapshot.formulas as Array<JsonRecord> : [];
  const formulaIds = formulas.map((formula) => Number(formula.id)).filter((id) => Number.isInteger(id) && id > 0);
  if (!formulaIds.length) throw new AdmissionMeritListError(409, 'The merit run does not have a frozen formula.');
  const formulaLocks = await selectRows<{ id: number; lockedAt: Date | string | null }>(
    'SELECT id, locked_at AS lockedAt FROM admission_merit_formulas WHERE id IN (:formulaIds) FOR UPDATE',
    { formulaIds },
    transaction,
  );
  if (formulaLocks.length !== formulaIds.length || formulaLocks.some((formula) => !formula.lockedAt)) {
    throw new AdmissionMeritListError(409, 'All merit formulas used by the run must be locked.');
  }
  const versions = Array.isArray(snapshot.eligibilityRuleVersions) ? snapshot.eligibilityRuleVersions as Array<JsonRecord> : [];
  if (versions.some((version) => !version.lockedAt)) throw new AdmissionMeritListError(409, 'All eligibility rule versions used by the run must be locked.');
  for (const version of versions) {
    const latest = await selectRows<{ version: number; lockedAt: Date | string | null }>(
      `SELECT version, locked_at AS lockedAt FROM admission_eligibility_rule_sets
        WHERE id = :id AND cycle_id = :cycleId AND program_id = :programId FOR UPDATE`,
      { id: version.ruleSetId, cycleId: run.cycleId, programId: version.programId },
      transaction,
    );
    if (!latest[0] || Number(latest[0].version) !== Number(version.version) || !latest[0].lockedAt) {
      throw new AdmissionMeritListError(409, 'An eligibility rule version changed or is not locked; regenerate the draft.');
    }
  }
  const entries = await selectRows<{
    applicationId: number; applicationStatus: string; outcome: string; offeringId: number | null; quotaCode: string | null; frozenInputs: unknown;
  }>(
    `SELECT entry.application_id AS applicationId, entry.outcome,
            entry.program_admission_session_id AS offeringId, entry.quota_code AS quotaCode,
            entry.frozen_inputs AS frozenInputs, app.application_status AS applicationStatus
       FROM admission_merit_list_entries entry
       JOIN admission_applications app ON app.id = entry.application_id
      WHERE entry.run_id = :runId FOR UPDATE`,
    { runId },
    transaction,
  );
  const unverified = entries.filter((entry) => entry.applicationStatus !== 'VERIFIED');
  if (unverified.length) throw new AdmissionMeritListError(409, 'Every application included in the merit run must still be verified.', unverified.map((entry) => ({ field: 'applicationStatus', applicationId: entry.applicationId })));

  const lockedResultRefs = recordValue(snapshot.lockedResultRefs) ?? {};
  const testSessionIds = Array.isArray(lockedResultRefs.testSessionIds) ? lockedResultRefs.testSessionIds.map(Number) : [];
  if (testSessionIds.length) {
    const testRows = await selectRows<{ id: number; marksStatus: string }>(
      'SELECT id, marks_status AS marksStatus FROM admission_test_sessions WHERE id IN (:ids) FOR UPDATE',
      { ids: testSessionIds },
      transaction,
    );
    if (testRows.length !== testSessionIds.length || testRows.some((row) => row.marksStatus !== 'LOCKED')) {
      throw new AdmissionMeritListError(409, 'All included test results must be locked before publication.');
    }
  }
  const interviewRoundIds = Array.isArray(lockedResultRefs.interviewRoundIds) ? lockedResultRefs.interviewRoundIds.map(Number) : [];
  if (interviewRoundIds.length) {
    const rounds = await selectRows<{ id: number; status: string; lockedAt: Date | string | null }>(
      'SELECT id, status, locked_at AS lockedAt FROM admission_interview_rounds WHERE id IN (:ids) FOR UPDATE',
      { ids: interviewRoundIds },
      transaction,
    );
    if (rounds.length !== interviewRoundIds.length || rounds.some((round) => round.status !== 'LOCKED' || !round.lockedAt)) {
      throw new AdmissionMeritListError(409, 'All included interview results must be locked before publication.');
    }
  }

  const offeringIds = [...new Set(entries.filter((entry) => entry.outcome === 'SELECTED' && entry.offeringId != null).map((entry) => Number(entry.offeringId)))];
  if (offeringIds.length) {
    const applicationIds = entries.map((entry) => entry.applicationId);
    const existingSeats = await selectRows<{ applicationId: number }>(
      `SELECT application_id AS applicationId FROM admission_seat_allocations
        WHERE application_id IN (:applicationIds) AND status IN ('HELD', 'CONFIRMED')`,
      { applicationIds },
      transaction,
    );
    if (existingSeats.length) throw new AdmissionMeritListError(409, 'An included candidate already has an offered or confirmed seat; regenerate this run.');
    const capacities = await loadCapacity(offeringIds, run.roundNumber, transaction);
    const selectedCounts = new Map<string, number>();
    for (const entry of entries.filter((item) => item.outcome === 'SELECTED')) {
      if (entry.offeringId == null || !entry.quotaCode) continue;
      const key = `${entry.offeringId}:${entry.quotaCode}`;
      selectedCounts.set(key, (selectedCounts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of selectedCounts) {
      const [offeringId, quotaCode] = key.split(':');
      const remaining = capacities.get(Number(offeringId))?.get(quotaCode)?.available ?? 0;
      if (count > remaining) throw new AdmissionMeritListError(409, 'Seat availability changed after generation; regenerate the merit run.', [{ field: 'seats', offeringId: Number(offeringId), quotaCode, selected: count, remaining }]);
    }
  }
}

export async function publishMeritRun(
  runId: number,
  actorId: number | null,
  hasOverride: boolean,
) {
  if (!actorId) throw new AdmissionMeritListError(403, 'Authentication required.');
  const transaction = await sequelize.transaction();
  try {
    const runs = await selectRows<{
      id: number; cycleId: number; roundNumber: number; status: string; frozenSnapshot: unknown; generatedBy: number | null;
    }>(
      `SELECT id, cycle_id AS cycleId, round_number AS roundNumber, status,
              frozen_snapshot AS frozenSnapshot, generated_by AS generatedBy
         FROM admission_merit_runs WHERE id = :runId FOR UPDATE`,
      { runId },
      transaction,
    );
    const run = runs[0];
    if (!run) throw new AdmissionMeritListError(404, 'Merit run not found.');
    await assertPublishGuards(runId, run, actorId, hasOverride, transaction);
    const entries = await selectRows<{
      meritListEntryId: number; applicationId: number; outcome: string; rank: number | null; meritScore: number | null;
      offeringId: number | null; quotaCode: string | null; preferenceRank: number | null;
    }>(
      `SELECT id AS meritListEntryId, application_id AS applicationId, outcome, rank_position AS rank,
              merit_score AS meritScore, program_admission_session_id AS offeringId,
              quota_code AS quotaCode, preference_rank AS preferenceRank
         FROM admission_merit_list_entries WHERE run_id = :runId ORDER BY rank_position, application_id FOR UPDATE`,
      { runId },
      transaction,
    );
    if (entries.some((entry) => entry.outcome === 'WAITLISTED' && (entry.offeringId == null || !entry.quotaCode))) {
      throw new AdmissionMeritListError(409, 'Waitlisted merit entries must identify a program offering and quota.');
    }
    const waitlistCount = await syncPublishedWaitlist(runId, actorId, entries, transaction);
    for (const entry of entries) {
      await sequelize.query(
        `UPDATE admission_applications
            SET merit_stage = :stage, merit_run_id = :runId, updated_at = NOW()
          WHERE id = :applicationId`,
        {
          replacements: {
            stage: entry.outcome,
            runId,
            applicationId: entry.applicationId,
          },
          type: QueryTypes.UPDATE,
          transaction,
        },
      );
      await sequelize.query(
        `INSERT INTO admission_application_events
         (application_id, event_type, actor_id, note, reason_code, metadata, occurred_at)
         VALUES (:applicationId, 'MERIT_LIST_PUBLISHED', :actorId, NULL, NULL, :metadata, NOW())`,
        {
          replacements: {
            applicationId: entry.applicationId,
            actorId,
            metadata: JSON.stringify({
              runId,
              outcome: entry.outcome,
              rank: entry.rank,
              meritScore: entry.meritScore,
              programOfferingId: entry.offeringId,
              quotaCode: entry.quotaCode,
              preferenceRank: entry.preferenceRank,
            }),
          },
          type: QueryTypes.INSERT,
          transaction,
        },
      );
    }
    await sequelize.query(
      `UPDATE admission_merit_runs SET status = 'PUBLISHED', published_by = :actorId,
              published_at = NOW(), updated_at = NOW() WHERE id = :runId`,
      { replacements: { runId, actorId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ADMISSION_MERIT_RUN_PUBLISHED', 'AdmissionMeritRun', runId, { entryCount: entries.length, waitlistCount }, transaction);
    await transaction.commit();
    return getMeritRun(runId);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function supersedeMeritRun(runId: number, replacementRunId: number, actorId: number | null) {
  if (!actorId) throw new AdmissionMeritListError(403, 'Authentication required.');
  const transaction = await sequelize.transaction();
  try {
    const runs = await selectRows<{ id: number; cycleId: number; roundNumber: number; scopeKey: string; status: string }>(
      `SELECT id, cycle_id AS cycleId, round_number AS roundNumber, scope_key AS scopeKey, status
         FROM admission_merit_runs WHERE id IN (:ids) ORDER BY id FOR UPDATE`,
      { ids: [runId, replacementRunId] },
      transaction,
    );
    const oldRun = runs.find((run) => run.id === runId);
    const replacement = runs.find((run) => run.id === replacementRunId);
    if (!oldRun || !replacement) throw new AdmissionMeritListError(404, 'Merit run not found.');
    if (oldRun.status !== 'PUBLISHED') throw new AdmissionMeritListError(409, 'Only a published merit run can be superseded.');
    if (replacement.status !== 'PUBLISHED' || replacement.cycleId !== oldRun.cycleId || replacement.scopeKey !== oldRun.scopeKey || replacement.roundNumber <= oldRun.roundNumber) {
      throw new AdmissionMeritListError(409, 'The replacement must be a later published run for the same cycle and scope.');
    }
    await sequelize.query(
      `UPDATE admission_merit_runs SET status = 'SUPERSEDED', superseded_by = :replacementRunId,
              updated_at = NOW() WHERE id = :runId`,
      { replacements: { runId, replacementRunId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'ADMISSION_MERIT_RUN_SUPERSEDED', 'AdmissionMeritRun', runId, { replacementRunId }, transaction);
    await transaction.commit();
    return getMeritRun(runId);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

export async function compareMeritRuns(firstRunId: number, secondRunId: number) {
  const runs = await selectRows<{ id: number; cycleId: number; status: string }>(
    'SELECT id, cycle_id AS cycleId, status FROM admission_merit_runs WHERE id IN (:ids)',
    { ids: [firstRunId, secondRunId] },
  );
  if (runs.length !== 2) throw new AdmissionMeritListError(404, 'One or both merit runs were not found.');
  const entries = await selectRows<{
    runId: number; applicationId: number; outcome: string; rank: number | null; score: number | null;
    offeringId: number | null; quotaCode: string | null;
  }>(
    `SELECT run_id AS runId, application_id AS applicationId, outcome,
            rank_position AS rank, merit_score AS score,
            program_admission_session_id AS offeringId, quota_code AS quotaCode
       FROM admission_merit_list_entries WHERE run_id IN (:ids)
      ORDER BY application_id, run_id`,
    { ids: [firstRunId, secondRunId] },
  );
  const byApplication = new Map<number, Map<number, typeof entries[number]>>();
  for (const entry of entries) {
    const values = byApplication.get(entry.applicationId) ?? new Map<number, typeof entry>();
    values.set(entry.runId, entry);
    byApplication.set(entry.applicationId, values);
  }
  return [...byApplication.entries()].map(([applicationId, values]) => {
    const first = values.get(firstRunId) ?? null;
    const second = values.get(secondRunId) ?? null;
    return {
      applicationId,
      first,
      second,
      changed: first?.outcome !== second?.outcome || first?.rank !== second?.rank || first?.offeringId !== second?.offeringId || first?.quotaCode !== second?.quotaCode,
    };
  });
}

export async function meritCutoffSummary(runId: number) {
  const run = await selectRows<{ id: number; status: string }>(
    'SELECT id, status FROM admission_merit_runs WHERE id = :runId',
    { runId },
  );
  if (!run[0]) throw new AdmissionMeritListError(404, 'Merit run not found.');
  return selectRows<JsonRecord>(
    `SELECT program_admission_session_id AS programOfferingId, quota_code AS quotaCode,
            COUNT(*) AS selectedCount, MIN(merit_score) AS lowestSelectedScore,
            MAX(rank_position) AS lastSelectedRank
       FROM admission_merit_list_entries
      WHERE run_id = :runId AND outcome = 'SELECTED'
      GROUP BY program_admission_session_id, quota_code
      ORDER BY program_admission_session_id, quota_code`,
    { runId },
  );
}

export async function candidateMeritPosition(applicationId: number, runId?: number) {
  const rows = await selectRows<JsonRecord>(
    `SELECT run.id AS runId, run.cycle_id AS cycleId, run.round_number AS roundNumber,
            run.status AS runStatus, entry.outcome, entry.rank_position AS rank,
            entry.merit_score AS meritScore, entry.program_admission_session_id AS programOfferingId,
            entry.quota_code AS quotaCode, entry.preference_rank AS preferenceRank
       FROM admission_merit_list_entries entry
       JOIN admission_merit_runs run ON run.id = entry.run_id
      WHERE entry.application_id = :applicationId AND run.status IN ('PUBLISHED', 'SUPERSEDED')
        AND (:runId IS NULL OR run.id = :runId)
      ORDER BY run.round_number DESC, run.id DESC LIMIT 1`,
    { applicationId, runId: runId ?? null },
  );
  return rows[0] ?? null;
}

function csvCell(value: unknown): string {
  const raw = value == null ? '' : String(value);
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function exportMeritRun(runId: number, rowLimit = 10000): Promise<string> {
  const run = await selectRows<{ id: number }>('SELECT id FROM admission_merit_runs WHERE id = :runId', { runId });
  if (!run[0]) throw new AdmissionMeritListError(404, 'Merit run not found.');
  const rows = await selectRows<{
    applicationId: number; rank: number | null; outcome: string; programOfferingId: number | null;
    quotaCode: string | null; meritScore: number | null; preferenceRank: number | null;
  }>(
    `SELECT application_id AS applicationId, rank_position AS rank, outcome,
            program_admission_session_id AS programOfferingId, quota_code AS quotaCode,
            merit_score AS meritScore, preference_rank AS preferenceRank
       FROM admission_merit_list_entries WHERE run_id = :runId
      ORDER BY rank_position, application_id LIMIT :rowLimit`,
    { runId, rowLimit },
  );
  const header = ['applicationId', 'rank', 'outcome', 'programOfferingId', 'quotaCode', 'meritScore', 'preferenceRank'];
  return [header, ...rows.map((row) => [row.applicationId, row.rank, row.outcome, row.programOfferingId, row.quotaCode, row.meritScore, row.preferenceRank])]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
}
