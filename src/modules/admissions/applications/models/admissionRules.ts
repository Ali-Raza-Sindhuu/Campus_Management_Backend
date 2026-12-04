import { DataTypes, Model } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, AdmissionSession, Program } from '../../../../models/index.js';
import { AdmissionQuotaType } from '../../student-records/models/admissionManagement.js';

export class AdmissionEligibilityRuleSet extends Model {
  declare id: number;
  declare cycleId: number;
  declare programId: number;
  declare version: number;
  declare name: string;
  declare description: string | null;
  declare lockedAt: Date | null;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AdmissionEligibilityRuleSet.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'cycle_id' },
  programId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'program_id' },
  version: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  name: { type: DataTypes.STRING(120), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: true },
  lockedAt: { type: DataTypes.DATE, allowNull: true, field: 'locked_at' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'admission_eligibility_rule_sets',
  underscored: true,
  indexes: [
    { unique: true, fields: ['cycle_id', 'program_id', 'version'] },
    { fields: ['cycle_id', 'program_id'] },
  ],
});

export class AdmissionEligibilityRule extends Model {
  declare id: number;
  declare ruleSetId: number;
  declare type: string;
  declare parameters: Record<string, unknown>;
  declare anyOfGroup: string | null;
  declare sequence: number;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AdmissionEligibilityRule.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  ruleSetId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'rule_set_id' },
  type: { type: DataTypes.STRING(40), allowNull: false },
  parameters: { type: DataTypes.JSON, allowNull: false },
  anyOfGroup: { type: DataTypes.STRING(40), allowNull: true, field: 'any_of_group' },
  sequence: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'admission_eligibility_rules',
  underscored: true,
  indexes: [
    { unique: true, fields: ['rule_set_id', 'sequence'] },
    { fields: ['rule_set_id', 'any_of_group'] },
  ],
});

export class AdmissionEligibilityEvaluation extends Model {
  declare id: number;
  declare applicationId: number;
  declare ruleSetId: number;
  declare ruleSetVersion: number;
  declare outcome: 'PASS' | 'FAIL';
  declare snapshot: Record<string, unknown>;
  declare evaluatedAt: Date;
  declare evaluatedBy: number | null;
}

AdmissionEligibilityEvaluation.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  applicationId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'application_id' },
  ruleSetId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'rule_set_id' },
  ruleSetVersion: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'rule_set_version' },
  outcome: { type: DataTypes.ENUM('PASS', 'FAIL'), allowNull: false },
  snapshot: { type: DataTypes.JSON, allowNull: false },
  evaluatedAt: { type: DataTypes.DATE, allowNull: false, field: 'evaluated_at' },
  evaluatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'evaluated_by' },
}, {
  sequelize,
  tableName: 'admission_eligibility_evaluations',
  underscored: true,
  updatedAt: false,
  indexes: [
    { fields: ['application_id', 'evaluated_at'] },
    { fields: ['rule_set_id', 'evaluated_at'] },
  ],
});

export class AdmissionMeritFormula extends Model {
  declare id: number;
  declare cycleId: number;
  declare programId: number;
  declare quotaTypeId: number | null;
  declare scopeKey: string;
  declare components: Array<Record<string, unknown>>;
  declare tieBreakOrder: string[];
  declare randomSeed: string;
  declare lockedAt: Date | null;
  declare createdBy: number | null;
  declare updatedBy: number | null;
}

AdmissionMeritFormula.init({
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  cycleId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'cycle_id' },
  programId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, field: 'program_id' },
  quotaTypeId: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'quota_type_id' },
  scopeKey: { type: DataTypes.STRING(48), allowNull: false, field: 'scope_key' },
  components: { type: DataTypes.JSON, allowNull: false },
  tieBreakOrder: { type: DataTypes.JSON, allowNull: false, field: 'tie_break_order' },
  randomSeed: { type: DataTypes.STRING(128), allowNull: false, field: 'random_seed' },
  lockedAt: { type: DataTypes.DATE, allowNull: true, field: 'locked_at' },
  createdBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'created_by' },
  updatedBy: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, field: 'updated_by' },
}, {
  sequelize,
  tableName: 'admission_merit_formulas',
  underscored: true,
  indexes: [
    { unique: true, fields: ['cycle_id', 'program_id', 'scope_key'] },
    { fields: ['cycle_id', 'program_id'] },
  ],
});

AdmissionEligibilityRuleSet.belongsTo(AdmissionSession, { foreignKey: 'cycleId', as: 'cycle' });
AdmissionEligibilityRuleSet.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
AdmissionEligibilityRuleSet.hasMany(AdmissionEligibilityRule, { foreignKey: 'ruleSetId', as: 'rules' });
AdmissionEligibilityRule.belongsTo(AdmissionEligibilityRuleSet, { foreignKey: 'ruleSetId', as: 'ruleSet' });
AdmissionEligibilityEvaluation.belongsTo(AdmissionApplication, { foreignKey: 'applicationId', as: 'application' });
AdmissionEligibilityEvaluation.belongsTo(AdmissionEligibilityRuleSet, { foreignKey: 'ruleSetId', as: 'ruleSet' });
AdmissionMeritFormula.belongsTo(AdmissionSession, { foreignKey: 'cycleId', as: 'cycle' });
AdmissionMeritFormula.belongsTo(Program, { foreignKey: 'programId', as: 'program' });
AdmissionMeritFormula.belongsTo(AdmissionQuotaType, { foreignKey: 'quotaTypeId', as: 'quotaType' });
