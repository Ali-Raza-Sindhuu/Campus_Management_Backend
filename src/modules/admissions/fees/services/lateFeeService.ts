import { Op, type Transaction } from 'sequelize';
import { AdmissionApplication, ProgramAdmissionSession } from '../../../../models/index.js';
import { FeeAssessment, FeeChallan, FeeFineLedger, FeeFinePolicy, FeeStructure, type Row } from '../../student-records/models/admissionManagement.js';
import { fromMinor, toMinor } from './money.js';

const DAY = 86_400_000;
const iso = (date: Date): string => date.toISOString().slice(0, 10);
const parse = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const addDays = (date: Date, count: number): Date => new Date(date.getTime() + count * DAY);

function periodStart(first: Date, unit: number, frequency: string): Date {
  if (frequency === 'DAILY') return addDays(first, unit);
  const result = new Date(first);
  if (frequency === 'WEEKLY') result.setUTCDate(result.getUTCDate() + unit * 7);
  else result.setUTCMonth(result.getUTCMonth() + unit);
  return result;
}

function periodEnd(start: Date, frequency: string): Date {
  if (frequency === 'DAILY') return start;
  if (frequency === 'WEEKLY') return addDays(start, 6);
  const next = new Date(start);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return addDays(next, -1);
}

function unitsDue(first: Date, asOf: Date, frequency: string): number {
  if (asOf < first) return 0;
  if (frequency === 'DAILY') return Math.floor((asOf.getTime() - first.getTime()) / DAY) + 1;
  if (frequency === 'WEEKLY') return Math.floor((asOf.getTime() - first.getTime()) / (DAY * 7)) + 1;
  let units = 0;
  const cursor = new Date(first);
  while (cursor <= asOf && units < 1200) { units += 1; cursor.setUTCMonth(cursor.getUTCMonth() + 1); }
  return units;
}

async function findPolicy(challan: Row, asOf: string, transaction: Transaction): Promise<Row | null> {
  const assessment = await FeeAssessment.findByPk(challan.assessmentId, { transaction });
  const structure = assessment ? await FeeStructure.findByPk(assessment.feeStructureId, { transaction }) : null;
  const application = await AdmissionApplication.findByPk(challan.applicationId, { transaction });
  const offering = application ? await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction }) : null;
  const policies = await FeeFinePolicy.findAll({
    where: { isActive: true, effectiveFrom: { [Op.lte]: asOf }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: asOf } }] },
    order: [['effectiveFrom', 'DESC'], ['id', 'DESC']], transaction,
  });
  return policies.find((policy) => {
    const sessionMatches = policy.admissionSessionId == null || policy.admissionSessionId === structure?.admissionSessionId || policy.admissionSessionId === application?.admissionSessionId;
    const programMatches = policy.programId == null || policy.programId === structure?.programId || policy.programId === offering?.programId;
    return sessionMatches && programMatches;
  }) ?? null;
}

export async function accrueLateFeeForChallan(challanId: number, asOf: string, actorId: number | null, transaction: Transaction): Promise<{ challan: Row; added: number; policyId: number | null }> {
  const challan = await FeeChallan.findByPk(challanId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!challan) throw new Error('Challan not found');
  if (['CANCELLED', 'PAID', 'WAIVED', 'REFUNDED'].includes(String(challan.status))) return { challan, added: 0, policyId: null };
  if (String(challan.dueDate) >= asOf) return { challan, added: 0, policyId: null };
  const policy = await findPolicy(challan, asOf, transaction);
  if (!policy) return { challan, added: 0, policyId: null };
  const first = addDays(parse(String(challan.dueDate)), Number(policy.graceDays) + 1);
  const totalUnits = unitsDue(first, parse(asOf), String(policy.frequency));
  if (totalUnits <= 0) return { challan, added: 0, policyId: Number(policy.id) };
  const existing = await FeeFineLedger.findAll({ where: { challanId: challan.id }, transaction });
  const existingPeriods = new Set(existing.map((row) => `${row.periodStart}:${row.periodEnd}`));
  const principal = Math.max(0, toMinor(Number(challan.amountDue) - Number(challan.amountPaid)));
  const cap = policy.maximumFine == null ? null : toMinor(Number(policy.maximumFine));
  let current = existing.reduce((sum, row) => sum + toMinor(Number(row.fineAmount)), 0);
  let added = 0;
  for (let unit = 0; unit < totalUnits; unit += 1) {
    const start = periodStart(first, unit, String(policy.frequency));
    const end = periodEnd(start, String(policy.frequency));
    const key = `${iso(start)}:${iso(end)}`;
    if (existingPeriods.has(key)) continue;
    const base = policy.compounding ? principal + current : principal;
    const calculated = String(policy.fineType) === 'PERCENT' ? Math.round(base * Number(policy.rate) / 100) : toMinor(Number(policy.rate));
    const available = cap == null ? calculated : Math.max(0, cap - current);
    const fine = Math.max(0, Math.min(calculated, available));
    if (fine <= 0) break;
    await FeeFineLedger.create({ challanId: challan.id, applicationId: challan.applicationId, policyId: policy.id, periodStart: iso(start), periodEnd: iso(end), overdueUnits: unit + 1, baseAmount: fromMinor(base), rate: policy.rate, fineAmount: fromMinor(fine), source: 'ON_DEMAND', createdBy: actorId }, { transaction });
    current += fine; added += fine;
  }
  await challan.update({ lateFeeAccrued: fromMinor(current), status: challan.status === 'PENDING_VERIFICATION' ? challan.status : 'OVERDUE' }, { transaction });
  return { challan, added: fromMinor(added), policyId: Number(policy.id) };
}

export async function runLateFeeAccrual(asOf: string, actorId: number | null, transaction: Transaction): Promise<{ checked: number; overdue: number; added: number }> {
  const challans = await FeeChallan.findAll({ where: { status: { [Op.in]: ['UNPAID', 'PARTIALLY_PAID', 'OVERDUE', 'PENDING_VERIFICATION'] }, dueDate: { [Op.lt]: asOf } }, transaction, lock: transaction.LOCK.UPDATE });
  let overdue = 0; let added = 0;
  for (const challan of challans) { const result = await accrueLateFeeForChallan(challan.id, asOf, actorId, transaction); if (result.challan.status === 'OVERDUE') overdue += 1; added += result.added; }
  return { checked: challans.length, overdue, added };
}
