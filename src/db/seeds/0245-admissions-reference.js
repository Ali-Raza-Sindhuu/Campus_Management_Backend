import { QueryTypes } from 'sequelize';
import { insert } from './helpers.js';

/** Canonical admission configuration — safe to seed in every environment. */
export const productionSafe = true;

const quotaTypes = [
  ['OPEN','Open merit'], ['SPORTS','Sports'], ['DISABLED','Persons with disabilities'], ['HAFIZ','Hafiz-e-Quran'],
  ['EMPLOYEE_WARD','Employee ward'], ['FATA','Merged districts'], ['OVERSEAS','Overseas Pakistani'],
];
const documents = [
  ['CNIC','CNIC or B-Form',true,['application/pdf','image/jpeg','image/png']],
  ['MATRIC_DMC','Matric / O-level result',true,['application/pdf','image/jpeg','image/png']],
  ['INTER_DMC','Intermediate / A-level result',true,['application/pdf','image/jpeg','image/png']],
  ['PHOTO','Passport-size photograph',true,['image/jpeg','image/png']],
  ['DOMICILE','Domicile certificate',false,['application/pdf','image/jpeg','image/png']],
];

async function byCode(sequelize, table, code) {
  const [row] = await sequelize.query(`SELECT id FROM ${table} WHERE code=:code`, { replacements: { code }, type: QueryTypes.SELECT });
  return row?.id;
}

export async function run(sequelize) {
  for (const [code,name] of quotaTypes) if (!(await byCode(sequelize,'quota_types',code))) await insert(sequelize,'quota_types',{code,name,status:'active'});
  for (const [code,name,isMandatory,acceptedMime] of documents) if (!(await byCode(sequelize,'admission_document_types',code))) await insert(sequelize,'admission_document_types',{code,name,isMandatory,acceptedMime,status:'active'});
  const [formula] = await sequelize.query('SELECT id FROM merit_formulas WHERE name=:name', { replacements: { name:'Standard undergraduate merit' }, type: QueryTypes.SELECT });
  const formulaId = formula?.id ?? await insert(sequelize,'merit_formulas',{name:'Standard undergraduate merit',weights:{matric:10,intermediate:40,test:50,interview:0},tieBreakers:['intermediate','test','matric'],status:'active'});
  await sequelize.query('UPDATE admission_cycle_programs SET merit_formula_id=:formulaId WHERE merit_formula_id IS NULL',{replacements:{formulaId}});
  const openQuotaId=await byCode(sequelize,'quota_types','OPEN');
  await sequelize.query(`INSERT INTO admission_seat_quotas (cycle_program_id,quota_type_id,seats)
    SELECT cp.id,:openQuotaId,cp.total_seats FROM admission_cycle_programs cp
    LEFT JOIN admission_seat_quotas q ON q.cycle_program_id=cp.id AND q.quota_type_id=:openQuotaId
    WHERE q.id IS NULL`,{replacements:{openQuotaId}});
  const [sets] = await sequelize.query('SELECT id FROM eligibility_rule_sets LIMIT 1', { type: QueryTypes.SELECT });
  if (!sets) {
    const ruleSetId=await insert(sequelize,'eligibility_rule_sets',{name:'General undergraduate',summary:'Default undergraduate minimum qualifications.'});
    await insert(sequelize,'eligibility_rules',{ruleSetId,qualificationLevel:'matric',minPercent:50,requiredSubjects:[],note:'Matric / O-level or equivalent.'});
    await insert(sequelize,'eligibility_rules',{ruleSetId,qualificationLevel:'intermediate',minPercent:45,requiredSubjects:[],note:'Intermediate / A-level or equivalent.'});
  }
}
