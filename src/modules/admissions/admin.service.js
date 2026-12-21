import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const invalid = (path, message) => new AppError(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const badState = (message) => new AppError(409, 'INVALID_STATE', message);
const where = (clauses) => clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

export async function admissionsLookups() {
  const [terms, programs, quotas, ruleSets, formulas, documentTypes, rooms, staff] = await Promise.all([
    select(`SELECT t.id, t.code, t.name, t.starts_on, t.ends_on FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.status <> 'cancelled' ORDER BY t.starts_on DESC`),
    select(`SELECT p.id, p.code, p.name, dl.code AS level_code, d.code AS department_code, d.name AS department_name FROM programs p JOIN degree_levels dl ON dl.id=p.degree_level_id JOIN departments d ON d.id=p.department_id WHERE p.status='active' AND p.deleted_at IS NULL ORDER BY p.name`),
    select("SELECT id, code, name FROM quota_types WHERE status='active' ORDER BY name"),
    select('SELECT id, name FROM eligibility_rule_sets ORDER BY name'),
    select("SELECT id, name, weights, tie_breakers FROM merit_formulas WHERE status='active' ORDER BY name"),
    select("SELECT id, code, name, is_mandatory, accepted_mime, status, version FROM admission_document_types WHERE status='active' ORDER BY name"),
    select("SELECT r.id, r.code, r.name, r.exam_capacity, r.capacity, b.name AS building_name FROM rooms r JOIN buildings b ON b.id=r.building_id WHERE r.status='active' AND r.deleted_at IS NULL AND r.is_bookable=1 ORDER BY b.name, r.code"),
    // Interview panels are HR employees with a portal account (docs/13 §11.0); ids stay user ids.
    select("SELECT u.id, e.full_name, u.email, e.employee_no, g.title AS designation_title, d.code AS department_code FROM employees e JOIN users u ON u.id = e.user_id JOIN designations g ON g.id = e.designation_id JOIN departments d ON d.id = e.department_id WHERE e.status IN ('active','on_leave') AND u.status = 'active' ORDER BY e.full_name"),
  ]);
  return { terms, programs, quotas, ruleSets, formulas: formulas.map((row) => ({ ...row, weights: json(row.weights, {}), tieBreakers: json(row.tieBreakers, []) })), documentTypes, rooms, staff };
}

/**
 * Dashboard period filter (docs/13 A-301). `days` = the last 30 days grouped by day, `weeks` = the last 12 weeks
 * grouped by the week's Monday, `months` = the last 12 months grouped by the first of the month. The window filters
 * the funnel and the programme breakdown as well as the trend, so all three charts describe the same stretch of time.
 */
const PERIODS = {
  days: { interval: 'INTERVAL 29 DAY', bucket: 'DATE(%s)' },
  weeks: { interval: 'INTERVAL 11 WEEK', bucket: 'DATE(DATE_SUB(%s, INTERVAL WEEKDAY(%s) DAY))' },
  months: { interval: 'INTERVAL 11 MONTH', bucket: "DATE(DATE_FORMAT(%s,'%Y-%m-01'))" },
};
const periodSql = (period) => {
  const chosen = PERIODS[period] ?? PERIODS.days;
  const since = period === 'days'
    ? `DATE_SUB(CURDATE(), ${chosen.interval})`
    : period === 'weeks'
      ? `DATE_SUB(DATE_SUB(CURDATE(), INTERVAL WEEKDAY(CURDATE()) DAY), ${chosen.interval})`
      : `DATE_SUB(DATE_FORMAT(CURDATE(),'%Y-%m-01'), ${chosen.interval})`;
  const at = 'COALESCE(a.submitted_at, a.created_at)';
  return { since, at, bucket: chosen.bucket.replaceAll('%s', at), window: `AND ${at} >= ${since}` };
};

export async function admissionsDashboard(cycleId, period = 'days') {
  const { bucket, window } = periodSql(period);
  const cycle = cycleId ? await selectOne('SELECT id, code, name, status, opens_at, closes_at FROM admission_cycles WHERE id=:id', { id: cycleId }) : await selectOne('SELECT id, code, name, status, opens_at, closes_at FROM admission_cycles ORDER BY opens_at DESC LIMIT 1');
  if (!cycle) return { cycle: null, period, kpis: { applications: 0, submitted: 0, feePaid: 0, eligible: 0, offers: 0, enrolled: 0, seatsFilledPercent: 0 }, funnel: [], byProgram: [], dailySubmissions: [], scrutinyQueue: [] };
  const [kpis, funnel, byProgram, dailySubmissions, scrutinyQueue] = await Promise.all([
    selectOne(`SELECT COUNT(*) AS applications,
      SUM(a.status <> 'draft') AS submitted,
      SUM(a.fee_status = 'paid') AS fee_paid,
      SUM(a.status = 'eligible') AS eligible,
      (SELECT COUNT(*) FROM admission_offers o JOIN admission_applications oa ON oa.id=o.application_id WHERE oa.cycle_id=:id AND o.status IN ('issued','accepted','fee_paid','enrolled')) AS offers,
      (SELECT COUNT(*) FROM admission_offers o JOIN admission_applications oa ON oa.id=o.application_id WHERE oa.cycle_id=:id AND o.status='enrolled') AS enrolled
      FROM admission_applications a WHERE a.cycle_id=:id`, { id: cycle.id }, ['applications','submitted','feePaid','eligible','offers','enrolled']),
    select(`SELECT a.status, COUNT(*) AS total FROM admission_applications a WHERE a.cycle_id=:id ${window} GROUP BY a.status ORDER BY FIELD(a.status,'draft','submitted','under_scrutiny','eligible','ineligible','test_scheduled','test_taken','in_merit','offered','offer_accepted','offer_declined','enrolled')`, { id: cycle.id }, ['total']),
    select(`SELECT p.code, p.name, COUNT(DISTINCT a.id) AS applications, SUM(o.status='enrolled') AS enrolled, SUM(cp.total_seats) AS seats
      FROM admission_cycle_programs cp JOIN programs p ON p.id=cp.program_id LEFT JOIN admission_application_preferences ap ON ap.cycle_program_id=cp.id LEFT JOIN admission_applications a ON a.id=ap.application_id AND a.cycle_id=:id ${window} LEFT JOIN admission_offers o ON o.application_id=a.id AND o.cycle_program_id=cp.id
      WHERE cp.cycle_id=:id GROUP BY cp.id,p.code,p.name ORDER BY applications DESC, p.code`, { id: cycle.id }, ['applications','enrolled','seats']),
    select(`SELECT ${bucket} AS date, COUNT(*) AS submissions FROM admission_applications a WHERE a.cycle_id=:id ${window} GROUP BY ${bucket} ORDER BY date`, { id: cycle.id }, ['submissions']),
    select(`SELECT a.id, a.application_no, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name'))) AS applicant_name, a.status, a.submitted_at FROM admission_applications a WHERE a.cycle_id=:id AND a.status IN ('submitted','under_scrutiny') ORDER BY a.submitted_at LIMIT 8`, { id: cycle.id }),
  ]);
  const seats = byProgram.reduce((sum, item) => sum + Number(item.seats ?? 0), 0);
  return { cycle, period, kpis: { ...kpis, seatsFilledPercent: seats ? Math.round((kpis.enrolled / seats) * 100) : 0 }, funnel, byProgram, dailySubmissions, scrutinyQueue };
}

export async function listCycles({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(c.code LIKE :search OR c.name LIKE :search)');
  if (filters.status) clauses.push('c.status=:status');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT c.id,c.code,c.name,c.intake_term_id,c.opens_at,c.closes_at,c.application_fee,c.admission_fee,c.test_date,c.merit_list_date,c.classes_start_on,c.status,c.version,t.code AS intake_term_code,
      (SELECT COUNT(*) FROM admission_cycle_programs cp WHERE cp.cycle_id=c.id) AS program_count,
      (SELECT COALESCE(SUM(cp.total_seats),0) FROM admission_cycle_programs cp WHERE cp.cycle_id=c.id) AS total_seats
      FROM admission_cycles c LEFT JOIN terms t ON t.id=c.intake_term_id ${where(clauses)} ORDER BY ${orderBy},c.id DESC LIMIT :limit OFFSET :offset`, replacements, ['programCount','totalSeats','applicationFee','admissionFee']);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM admission_cycles c ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

export async function getCycle(id) {
  const cycle = await selectOne(`SELECT c.*,t.code AS intake_term_code FROM admission_cycles c LEFT JOIN terms t ON t.id=c.intake_term_id WHERE c.id=:id`, { id }, ['applicationFee','admissionFee']);
  if (!cycle) throw notFound('Admission cycle not found');
  cycle.programs = await select(`SELECT cp.id,cp.program_id,cp.total_seats,cp.requires_test,cp.requires_interview,cp.eligibility_rule_set_id,cp.merit_formula_id,cp.status,cp.version,p.code AS program_code,p.name AS program_name,ers.name AS rule_set_name,mf.name AS merit_formula_name
    FROM admission_cycle_programs cp JOIN programs p ON p.id=cp.program_id LEFT JOIN eligibility_rule_sets ers ON ers.id=cp.eligibility_rule_set_id LEFT JOIN merit_formulas mf ON mf.id=cp.merit_formula_id WHERE cp.cycle_id=:id ORDER BY p.name`, { id });
  // AD2: the intake batch Academic term planning created for this programme and the cycle's intake term.
  const batches = await select(`SELECT id, code, program_id FROM batches WHERE intake_term_id=:termId AND status IN ('active','planned')`, { termId: cycle.intakeTermId ?? 0 });
  for (const program of cycle.programs) {
    const batch = batches.find((row) => Number(row.programId) === Number(program.programId));
    program.intakeBatch = batch ? { id: batch.id, code: batch.code } : null;
  }
  for (const program of cycle.programs) program.quotas = await select(`SELECT q.id,q.quota_type_id,q.seats,qt.code AS quota_code,qt.name AS quota_name FROM admission_seat_quotas q JOIN quota_types qt ON qt.id=q.quota_type_id WHERE q.cycle_program_id=:id ORDER BY qt.name`, { id: program.id });
  return cycle;
}

export async function createCycle(input, actor) {
  if (input.opensAt >= input.closesAt) throw invalid('closesAt','Closing time must be after opening time.');
  // AD1: the intake term comes from Academic term planning.
  const term = await selectOne("SELECT id FROM terms WHERE id=:id AND status <> 'cancelled'", { id: input.intakeTermId });
  if (!term) throw invalid('intakeTermId','Choose an intake term from Academic term planning.');
  if (await selectOne('SELECT id FROM admission_cycles WHERE code=:code', { code: input.code })) throw invalid('code','This cycle code is already used.');
  const id = await insertRow('admission_cycles', { code: input.code, name: input.name, intakeTermId: input.intakeTermId, opensAt: input.opensAt, closesAt: input.closesAt, applicationFee: input.applicationFee, admissionFee: input.admissionFee ?? 0, status: 'draft' });
  await audit({ userId: actor.userId, action: 'create', entityType: 'admission_cycle', entityId: id, after: input, context: actor.context });
  return getCycle(id);
}

export async function replaceCyclePrograms(cycleId, items, actor) {
  const cycle = await selectOne('SELECT id,status FROM admission_cycles WHERE id=:cycleId', { cycleId });
  if (!cycle) throw notFound('Admission cycle not found');
  if (cycle.status !== 'draft') throw badState('Programme seats can only change while the cycle is a draft.');
  // AD1: only active Academic programmes can be offered.
  if (items.length) {
    const active = new Set((await select("SELECT id FROM programs WHERE id IN (:ids) AND status='active' AND deleted_at IS NULL", { ids: items.map((item) => item.programId) })).map((row) => Number(row.id)));
    const inactive = items.find((item) => !active.has(Number(item.programId)));
    if (inactive) throw invalid('programs', 'Only active Academic programmes can be offered in a cycle.');
    for (const item of items) {
      const quotaSeats = (item.quotas ?? []).reduce((sum, quota) => sum + Number(quota.seats), 0);
      if (quotaSeats > item.totalSeats) throw invalid('programs', 'Quota seats cannot exceed the programme\'s total seats.');
    }
  }
  const transaction = await sequelize.transaction();
  try {
    await sequelize.query('DELETE FROM admission_cycle_programs WHERE cycle_id=:cycleId', { replacements: { cycleId }, type: QueryTypes.BULKDELETE, transaction });
    for (const item of items) {
      const [cycleProgramId] = await sequelize.query('INSERT INTO admission_cycle_programs (cycle_id,program_id,total_seats,requires_test,requires_interview,eligibility_rule_set_id,merit_formula_id,status) VALUES (:cycleId,:programId,:totalSeats,:requiresTest,:requiresInterview,:eligibilityRuleSetId,:meritFormulaId,\'open\')', { replacements: { cycleId, ...item }, type: QueryTypes.INSERT, transaction });
      for (const quota of item.quotas ?? []) await sequelize.query('INSERT INTO admission_seat_quotas (cycle_program_id,quota_type_id,seats) VALUES (:cycleProgramId,:quotaTypeId,:seats)', { replacements: { cycleProgramId, ...quota }, type: QueryTypes.INSERT, transaction });
    }
    await transaction.commit();
  } catch (error) { await transaction.rollback(); throw error; }
  await audit({ userId: actor.userId, action: 'update_program_seats', entityType: 'admission_cycle', entityId: cycleId, after: items, context: actor.context });
  return getCycle(cycleId);
}

export async function transitionCycle(id, action, actor) {
  const row = await selectOne('SELECT id,status,version,opens_at,closes_at FROM admission_cycles WHERE id=:id', { id });
  if (!row) throw notFound('Admission cycle not found');
  const next = { open: 'open', close: 'closed', archive: 'archived' }[action];
  const allowed = { draft: ['open'], open: ['close'], closed: ['archive'] };
  if (!allowed[row.status]?.includes(action)) throw badState(`Cannot ${action} a ${row.status} cycle.`);
  if (action === 'open') {
    const count = await selectOne('SELECT COUNT(*) AS total FROM admission_cycle_programs WHERE cycle_id=:id AND status=\'open\'', { id }, ['total']);
    if (!count.total) throw invalid('programs','Add at least one programme before opening this cycle.');
    if (row.closesAt <= new Date()) throw invalid('closesAt','Choose a future closing date before opening this cycle.');
  }
  const affected = await sequelize.query('UPDATE admission_cycles SET status=:next,version=version+1 WHERE id=:id AND version=:version', { replacements: { id, next, version: row.version }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409,'VERSION_CONFLICT','This cycle changed elsewhere. Reload and try again.');
  await audit({ userId: actor.userId, action, entityType: 'admission_cycle', entityId: id, before: { status: row.status }, after: { status: next }, context: actor.context });
  return getCycle(id);
}

export async function listLeads({ search, filters, orderBy, limit, offset }) {
  const clauses = [];
  if (search) clauses.push('(l.name LIKE :search OR l.email LIKE :search OR l.phone LIKE :search)');
  if (filters.status) clauses.push('l.status=:status');
  if (filters.program) clauses.push('p.code=:program');
  const replacements = { search: `%${search}%`, ...filters, limit, offset };
  const rows = await select(`SELECT l.id,l.name,l.email,l.phone,l.city,l.source,l.status,l.assigned_to,l.notes,l.message,l.version,l.created_at,l.updated_at,p.code AS program_code,p.name AS program_name,u.full_name AS assignee_name,
    (SELECT CONCAT(e.action,' · ',DATE_FORMAT(e.created_at,'%Y-%m-%d %H:%i')) FROM admission_lead_events e WHERE e.lead_id=l.id ORDER BY e.id DESC LIMIT 1) AS last_activity
    FROM admission_leads l LEFT JOIN programs p ON p.id=l.program_interest_id LEFT JOIN users u ON u.id=l.assigned_to ${where(clauses)} ORDER BY ${orderBy},l.id DESC LIMIT :limit OFFSET :offset`, replacements);
  const { total } = await selectOne(`SELECT COUNT(*) AS total FROM admission_leads l LEFT JOIN programs p ON p.id=l.program_interest_id ${where(clauses)}`, replacements, ['total']);
  return { rows, count: total };
}

export async function createLead(input, actor) {
  const id = await insertRow('admission_leads', { name: input.name, email: input.email, phone: input.phone, city: input.city ?? null, programInterestId: input.programInterestId ?? null, message: input.message ?? null, source: input.source, status: 'new', assignedTo: input.assignedTo ?? null, notes: input.notes ?? null });
  await insertRow('admission_lead_events',{leadId:id,actorUserId:actor.userId,action:'created',note:input.notes??null});
  await audit({ userId: actor.userId, action: 'create', entityType: 'admission_lead', entityId: id, after: input, context: actor.context });
  return selectOne('SELECT id,name,email,phone,city,program_interest_id,source,status,assigned_to,notes,message,version,created_at,updated_at FROM admission_leads WHERE id=:id', { id });
}

export async function updateLead(id, { status, assignedTo, notes, version }, actor) {
  const before = await selectOne('SELECT * FROM admission_leads WHERE id=:id', { id });
  if (!before) throw notFound('Lead not found');
  const transitions = { new: ['contacted','lost'], contacted: ['interested','applied','lost'], interested: ['applied','lost'], applied: ['lost'], lost: ['new'] };
  if (status && status !== before.status && !transitions[before.status]?.includes(status)) throw badState(`Lead cannot move from ${before.status} to ${status}.`);
  const affected = await sequelize.query('UPDATE admission_leads SET status=:status,assigned_to=:assignedTo,notes=:notes,version=version+1 WHERE id=:id AND version=:version', { replacements: { id, version, status: status ?? before.status, assignedTo: assignedTo ?? before.assignedTo, notes: notes ?? before.notes }, type: QueryTypes.BULKUPDATE });
  if (!affected) throw new AppError(409,'VERSION_CONFLICT','This lead changed elsewhere. Reload and try again.');
  await insertRow('admission_lead_events',{leadId:id,actorUserId:actor.userId,action:status&&status!==before.status?`status:${status}`:'updated',note:notes??null});
  await audit({ userId: actor.userId, action: 'update', entityType: 'admission_lead', entityId: id, before: { status: before.status }, after: { status: status ?? before.status, assignedTo, notes }, context: actor.context });
  return selectOne('SELECT id,name,email,phone,city,source,status,assigned_to,notes,message,version,created_at,updated_at FROM admission_leads WHERE id=:id', { id });
}

const setupTables = {
  'quota-types': { table: 'quota_types', columns: { code: 'code', name: 'name', status: 'status' }, fields: ['id','code','name','status','version'] },
  'merit-formulas': { table: 'merit_formulas', columns: { name: 'name', weights: 'weights', tieBreakers: 'tie_breakers', status: 'status' }, fields: ['id','name','weights','tie_breakers','status','version'] },
  'document-types': { table: 'admission_document_types', columns: { code: 'code', name: 'name', isMandatory: 'is_mandatory', acceptedMime: 'accepted_mime', status: 'status' }, fields: ['id','code','name','is_mandatory','accepted_mime','status','version'] },
};

export async function listSetup(resource) {
  if (resource === 'eligibility-rule-sets') {
    const sets = await select('SELECT id,name,summary FROM eligibility_rule_sets ORDER BY name');
    for (const set of sets) set.rules = await select('SELECT id,qualification_level,min_percent,required_subjects,min_test_score,note FROM eligibility_rules WHERE rule_set_id=:id ORDER BY id', { id: set.id });
    return sets;
  }
  const config = setupTables[resource];
  if (!config) throw notFound('Admissions setup resource not found');
  const rows = await select(`SELECT ${config.fields.map((field) => `\`${field}\``).join(',')} FROM ${config.table} ORDER BY ${config.fields.includes('code') ? 'code' : 'name'}`);
  return rows.map((row) => {
    if (row.weights) row.weights = json(row.weights, {});
    if (row.tieBreakers) row.tieBreakers = json(row.tieBreakers, []);
    if (row.acceptedMime) row.acceptedMime = json(row.acceptedMime, []);
    return row;
  });
}

export async function saveSetup(resource, input, actor) {
  if (resource === 'eligibility-rule-sets') {
    const id = input.id;
    let setId = id;
    if (id) {
      await sequelize.query('UPDATE eligibility_rule_sets SET name=:name,summary=:summary WHERE id=:id', { replacements: { ...input, id }, type: QueryTypes.BULKUPDATE });
      await sequelize.query('DELETE FROM eligibility_rules WHERE rule_set_id=:id', { replacements: { id }, type: QueryTypes.BULKDELETE });
    } else setId = await insertRow('eligibility_rule_sets', { name: input.name, summary: input.summary ?? null });
    for (const rule of input.rules) await insertRow('eligibility_rules', { ruleSetId: setId, qualificationLevel: rule.qualificationLevel, minPercent: rule.minPercent, requiredSubjects: rule.requiredSubjects ?? [], minTestScore: rule.minTestScore ?? null, note: rule.note ?? null });
    await audit({ userId: actor.userId, action: id ? 'update' : 'create', entityType: 'eligibility_rule_set', entityId: setId, after: input, context: actor.context });
    return (await listSetup(resource)).find((item) => Number(item.id) === Number(setId));
  }
  const config = setupTables[resource];
  if (!config) throw notFound('Admissions setup resource not found');
  const id = input.id;
  const row = Object.fromEntries(Object.entries(config.columns).filter(([key]) => input[key] !== undefined).map(([key, column]) => [key, input[key]]));
  let savedId = id;
  if (id) {
    const assignments = Object.keys(row).map((key) => `\`${config.columns[key]}\`=:${key}`).concat('version=version+1');
    const affected = await sequelize.query(`UPDATE ${config.table} SET ${assignments.join(',')} WHERE id=:id AND version=:version`, { replacements: { ...row, id, version: input.version }, type: QueryTypes.BULKUPDATE });
    if (!affected) throw new AppError(409,'VERSION_CONFLICT','This setup record changed elsewhere. Reload and try again.');
  } else savedId = await insertRow(config.table, { ...row, status: row.status ?? 'active' });
  await audit({ userId: actor.userId, action: id ? 'update' : 'create', entityType: `admissions_${resource}`, entityId: savedId, after: input, context: actor.context });
  return (await listSetup(resource)).find((item) => Number(item.id) === Number(savedId));
}

export async function deleteSetup(resource, id, actor) {
  const config = setupTables[resource];
  if (!config || resource === 'merit-formulas' || resource === 'document-types') throw new AppError(409,'INVALID_STATE','This setup record cannot be deleted; deactivate it instead.');
  const row = await selectOne(`SELECT id,code,name FROM ${config.table} WHERE id=:id`, { id });
  if (!row) throw notFound();
  if (resource === 'quota-types' && await selectOne('SELECT id FROM admission_seat_quotas WHERE quota_type_id=:id UNION SELECT id FROM admission_application_preferences WHERE quota_type_id=:id LIMIT 1', { id })) throw new AppError(409,'IN_USE','This quota is already used in admission data.');
  await sequelize.query(`DELETE FROM ${config.table} WHERE id=:id`, { replacements: { id }, type: QueryTypes.BULKDELETE });
  await audit({ userId: actor.userId, action: 'delete', entityType: `admissions_${resource}`, entityId: id, before: row, context: actor.context });
}
