import { A, define } from '../../people/models/define.js';

export const HrSalaryComponent = define('HrSalaryComponent', 'hr_salary_components', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(120, false),
  componentType: A.en(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']),
  calcType: A.en(['FIXED', 'PERCENT_OF_COMPONENT', 'FORMULA', 'HOURLY', 'PER_CREDIT_HOUR'], false, 'FIXED'),
  baseComponentId: A.uint(),
  percent: A.dec('percent', 5, 2),
  formula: A.text(),
  isTaxable: A.bool(true),
  isStatutory: A.bool(false),
  displayOrder: A.uint(false, 1),
  status: A.en(['ACTIVE', 'INACTIVE'], false, 'ACTIVE'),
  paysOnAttendance: A.bool(false), employerPercent: A.dec('employerPercent', 5, 2), ceilingAmount: A.dec('ceilingAmount', 14, 2), formulaVariables: A.json('formulaVariables'),
});

export const HrPayScale = define('HrPayScale', 'hr_pay_scales', { id: A.id, code: A.str(40, false), name: A.str(150, false), grade: A.str(40, false), minimumBasic: A.dec('minimumBasic', 14, 2, false), maximumBasic: A.dec('maximumBasic', 14, 2, false), annualIncrementRule: A.json('annualIncrementRule', false), status: A.en(['DRAFT', 'ACTIVE', 'ARCHIVED'], false, 'DRAFT') });
export const HrTaxSlab = define('HrTaxSlab', 'hr_tax_slabs', { id: A.id, taxYear: A.str(20, false), lowerBound: A.dec('lowerBound', 14, 2, false), upperBound: A.dec('upperBound', 14, 2), rate: A.dec('rate', 5, 2, false), fixedAmount: A.dec('fixedAmount', 14, 2, false, 0) });
export const HrTaxExemption = define('HrTaxExemption', 'hr_tax_exemptions', { id: A.id, taxYear: A.str(20, false), code: A.str(50, false), name: A.str(150, false), amount: A.dec('amount', 14, 2, false), status: A.en(['ACTIVE', 'INACTIVE'], false, 'ACTIVE') });
export const HrLoanPolicy = define('HrLoanPolicy', 'hr_loan_policies', { id: A.id, loanType: A.en(['LOAN', 'ADVANCE']), maxMultipleBasic: A.uint(false, 1), maxConcurrent: A.uint(false, 1), maxInstallments: A.uint(false, 12), status: A.en(['ACTIVE', 'INACTIVE'], false, 'ACTIVE') });

export const HrSalaryStructure = define('HrSalaryStructure', 'hr_salary_structures', {
  id: A.id,
  code: A.str(40, false),
  name: A.str(150, false),
  appliesTo: A.json('appliesTo'),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
});

export const HrSalaryStructureItem = define('HrSalaryStructureItem', 'hr_salary_structure_items', {
  id: A.id,
  structureId: A.uint(false),
  componentId: A.uint(false),
  defaultAmount: A.dec('defaultAmount', 14, 2),
  defaultPercent: A.dec('defaultPercent', 5, 2),
});

export const HrCompensation = define('HrCompensation', 'hr_compensations', {
  id: A.id,
  employeeId: A.uint(false),
  structureId: A.uint(),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  basicAmount: A.dec('basicAmount', 14, 2, false),
  currency: A.str(3, false, 'PKR'),
  components: A.json('components'),
  status: A.en(['DRAFT', 'APPROVED', 'SUPERSEDED'], false, 'APPROVED'),
  reason: A.text(),
  createdBy: A.uint(),
  approvedBy: A.uint(),
  approvedAt: A.date(),
  payScaleId: A.uint(), componentOverrides: A.json('componentOverrides'), incrementRequestId: A.str(190),
});

export const HrStatutoryRuleSet = define('HrStatutoryRuleSet', 'hr_statutory_rule_sets', {
  id: A.id,
  ruleType: A.en(['INCOME_TAX', 'SOCIAL_SECURITY', 'EOBI', 'PROVIDENT_FUND', 'GRATUITY', 'MINIMUM_WAGE']),
  name: A.str(150, false),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
  enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  sourceNote: A.text(),
  config: A.json('config'),
});

export const HrLoan = define('HrLoan', 'hr_loans', {
  id: A.id,
  employeeId: A.uint(false),
  loanType: A.en(['LOAN', 'ADVANCE']),
  principal: A.dec('principal', 14, 2, false),
  installments: A.uint(false, 1),
  startPeriod: A.str(20, false),
  status: A.en(['REQUESTED', 'APPROVED', 'ACTIVE', 'COMPLETED', 'CANCELLED'], false, 'ACTIVE'),
  balance: A.dec('balance', 14, 2, false),
  approvedBy: A.uint(),
});

export const HrLoanInstallment = define('HrLoanInstallment', 'hr_loan_installments', {
  id: A.id,
  loanId: A.uint(false),
  duePeriod: A.str(20, false),
  amount: A.dec('amount', 14, 2, false),
  status: A.en(['PENDING', 'RECOVERED', 'SKIPPED'], false, 'PENDING'),
  deductedAt: A.dt(), payrollRunId: A.uint(),
});

export const HrPayrollPeriod = define('HrPayrollPeriod', 'hr_payroll_periods', {
  id: A.id,
  code: A.str(40, false),
  periodStart: A.date(false),
  periodEnd: A.date(false),
  payDate: A.date(false),
  status: A.en(['OPEN', 'CLOSED'], false, 'OPEN'),
});

