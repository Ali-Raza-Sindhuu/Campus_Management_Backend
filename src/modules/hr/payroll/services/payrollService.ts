import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import {
  HrPayrollRun,
  HrPayrollPeriod,
  HrPayrollRunEmployee,
  HrPayrollRunLine,
  HrCompensation,
  HrLoanInstallment,
  HrSalaryComponent,
  HrTaxSlab,
  HrPayslip,
} from '../models/payroll.js';
import { HrEmployee } from '../../people/models/employee.js';
import { calculateEmployeeSalary } from './payrollEngine.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';


export async function calculatePayrollRun(
  periodId: number,
  actorUserId: number | null
): Promise<any> {
  const period = await HrPayrollPeriod.findByPk(periodId);
  if (!period) throw new HrError('Payroll period not found', 404);

  return sequelize.transaction(async (t: Transaction) => {
    let run = await HrPayrollRun.findOne({
      where: { periodId, runType: 'REGULAR' },
      transaction: t, lock: t.LOCK.UPDATE,
    });

    if (!run) {
      try {
        run = await HrPayrollRun.create({
          periodId,
          runType: 'REGULAR',
          status: 'DRAFT',
          preparedBy: actorUserId,
        }, { transaction: t });
      } catch (error) {
        if ((error as { name?: string }).name !== 'SequelizeUniqueConstraintError') throw error;
        run = await HrPayrollRun.findOne({ where: { periodId, runType: 'REGULAR' }, transaction: t, lock: t.LOCK.UPDATE });
        if (!run) throw error;
      }
    } else if (run.status === 'LOCKED' || run.status === 'PAID') {
      throw new HrError(`Cannot recalculate payroll run in status ${run.status}`, 409);
    }

    // Clean previous run employee lines if re-calculating
    const oldRunEmployees = await HrPayrollRunEmployee.findAll({
      where: { runId: run.id },
      transaction: t,
    });
    for (const re of oldRunEmployees) {
      await HrPayrollRunLine.destroy({ where: { runEmployeeId: re.id }, transaction: t });
    }
    await HrPayrollRunEmployee.destroy({ where: { runId: run.id }, transaction: t });

    // Active employees with compensation
    const activeEmployees = await HrEmployee.findAll({
      where: { status: 'ACTIVE' },
      transaction: t,
    });

    let totalGross = 0;
    let totalDeductions = 0;
    let totalNet = 0;
    const runWarnings: string[] = [];

    const configuredComponents = await HrSalaryComponent.findAll({ where: { status: 'ACTIVE' }, transaction: t });
    const taxSlabs = (await HrTaxSlab.findAll({ where: { taxYear: String(new Date(String(period.periodStart)).getUTCFullYear()) }, order: [['lowerBound', 'ASC']], transaction: t })).map((slab) => ({ min: Number(slab.lowerBound), max: slab.upperBound == null ? null : Number(slab.upperBound), rate: Number(slab.rate) / 100, fixedAmount: Number(slab.fixedAmount) }));

    for (const emp of activeEmployees) {
      const comp = await HrCompensation.findOne({
        where: { employeeId: emp.id, status: 'APPROVED' },
        order: [['effectiveFrom', 'DESC']],
        transaction: t,
      });

      const basicSalary = comp ? Number(comp.basicAmount) : 0;

      const components = configuredComponents.map((component) => ({ code: String(component.code), name: String(component.name), type: component.componentType as 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION', calcType: component.calcType as 'FIXED' | 'PERCENT_OF_COMPONENT' | 'HOURLY' | 'PER_CREDIT_HOUR', percent: component.percent == null ? undefined : Number(component.percent), amount: component.calcType === 'FIXED' ? Number((comp?.componentOverrides as Record<string, unknown> | null)?.[String(component.code)] ?? 0) : undefined, isTaxable: Boolean(component.isTaxable) })).filter((component) => component.code !== 'INCOME_TAX');
      const [installment] = await sequelize.query<{ id: number; amount: number; loan_id: number; balance: number }>('SELECT i.id,i.amount,i.loan_id,l.balance FROM hr_loan_installments i JOIN hr_loans l ON l.id=i.loan_id WHERE i.status=\'PENDING\' AND i.due_period=:periodCode AND l.employee_id=:employeeId AND l.status=\'ACTIVE\' LIMIT 1 FOR UPDATE', { replacements: { periodCode: period.code, employeeId: emp.id }, type: QueryTypes.SELECT, transaction: t });
      const loanDeduction = installment ? Math.min(Number(installment.amount), Number(installment.balance)) : 0;

      const calc = calculateEmployeeSalary(basicSalary, 30, 30, components, taxSlabs, loanDeduction);
      if (installment && loanDeduction > 0) await HrLoanInstallment.update({ payrollRunId: run.id }, { where: { id: installment.id }, transaction: t });

      const runEmp = await HrPayrollRunEmployee.create(
        {
          runId: run.id,
          employeeId: emp.id,
          compensationId: comp?.id ?? null,
          daysInPeriod: 30,
          payableDays: 30,
          unpaidLeaveDays: 0,
          gross: calc.gross,
          totalDeductions: calc.totalDeductions,
          net: calc.net,
          employerCost: calc.employerCost,
          flags: calc.warnings,
        },
        { transaction: t }
      );

      for (const line of calc.lines) {
        await HrPayrollRunLine.create(
          {
            runEmployeeId: runEmp.id,
            componentCode: line.componentCode,
            description: line.description,
            lineType: line.lineType,
            amount: line.amount,
            isTaxable: line.isTaxable,
            source: 'STRUCTURE',
          },
          { transaction: t }
        );
      }

      totalGross += calc.gross;
      totalDeductions += calc.totalDeductions;
      totalNet += calc.net;
      runWarnings.push(...calc.warnings);
    }

    await run.update(
      {
        status: 'CALCULATED',
        totals: { totalGross, totalDeductions, totalNet, employeeCount: activeEmployees.length },
        warnings: runWarnings,
      },
      { transaction: t }
    );

    await audit(actorUserId, 'HR_PAYROLL_CALCULATED', 'HrPayrollRun', run.id as number, { periodId, totalNet }, t);

    return run.toJSON();
  });
}

export async function lockPayrollRun(
  runId: number,
  actorUserId: number | null
): Promise<any> {
  return sequelize.transaction(async (t: Transaction) => {
    const run = await HrPayrollRun.findByPk(runId, { transaction: t });
    if (!run) throw new HrError('Payroll run not found', 404);

    if (run.status !== 'CALCULATED' && run.status !== 'REVIEWED' && run.status !== 'APPROVED') {
      throw new HrError(`Cannot lock payroll run in status ${run.status}`, 409);
    }

    await run.update(
      {
        status: 'LOCKED',
        lockedAt: new Date(),
        approvedBy: actorUserId,
      },
      { transaction: t }
    );

    // Generate immutable payslips for all run employees
    const runEmployees = await HrPayrollRunEmployee.findAll({
      where: { runId: run.id },
      transaction: t,
    });

    for (const re of runEmployees) {
      const emp = await HrEmployee.findByPk(re.employeeId as number, { transaction: t });
      const payslipNumber = `PS-${run.periodId}-${re.employeeId}-${Date.now().toString().slice(-4)}`;
      const html = `<h1>Payslip</h1><p>Employee: ${emp?.fullName}</p><p>Net: PKR ${re.net}</p>`;

      await HrPayslip.create(
        {
          runEmployeeId: re.id,
          payslipNumber,
          bodyHtml: html,
          data: { net: re.net, gross: re.gross, totalDeductions: re.totalDeductions },
          issuedAt: new Date(),
        },
        { transaction: t }
      );
    }

    await audit(actorUserId, 'HR_PAYROLL_LOCKED', 'HrPayrollRun', run.id as number, {}, t);

    return run.toJSON();
  });
}
