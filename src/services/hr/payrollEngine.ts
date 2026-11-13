/**
 * Pure engine for calculating employee salary, proration, taxes, deductions and net pay.
 * Uses integer minor units where appropriate to eliminate floating-point drift.
 */
export interface ComponentInput {
  code: string;
  name: string;
  type: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
  calcType: 'FIXED' | 'PERCENT_OF_COMPONENT' | 'HOURLY' | 'PER_CREDIT_HOUR';
  baseComponentCode?: string;
  percent?: number;
  amount?: number;
  isTaxable?: boolean;
}

export interface TaxSlab {
  min: number;
  max: number | null;
  rate: number; // e.g. 0.05
  fixedAmount: number;
}

export interface PayrollLineItem {
  componentCode: string;
  description: string;
  lineType: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
  amount: number;
  isTaxable: boolean;
}

export interface PayrollCalculationResult {
  gross: number;
  totalDeductions: number;
  net: number;
  employerCost: number;
  lines: PayrollLineItem[];
  warnings: string[];
}

export function calculateEmployeeSalary(
  basicSalary: number,
  daysInPeriod: number,
  payableDays: number,
  components: ComponentInput[],
  taxSlabs: TaxSlab[] = [],
  loanDeduction = 0
): PayrollCalculationResult {
  const warnings: string[] = [];
  const lines: PayrollLineItem[] = [];

  // 1. Prorate basic salary if joiner/leaver or unpaid days
  const prorationRatio = daysInPeriod > 0 ? payableDays / daysInPeriod : 1;
  const proratedBasic = Math.round(basicSalary * prorationRatio);

  lines.push({
    componentCode: 'BASIC',
    description: 'Basic Salary (Prorated)',
    lineType: 'EARNING',
    amount: proratedBasic,
    isTaxable: true,
  });

  const componentAmounts: Record<string, number> = { BASIC: proratedBasic };

  // 2. Earnings & allowances
  for (const comp of components.filter((c) => c.type === 'EARNING')) {
    let amt = comp.amount ?? 0;
    if (comp.calcType === 'PERCENT_OF_COMPONENT' && comp.baseComponentCode) {
      const baseAmt = componentAmounts[comp.baseComponentCode] ?? proratedBasic;
      amt = Math.round(baseAmt * ((comp.percent ?? 0) / 100));
    }
    componentAmounts[comp.code] = amt;
    lines.push({
      componentCode: comp.code,
      description: comp.name,
      lineType: 'EARNING',
      amount: amt,
      isTaxable: comp.isTaxable ?? true,
    });
  }

  const gross = lines.filter((l) => l.lineType === 'EARNING').reduce((sum, l) => sum + l.amount, 0);

  // 3. Tax calculation (Annualized estimation / 12)
  const taxableGrossAnnual = gross * 12;
  let annualTax = 0;
  for (const slab of taxSlabs) {
    if (taxableGrossAnnual > slab.min) {
      const taxableInSlab = slab.max ? Math.min(taxableGrossAnnual - slab.min, slab.max - slab.min) : taxableGrossAnnual - slab.min;
      annualTax = slab.fixedAmount + taxableInSlab * slab.rate;
    }
  }
  const monthlyTax = Math.round(annualTax / 12);
  if (monthlyTax > 0) {
    lines.push({
      componentCode: 'INCOME_TAX',
      description: 'Income Tax (Withheld)',
      lineType: 'DEDUCTION',
      amount: monthlyTax,
      isTaxable: false,
    });
  }

  // 4. Other deductions
  for (const comp of components.filter((c) => c.type === 'DEDUCTION')) {
    let amt = comp.amount ?? 0;
    if (comp.calcType === 'PERCENT_OF_COMPONENT' && comp.baseComponentCode) {
      const baseAmt = componentAmounts[comp.baseComponentCode] ?? proratedBasic;
      amt = Math.round(baseAmt * ((comp.percent ?? 0) / 100));
    }
    lines.push({
      componentCode: comp.code,
      description: comp.name,
      lineType: 'DEDUCTION',
      amount: amt,
      isTaxable: false,
    });
  }

  // 5. Loan recovery
  if (loanDeduction > 0) {
    lines.push({
      componentCode: 'LOAN_INSTALLMENT',
      description: 'Loan / Advance Recovery',
      lineType: 'DEDUCTION',
      amount: loanDeduction,
      isTaxable: false,
    });
  }

  const totalDeductions = lines.filter((l) => l.lineType === 'DEDUCTION').reduce((sum, l) => sum + l.amount, 0);
  const net = gross - totalDeductions;

  if (net < 0) {
    warnings.push(`Negative net salary detected (${net})`);
  }

  return {
    gross,
    totalDeductions,
    net,
    employerCost: gross,
    lines,
    warnings,
  };
}