export const HrPayrollInput = define('HrPayrollInput', 'hr_payroll_inputs', {
  id: A.id,
  periodId: A.uint(false),
  employeeId: A.uint(false),
  inputType: A.en(['BONUS', 'ALLOWANCE', 'DEDUCTION', 'OVERLOAD_HOURS', 'VISITING_HOURS', 'ARREARS', 'ADJUSTMENT']),
  componentId: A.uint(),
  quantity: A.dec('quantity', 6, 2),
  amount: A.dec('amount', 14, 2),
  reason: A.text(false),
  status: A.en(['PENDING', 'APPROVED', 'REJECTED'], false, 'APPROVED'),
  createdBy: A.uint(),
  approvedBy: A.uint(),
});

export const HrPayrollRun = define('HrPayrollRun', 'hr_payroll_runs', {
  id: A.id,
  periodId: A.uint(false),
  runType: A.en(['REGULAR', 'CORRECTION', 'SUPPLEMENTARY', 'FINAL_SETTLEMENT'], false, 'REGULAR'),
  status: A.en(['DRAFT', 'CALCULATED', 'REVIEWED', 'APPROVED', 'POSTED', 'LOCKED', 'PAID', 'REVERSED'], false, 'DRAFT'),
  preparedBy: A.uint(),
  reviewedBy: A.uint(),
  approvedBy: A.uint(),
  lockedAt: A.dt(),
  totals: A.json('totals'),
  warnings: A.json('warnings'),
  correctsRunId: A.uint(),
  scopeType: A.en(['ALL', 'EMPLOYEE_TYPE', 'DEPARTMENT'], false, 'ALL'), scopeValue: A.uint(), calculatedBy: A.uint(), calculationSnapshot: A.json('calculationSnapshot'), reviewedAt: A.dt(), approvedAt: A.dt(), postedAt: A.dt(), reopenedBy: A.uint(), reopenReason: A.text(),
});

export const HrPayrollAdjustment = define('HrPayrollAdjustment', 'hr_payroll_adjustments', { id: A.id, periodId: A.uint(false), employeeId: A.uint(false), componentId: A.uint(), inputType: A.en(['BONUS', 'ALLOWANCE', 'DEDUCTION', 'ARREARS', 'ADJUSTMENT']), amount: A.dec('amount', 14, 2, false), reason: A.text(false), status: A.en(['PENDING', 'APPROVED', 'REJECTED'], false, 'PENDING'), createdBy: A.uint(), approvedBy: A.uint(), approvedAt: A.dt() });
export const HrPayrollPosting = define('HrPayrollPosting', 'hr_payroll_postings', { id: A.id, runId: A.uint(false), status: A.en(['PENDING', 'POSTED', 'FAILED'], false, 'PENDING'), journalReference: A.str(120), payload: A.json('payload', false), postedAt: A.dt() });
export const HrPayrollBankExport = define('HrPayrollBankExport', 'hr_payroll_bank_exports', { id: A.id, runId: A.uint(false), formatCode: A.str(60, false), fileName: A.str(255, false), rowCount: A.uint(false, 0), contentHash: A.str(128, false), createdBy: A.uint() });
export const HrPayrollTaxStatement = define('HrPayrollTaxStatement', 'hr_payroll_tax_statements', { id: A.id, employeeId: A.uint(false), taxYear: A.str(20, false), postedRuns: A.json('postedRuns', false), annualGross: A.dec('annualGross', 14, 2, false), annualTax: A.dec('annualTax', 14, 2, false), issuedAt: A.dt(false) });

export const HrPayrollRunEmployee = define('HrPayrollRunEmployee', 'hr_payroll_run_employees', {
  id: A.id,
  runId: A.uint(false),
  employeeId: A.uint(false),
  compensationId: A.uint(),
  daysInPeriod: A.uint(false, 30),
  payableDays: A.dec('payableDays', 5, 2, false, 30.0),
  unpaidLeaveDays: A.dec('unpaidLeaveDays', 5, 2, false, 0),
  gross: A.dec('gross', 14, 2, false),
  totalDeductions: A.dec('totalDeductions', 14, 2, false),
  net: A.dec('net', 14, 2, false),
  employerCost: A.dec('employerCost', 14, 2, false),
  flags: A.json('flags'),
});

export const HrPayrollRunLine = define('HrPayrollRunLine', 'hr_payroll_run_lines', {
  id: A.id,
  runEmployeeId: A.uint(false),
  componentId: A.uint(),
  componentCode: A.str(40, false),
  description: A.str(150, false),
  lineType: A.en(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']),
  amount: A.dec('amount', 14, 2, false),
  isTaxable: A.bool(true),
  source: A.en(['STRUCTURE', 'ATTENDANCE', 'OVERLOAD', 'VISITING', 'LOAN', 'ADJUSTMENT', 'ARREARS', 'STATUTORY'], false, 'STRUCTURE'),
});

export const HrPayslip = define('HrPayslip', 'hr_payslips', {
  id: A.id,
  runEmployeeId: A.uint(false),
  payslipNumber: A.str(80, false),
  bodyHtml: A.text(false),
  data: A.json('data'),
  issuedAt: A.dt(false),
  firstViewedAt: A.dt(),
});

export const HrPayrollExport = define('HrPayrollExport', 'hr_payroll_exports', {
  id: A.id,
  runId: A.uint(false),
  exportType: A.en(['BANK_ADVICE', 'JOURNAL', 'STATUTORY']),
  fileName: A.str(255, false),
  contentHash: A.str(128, false),
  generatedBy: A.uint(),
});
