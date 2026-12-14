import { json, select, selectOne } from '../../shared/db/query.js';

const OPEN_CYCLE = `status = 'open' AND NOW() BETWEEN opens_at AND closes_at`;

async function rulesFor(ruleSetIds) {
  if (ruleSetIds.length === 0) return new Map();
  const rules = await select(`SELECT rs.id AS rule_set_id, rs.name AS rule_set_name, r.qualification_level, r.min_percent, r.required_subjects, r.note
    FROM eligibility_rule_sets rs JOIN eligibility_rules r ON r.rule_set_id = rs.id WHERE rs.id IN (:ids) ORDER BY r.id`, { ids: ruleSetIds }, ['minPercent']);
  const map = new Map();
  for (const rule of rules) {
    const entry = map.get(rule.ruleSetId) ?? { name: rule.ruleSetName, rules: [] };
    entry.rules.push({ qualificationLevel: rule.qualificationLevel, minPercent: rule.minPercent, requiredSubjects: json(rule.requiredSubjects, []), note: rule.note });
    map.set(rule.ruleSetId, entry);
  }
  return map;
}

const cycleColumns = 'id, code, name, opens_at, closes_at, test_date, merit_list_date, classes_start_on, application_fee';

export async function listOpenCycles() {
  const cycles = await select(`SELECT ${cycleColumns} FROM admission_cycles WHERE ${OPEN_CYCLE} ORDER BY closes_at`, {}, ['applicationFee']);
  if (cycles.length === 0) return [];
  const programs = await select(`SELECT acp.cycle_id, acp.total_seats, acp.requires_test, acp.requires_interview, acp.eligibility_rule_set_id,
      p.code, p.name, dl.code AS level_code, dl.name AS level_name, d.name AS department_name
    FROM admission_cycle_programs acp
    JOIN programs p ON p.id = acp.program_id JOIN degree_levels dl ON dl.id = p.degree_level_id JOIN departments d ON d.id = p.department_id
    WHERE acp.cycle_id IN (:ids) AND acp.status = 'open' ORDER BY dl.sort_order, p.name`, { ids: cycles.map((cycle) => cycle.id) }, ['totalSeats']);
  const rules = await rulesFor([...new Set(programs.map((program) => program.eligibilityRuleSetId).filter(Boolean))]);
  return cycles.map(({ id, ...cycle }) => ({
    ...cycle,
    programs: programs.filter((program) => program.cycleId === id).map(({ cycleId, eligibilityRuleSetId, ...program }) => ({
      ...program,
      eligibility: rules.get(eligibilityRuleSetId) ?? null,
    })),
  }));
}

/** Admission information for one programme (used by the programme detail page). */
export async function getProgramAdmission(programId) {
  const row = await selectOne(`SELECT c.code AS cycle_code, c.name AS cycle_name, c.closes_at, c.test_date, c.application_fee,
      acp.total_seats, acp.requires_test, acp.requires_interview, acp.eligibility_rule_set_id
    FROM admission_cycle_programs acp JOIN admission_cycles c ON c.id = acp.cycle_id
    WHERE acp.program_id = :programId AND acp.status = 'open' AND c.status = 'open' AND NOW() BETWEEN c.opens_at AND c.closes_at
    ORDER BY c.closes_at LIMIT 1`, { programId }, ['applicationFee', 'totalSeats']);
  if (!row) {
    const latest = await selectOne(`SELECT rs.id FROM admission_cycle_programs acp JOIN eligibility_rule_sets rs ON rs.id = acp.eligibility_rule_set_id
      WHERE acp.program_id = :programId ORDER BY acp.id DESC LIMIT 1`, { programId });
    const rules = latest ? await rulesFor([latest.id]) : new Map();
    return { isOpen: false, eligibility: latest ? rules.get(latest.id) : null };
  }
  const rules = await rulesFor(row.eligibilityRuleSetId ? [row.eligibilityRuleSetId] : []);
  const { eligibilityRuleSetId, ...rest } = row;
  return { isOpen: true, ...rest, eligibility: rules.get(eligibilityRuleSetId) ?? null };
}

export async function getEligibilityOverview() {
  const sets = await select('SELECT id, name FROM eligibility_rule_sets ORDER BY id');
  const rules = await rulesFor(sets.map((set) => set.id));
  const programs = await select(`SELECT DISTINCT acp.eligibility_rule_set_id, p.code, p.short_name FROM admission_cycle_programs acp
    JOIN programs p ON p.id = acp.program_id ORDER BY p.short_name`);
  return sets.map((set) => ({
    name: set.name,
    rules: rules.get(set.id)?.rules ?? [],
    programs: programs.filter((program) => program.eligibilityRuleSetId === set.id).map(({ code, shortName }) => ({ code, shortName })),
  }));
}
