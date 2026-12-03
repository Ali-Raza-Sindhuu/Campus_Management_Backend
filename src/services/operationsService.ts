import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { claimJob, withTransaction } from '../lib/concurrency.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import { getStudentStatus } from './studentStatus.js';
import { ensureAndLockFinanceAccount, postCharge, postCredit } from '../modules/finance/ledger/services/ledgerService.js';
import { getFeeClearance } from '../modules/finance/ledger/services/clearanceService.js';

type Row = Record<string, any>;
const tableFields: Record<string, string[]> = {
  buildings: ['code','name','type','address','status','version'], blocks: ['building_id','name','floor','version'], services: ['name','category','description','location','opening_hours','status','is_public','version'],
  hostelApplications: ['student_user_id','semester_id','preferences','status','reviewed_by','reason'],
  hostels: ['code','name','gender_policy','building_id','warden_employee_id','status','version'], rooms: ['hostel_id','room_no','floor','room_type','capacity','status','version'], beds: ['room_id','bed_no','status','version'], feePlans: ['hostel_id','room_type','fee_head_id','amount','period','refund_rule','version'], incidents: ['student_user_id','incident_date','category','description','action','status','version'],
  vehicles: ['registration_no','type','capacity','status','driver_employee_id','version'], routes: ['code','name','status','version'], stops: ['route_id','name','sequence','pickup_time','drop_time'], routeVehicles: ['route_id','vehicle_id','shift','seats_total','seats_taken','version'], transportFeePlans: ['route_id','stop_zone','fee_head_id','amount','period','refund_rule','version'],
  transportRequests: ['person_type','student_user_id','hr_employee_id','route_vehicle_id','stop_id','start_date','fee_plan_id','status','reviewed_by','reason'],
};
const tables: Record<string, string> = { buildings: 'campus_buildings', blocks: 'campus_blocks', services: 'campus_services', hostelApplications: 'hostel_applications', hostels: 'hostels', rooms: 'hostel_rooms', beds: 'hostel_beds', feePlans: 'hostel_fee_plans', incidents: 'hostel_incidents', vehicles: 'transport_vehicles', routes: 'transport_routes', stops: 'transport_stops', routeVehicles: 'transport_route_vehicles', transportFeePlans: 'transport_fee_plans', transportRequests: 'transport_subscription_requests' };
const camel = (key: string) => key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const output = (row: Row): Row => Object.fromEntries(Object.entries(row).map(([k, v]) => [camel(k), v]));
const tableFor = (resource: string) => { const table = tables[resource]; if (!table) throw new NotFoundError('Unknown operations resource'); return table; };

export async function listResource(resource: string, page: number, pageSize: number, q = '') {
  const table = tableFor(resource); const fields = tableFields[resource];
  const searchable = fields.filter((f) => ['code','name','category','status','room_no','registration_no'].includes(f));
  const where = q && searchable.length ? `WHERE ${searchable.map((f) => `\`${f}\` LIKE :q`).join(' OR ')}` : '';
  const replacements = { q: `%${q}%`, limit: pageSize, offset: (page - 1) * pageSize };
  const [items, count] = await Promise.all([
    sequelize.query(`SELECT * FROM \`${table}\` ${where} ORDER BY id DESC LIMIT :limit OFFSET :offset`, { replacements, type: QueryTypes.SELECT }),
    sequelize.query<{ total: number }>(`SELECT COUNT(*) AS total FROM \`${table}\` ${where}`, { replacements, type: QueryTypes.SELECT }),
  ]);
  return { items: items.map(output), meta: { page, pageSize, total: Number(count[0]?.total ?? 0) } };
}
export async function publicResource(resource: 'buildings'|'services') {
  const table = tableFor(resource);
  const where = resource === 'services' ? "WHERE is_public=1 AND status='ACTIVE'" : "WHERE status='ACTIVE'";
  const rows = await sequelize.query<Row>(`SELECT * FROM \`${table}\` ${where} ORDER BY name, id`, { type: QueryTypes.SELECT });
  return rows.map(output);
}

export async function createResource(resource: string, input: Row) {
  const table = tableFor(resource); const allowed = tableFields[resource]; const values = Object.fromEntries(allowed.filter((f) => input[f] !== undefined && f !== 'version').map((f) => [f, input[f]]));
  const cols = Object.keys(values); const now = new Date(); cols.push('created_at','updated_at'); values.created_at = now; values.updated_at = now;
  const [result] = await sequelize.query(`INSERT INTO \`${table}\` (${cols.map((c) => `\`${c}\``).join(',')}) VALUES (${cols.map((c) => `:${c}`).join(',')})`, { replacements: values, type: QueryTypes.INSERT });
  const id = Number(result); const [row] = await sequelize.query(`SELECT * FROM \`${table}\` WHERE id=:id`, { replacements: { id }, type: QueryTypes.SELECT }); return output(row as Row);
}

export async function updateResource(resource: string, id: number, input: Row) {
  const table = tableFor(resource); const allowed = tableFields[resource];
  return withTransaction(async (tx) => {
    const [current] = await sequelize.query<Row>(`SELECT * FROM \`${table}\` WHERE id=:id FOR UPDATE`, { replacements: { id }, type: QueryTypes.SELECT, transaction: tx });
    if (!current) throw new NotFoundError('Record not found');
    if (input.version !== undefined && Number(current.version) !== Number(input.version)) throw new ConflictError('The record was changed by another request. Reload and try again.');
    const changes = Object.fromEntries(allowed.filter((f) => f !== 'version' && input[f] !== undefined).map((f) => [f, input[f]]));
    const sets = Object.keys(changes).map((f) => `\`${f}\`=:${f}`); if (allowed.includes('version')) sets.push('version=version+1'); sets.push('updated_at=NOW()');
    if (sets.length) await sequelize.query(`UPDATE \`${table}\` SET ${sets.join(',')} WHERE id=:id`, { replacements: { ...changes, id }, type: QueryTypes.UPDATE, transaction: tx });
    const [row] = await sequelize.query<Row>(`SELECT * FROM \`${table}\` WHERE id=:id`, { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

async function studentActive(studentUserId: number, tx: Transaction): Promise<void> {
  const status = await getStudentStatus(studentUserId, tx); if (status !== 'ACTIVE') throw new ForbiddenError(`Student must be ACTIVE; current status is ${status ?? 'unknown'}.`);
  await ensureAndLockFinanceAccount(studentUserId, tx);
}
async function charge(studentUserId: number, amount: number, referenceType: string, referenceId: number, direction: 'charge'|'credit', tx: Transaction, feeHeadId: number | null, semesterId: number | null) {
  if (!(Number(amount) > 0)) return null;
  const input = { studentUserId, amount: Number(amount), referenceType, referenceId, feeHeadId, semesterId, description: `${referenceType} ${referenceId}`, idempotencyKey: `${referenceType.toLowerCase()}:${referenceId}:${direction}`, transaction: tx };
  return direction === 'charge' ? postCharge(input) : postCredit(input);
}

export async function allocate(input: { studentUserId: number; bedId: number; semesterId?: number; feePlanId?: number; startDate: string; actorId: number | null }) {
  return withTransaction(async (tx) => {
    await studentActive(input.studentUserId, tx);
    const [bed] = await sequelize.query<Row>('SELECT b.*, r.hostel_id, h.gender_policy, r.room_type FROM hostel_beds b JOIN hostel_rooms r ON r.id=b.room_id JOIN hostels h ON h.id=r.hostel_id WHERE b.id=:bedId FOR UPDATE', { replacements: { bedId: input.bedId }, type: QueryTypes.SELECT, transaction: tx });
    if (!bed || bed.status !== 'AVAILABLE') throw new ConflictError('The bed is not available.');
    const [profile] = await sequelize.query<Row>('SELECT gender FROM student_profiles WHERE user_id=:studentUserId FOR UPDATE', { replacements: { studentUserId: input.studentUserId }, type: QueryTypes.SELECT, transaction: tx });
    if (!profile?.gender) throw new ConflictError('The student gender is missing; hostel allocation cannot continue.');
    if (bed.gender_policy !== 'MIXED' && String(profile.gender).toUpperCase() !== bed.gender_policy) throw new ConflictError('The student gender does not match the hostel policy.');
    const [existing] = await sequelize.query<Row>("SELECT id FROM hostel_allocations WHERE active_student_key=:studentUserId LIMIT 1 FOR UPDATE", { replacements: { studentUserId: input.studentUserId }, type: QueryTypes.SELECT, transaction: tx });
    if (existing) throw new ConflictError('The student already has an active hostel allocation.');
    const [inserted] = await sequelize.query('INSERT INTO hostel_allocations (student_user_id,bed_id,semester_id,start_date,status,active_student_key,active_bed_key,fee_plan_id,created_at,updated_at) VALUES (:studentUserId,:bedId,:semesterId,:startDate,\'ACTIVE\',:studentUserId,:bedId,:feePlanId,NOW(),NOW())', { replacements: { ...input, semesterId: input.semesterId ?? null, feePlanId: input.feePlanId ?? null }, type: QueryTypes.INSERT, transaction: tx });
    const allocationId = Number(inserted); await sequelize.query("UPDATE hostel_beds SET status='OCCUPIED',version=version+1,updated_at=NOW() WHERE id=:bedId", { replacements: { bedId: input.bedId }, type: QueryTypes.UPDATE, transaction: tx });
    let plan: Row | undefined; if (input.feePlanId) [plan] = await sequelize.query<Row>('SELECT * FROM hostel_fee_plans WHERE id=:id', { replacements: { id: input.feePlanId }, type: QueryTypes.SELECT, transaction: tx });
    await charge(input.studentUserId, Number(plan?.amount ?? 0), 'HOSTEL_ALLOCATION', allocationId, 'charge', tx, plan?.fee_head_id ?? null, input.semesterId ?? null);
    await sequelize.query('INSERT INTO hostel_allocation_history (allocation_id,action,to_bed_id,actor_user_id,created_at) VALUES (:allocationId,\'ALLOCATED\',:bedId,:actorId,NOW())', { replacements: { allocationId, bedId: input.bedId, actorId: input.actorId }, type: QueryTypes.INSERT, transaction: tx });
    const [row] = await sequelize.query<Row>('SELECT * FROM hostel_allocations WHERE id=:id', { replacements: { id: allocationId }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function closeAllocation(id: number, action: 'VACATED'|'TRANSFERRED', actorId: number | null, toBedId?: number) {
  return withTransaction(async (tx) => {
    const [allocation] = await sequelize.query<Row>('SELECT * FROM hostel_allocations WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx });
    if (!allocation || allocation.status !== 'ACTIVE') throw new ConflictError('The allocation is not active.');
    await sequelize.query("UPDATE hostel_allocations SET status=:action,end_date=CURDATE(),active_student_key=NULL,active_bed_key=NULL,updated_at=NOW() WHERE id=:id", { replacements: { action, id }, type: QueryTypes.UPDATE, transaction: tx });
    await sequelize.query("UPDATE hostel_beds SET status='AVAILABLE',version=version+1,updated_at=NOW() WHERE id=:bedId", { replacements: { bedId: allocation.bed_id }, type: QueryTypes.UPDATE, transaction: tx });
    await sequelize.query('INSERT INTO hostel_allocation_history (allocation_id,action,from_bed_id,to_bed_id,actor_user_id,created_at) VALUES (:id,:action,:fromBed,:toBed,:actorId,NOW())', { replacements: { id, action, fromBed: allocation.bed_id, toBed: toBedId ?? null, actorId }, type: QueryTypes.INSERT, transaction: tx });
    const [chargeRow] = await sequelize.query<Row>("SELECT amount,fee_head_id,semester_id FROM student_ledger_entries WHERE reference_type='HOSTEL_ALLOCATION' AND reference_id=:id AND amount>0 LIMIT 1", { replacements: { id }, type: QueryTypes.SELECT, transaction: tx });
    const [plan] = await sequelize.query<Row>('SELECT period,refund_rule FROM hostel_fee_plans WHERE id=:id', { replacements: { id: allocation.fee_plan_id }, type: QueryTypes.SELECT, transaction: tx });
    const refund = calculateRefund(Number(chargeRow?.amount ?? 0), allocation.start_date, plan?.period, plan?.refund_rule);
    await charge(allocation.student_user_id, refund, 'HOSTEL_ALLOCATION_CREDIT', id, 'credit', tx, chargeRow?.fee_head_id ?? null, chargeRow?.semester_id ?? null);
    const [row] = await sequelize.query<Row>('SELECT * FROM hostel_allocations WHERE id=:id', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function subscribe(input: { personType: 'STUDENT'|'STAFF'; studentUserId?: number; hrEmployeeId?: number; routeVehicleId: number; stopId: number; startDate: string; feePlanId?: number; actorId: number | null }) {
  return withTransaction(async (tx) => {
    let personKey: string; if (input.personType === 'STUDENT') { if (!input.studentUserId) throw new ConflictError('studentUserId is required.'); await studentActive(input.studentUserId, tx); personKey = `S:${input.studentUserId}`; } else { if (!input.hrEmployeeId) throw new ConflictError('hrEmployeeId is required.'); const [employee] = await sequelize.query<Row>("SELECT id FROM hr_employees WHERE id=:id AND status='ACTIVE' FOR UPDATE", { replacements: { id: input.hrEmployeeId }, type: QueryTypes.SELECT, transaction: tx }); if (!employee) throw new ForbiddenError('An active HR employee is required.'); personKey = `E:${input.hrEmployeeId}`; }
    const [rv] = await sequelize.query<Row>('SELECT * FROM transport_route_vehicles WHERE id=:id FOR UPDATE', { replacements: { id: input.routeVehicleId }, type: QueryTypes.SELECT, transaction: tx }); if (!rv) throw new NotFoundError('Route vehicle not found.'); if (Number(rv.seats_taken) >= Number(rv.seats_total)) throw new ConflictError('No seats are available.');
    const [existing] = await sequelize.query<Row>("SELECT id FROM transport_subscriptions WHERE active_person_key=:personKey LIMIT 1 FOR UPDATE", { replacements: { personKey }, type: QueryTypes.SELECT, transaction: tx }); if (existing) throw new ConflictError('This person already has an active transport subscription.');
    const [inserted] = await sequelize.query("INSERT INTO transport_subscriptions (person_type,student_user_id,hr_employee_id,route_vehicle_id,stop_id,start_date,status,active_person_key,fee_plan_id,created_at,updated_at) VALUES (:personType,:studentUserId,:hrEmployeeId,:routeVehicleId,:stopId,:startDate,'ACTIVE',:personKey,:feePlanId,NOW(),NOW())", { replacements: { ...input, personKey, studentUserId: input.studentUserId ?? null, hrEmployeeId: input.hrEmployeeId ?? null, feePlanId: input.feePlanId ?? null }, type: QueryTypes.INSERT, transaction: tx });
    const subscriptionId = Number(inserted); await sequelize.query('UPDATE transport_route_vehicles SET seats_taken=seats_taken+1,version=version+1,updated_at=NOW() WHERE id=:id AND seats_taken<seats_total', { replacements: { id: input.routeVehicleId }, type: QueryTypes.UPDATE, transaction: tx });
    let plan: Row | undefined; if (input.feePlanId) [plan] = await sequelize.query<Row>('SELECT * FROM transport_fee_plans WHERE id=:id', { replacements: { id: input.feePlanId }, type: QueryTypes.SELECT, transaction: tx });
    if (input.personType === 'STUDENT') await charge(input.studentUserId!, Number(plan?.amount ?? 0), 'TRANSPORT_SUBSCRIPTION', subscriptionId, 'charge', tx, plan?.fee_head_id ?? null, null);
    await sequelize.query('INSERT INTO transport_subscription_history (subscription_id,action,actor_user_id,created_at) VALUES (:id,\'SUBSCRIBED\',:actorId,NOW())', { replacements: { id: subscriptionId, actorId: input.actorId }, type: QueryTypes.INSERT, transaction: tx });
    const [row] = await sequelize.query<Row>('SELECT * FROM transport_subscriptions WHERE id=:id', { replacements: { id: subscriptionId }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function endSubscription(id: number, actorId: number | null, action: 'ENDED'|'CANCELLED' = 'CANCELLED') {
  return withTransaction(async (tx) => { const [s] = await sequelize.query<Row>('SELECT * FROM transport_subscriptions WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); if (!s || s.status !== 'ACTIVE') throw new ConflictError('The subscription is not active.'); await sequelize.query('UPDATE transport_subscriptions SET status=:action,end_date=CURDATE(),active_person_key=NULL,updated_at=NOW() WHERE id=:id', { replacements: { id, action }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query('UPDATE transport_route_vehicles SET seats_taken=GREATEST(0,seats_taken-1),version=version+1,updated_at=NOW() WHERE id=:routeVehicleId', { replacements: { routeVehicleId: s.route_vehicle_id }, type: QueryTypes.UPDATE, transaction: tx }); const [chargeRow] = await sequelize.query<Row>("SELECT amount,fee_head_id,semester_id FROM student_ledger_entries WHERE reference_type='TRANSPORT_SUBSCRIPTION' AND reference_id=:id AND amount>0 LIMIT 1", { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); const [plan] = await sequelize.query<Row>('SELECT period,refund_rule FROM transport_fee_plans WHERE id=:id', { replacements: { id: s.fee_plan_id }, type: QueryTypes.SELECT, transaction: tx }); if (s.student_user_id) await charge(s.student_user_id, calculateRefund(Number(chargeRow?.amount ?? 0), s.start_date, plan?.period, plan?.refund_rule), 'TRANSPORT_SUBSCRIPTION_CREDIT', id, 'credit', tx, chargeRow?.fee_head_id ?? null, chargeRow?.semester_id ?? null); await sequelize.query('INSERT INTO transport_subscription_history (subscription_id,action,actor_user_id,created_at) VALUES (:id,:action,:actorId,NOW())', { replacements: { id, action, actorId }, type: QueryTypes.INSERT, transaction: tx }); const [row] = await sequelize.query<Row>('SELECT * FROM transport_subscriptions WHERE id=:id', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); return output(row); });
}

export async function hostelClearance(studentUserId: number) { const [allocation] = await sequelize.query<Row>('SELECT * FROM hostel_allocations WHERE student_user_id=:studentUserId AND status=\'ACTIVE\'', { replacements: { studentUserId }, type: QueryTypes.SELECT }); const incidentRows = await sequelize.query<Row>("SELECT COUNT(*) AS count FROM hostel_incidents WHERE student_user_id=:studentUserId AND status='OPEN'", { replacements: { studentUserId }, type: QueryTypes.SELECT }); const openIncidents = Number(incidentRows[0]?.count ?? 0); const clearance = await getFeeClearance(studentUserId); const unpaidHostelDues = await sequelize.query<Row>("SELECT COALESCE(SUM(amount),0) AS amount FROM student_ledger_entries WHERE student_user_id=:studentUserId AND reference_type LIKE 'HOSTEL_%'", { replacements: { studentUserId }, type: QueryTypes.SELECT }); const due = Number(unpaidHostelDues[0]?.amount ?? 0); return { cleared: !allocation && openIncidents === 0 && due <= 0, activeAllocation: allocation ?? null, openIncidents, unpaidHostelDues: Math.max(0, due), finance: clearance }; }
export async function transportClearance(studentUserId: number) { const [sub] = await sequelize.query("SELECT * FROM transport_subscriptions WHERE student_user_id=:studentUserId AND status='ACTIVE'", { replacements: { studentUserId }, type: QueryTypes.SELECT }); const [due] = await sequelize.query("SELECT COALESCE(SUM(amount),0) AS amount FROM student_ledger_entries WHERE student_user_id=:studentUserId AND reference_type LIKE 'TRANSPORT_%'", { replacements: { studentUserId }, type: QueryTypes.SELECT }); const unpaid = Math.max(0, Number((due as Row)?.amount ?? 0)); return { cleared: !sub && unpaid <= 0, activeSubscription: sub ?? null, unpaidTransportDues: unpaid }; }
export async function createHostelApplication(studentUserId: number, input: Row) { await withTransaction(async (tx) => { await studentActive(studentUserId, tx); await sequelize.query('INSERT INTO hostel_applications (student_user_id,semester_id,preferences,status,created_at,updated_at) VALUES (:studentUserId,:semesterId,:preferences,\'SUBMITTED\',NOW(),NOW())', { replacements: { studentUserId, semesterId: input.semesterId ?? null, preferences: JSON.stringify(input.preferences ?? {}) }, type: QueryTypes.INSERT, transaction: tx }); }); const [row] = await sequelize.query('SELECT * FROM hostel_applications WHERE student_user_id=:studentUserId ORDER BY id DESC LIMIT 1', { replacements: { studentUserId }, type: QueryTypes.SELECT }); return output(row as Row); }
export async function operationsClearance(studentUserId: number) { const libraryRows = await sequelize.query<Row>('SELECT COUNT(*) AS count FROM library_loans l JOIN library_members m ON m.id=l.member_id WHERE m.student_id=:studentUserId AND l.status IN (\'ISSUED\',\'OVERDUE\')', { replacements: { studentUserId }, type: QueryTypes.SELECT }); const openLoans = Number(libraryRows[0]?.count ?? 0); const hostel = await hostelClearance(studentUserId); const transport = await transportClearance(studentUserId); return { cleared: hostel.cleared && transport.cleared && openLoans === 0, library: { openLoans, cleared: openLoans === 0 }, hostel, transport }; }

function calculateRefund(amount: number, startDate: string | Date | null, period: string | undefined, rule: string | undefined): number {
  if (amount <= 0 || rule === 'NONE') return 0;
  if (rule === 'FULL') return amount;
  const start = new Date(startDate ?? new Date());
  const elapsed = Math.max(0, Math.floor((Date.now() - start.getTime()) / 86400000));
  const totalDays = period === 'MONTH' ? 30 : 180;
  return Math.round(amount * Math.max(0, totalDays - elapsed) / totalDays * 100) / 100;
}

export async function reviewHostelApplication(id: number, status: 'APPROVED'|'REJECTED'|'WAITLISTED', reason: string | null, actorId: number | null) {
  return withTransaction(async (tx) => {
    const [application] = await sequelize.query<Row>('SELECT * FROM hostel_applications WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx });
    if (!application || !['SUBMITTED', 'WAITLISTED'].includes(String(application.status))) throw new ConflictError('The hostel application is no longer reviewable.');
    if (status === 'APPROVED') await studentActive(Number(application.student_user_id), tx);
    await sequelize.query('UPDATE hostel_applications SET status=:status,reviewed_by=:actorId,reason=:reason,updated_at=NOW() WHERE id=:id', { replacements: { id, status, actorId, reason }, type: QueryTypes.UPDATE, transaction: tx });
    const [row] = await sequelize.query<Row>('SELECT * FROM hostel_applications WHERE id=:id', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function cancelHostelApplication(studentUserId: number, id: number) {
  return withTransaction(async (tx) => {
    const [application] = await sequelize.query<Row>("SELECT * FROM hostel_applications WHERE id=:id AND student_user_id=:studentUserId FOR UPDATE", { replacements: { id, studentUserId }, type: QueryTypes.SELECT, transaction: tx });
    if (!application || !['SUBMITTED', 'WAITLISTED'].includes(String(application.status))) throw new ConflictError('Only submitted or waitlisted applications can be cancelled.');
    await sequelize.query("UPDATE hostel_applications SET status='CANCELLED',updated_at=NOW() WHERE id=:id", { replacements: { id }, type: QueryTypes.UPDATE, transaction: tx });
    const [row] = await sequelize.query<Row>('SELECT * FROM hostel_applications WHERE id=:id', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function hostelAvailability(gender?: string, roomType?: string) {
  const rows = await sequelize.query<Row>(`SELECT h.id AS hostel_id,h.name AS hostel_name,h.gender_policy,r.id AS room_id,r.room_no,r.room_type,COUNT(b.id) AS available_beds
    FROM hostels h JOIN hostel_rooms r ON r.hostel_id=h.id JOIN hostel_beds b ON b.room_id=r.id
    WHERE h.status='ACTIVE' AND r.status='AVAILABLE' AND b.status='AVAILABLE'
      AND (:gender IS NULL OR h.gender_policy='MIXED' OR h.gender_policy=:gender)
      AND (:roomType IS NULL OR r.room_type=:roomType)
    GROUP BY h.id,h.name,h.gender_policy,r.id,r.room_no,r.room_type ORDER BY h.name,r.room_no`, { replacements: { gender: gender?.toUpperCase() ?? null, roomType: roomType ?? null }, type: QueryTypes.SELECT });
  return rows;
}

export async function generateBeds(roomId: number, count: number, actorId: number | null) {
  return withTransaction(async (tx) => {
    const [room] = await sequelize.query<Row>('SELECT * FROM hostel_rooms WHERE id=:roomId FOR UPDATE', { replacements: { roomId }, type: QueryTypes.SELECT, transaction: tx });
    if (!room) throw new NotFoundError('Hostel room not found.');
    if (count < 1 || count > 500) throw new ConflictError('Bed count must be between 1 and 500.');
    const [last] = await sequelize.query<Row>('SELECT bed_no FROM hostel_beds WHERE room_id=:roomId ORDER BY id DESC LIMIT 1', { replacements: { roomId }, type: QueryTypes.SELECT, transaction: tx });
    const start = Number.parseInt(String(last?.bed_no ?? '0'), 10) || 0; const created: number[] = [];
    for (let index = 1; index <= count; index += 1) { const bedNo = String(start + index); const [inserted] = await sequelize.query('INSERT INTO hostel_beds (room_id,bed_no,status,version,created_at,updated_at) VALUES (:roomId,:bedNo,\'AVAILABLE\',0,NOW(),NOW())', { replacements: { roomId, bedNo }, type: QueryTypes.INSERT, transaction: tx }); created.push(Number(inserted)); }
    await sequelize.query('UPDATE hostel_rooms SET capacity=capacity+:count,version=version+1,updated_at=NOW() WHERE id=:roomId', { replacements: { roomId, count }, type: QueryTypes.UPDATE, transaction: tx });
    return { roomId, createdBedIds: created, count, actorId };
  });
}

export async function occupancyReport() { return sequelize.query<Row>(`SELECT h.id,h.code,h.name,COUNT(DISTINCT r.id) AS rooms,COUNT(b.id) AS beds,COALESCE(SUM(b.status='OCCUPIED'),0) AS occupiedBeds,COALESCE(SUM(b.status='AVAILABLE'),0) AS availableBeds FROM hostels h LEFT JOIN hostel_rooms r ON r.hostel_id=h.id LEFT JOIN hostel_beds b ON b.room_id=r.id GROUP BY h.id,h.code,h.name ORDER BY h.name`, { type: QueryTypes.SELECT }); }

export async function promoteWaitlistForBed(bedId: number) {
  const periodKey = `${bedId}:${new Date().toISOString().slice(0, 10)}`; if (!(await claimJob('hostel-waitlist-promotion', periodKey))) return { claimed: false, promoted: null };
  return withTransaction(async (tx) => {
    const [bed] = await sequelize.query<Row>('SELECT b.*,r.hostel_id,r.room_type,h.gender_policy FROM hostel_beds b JOIN hostel_rooms r ON r.id=b.room_id JOIN hostels h ON h.id=r.hostel_id WHERE b.id=:bedId FOR UPDATE', { replacements: { bedId }, type: QueryTypes.SELECT, transaction: tx });
    if (!bed || bed.status !== 'AVAILABLE') return { claimed: true, promoted: null };
    const applications = await sequelize.query<Row>("SELECT * FROM hostel_applications WHERE status='WAITLISTED' ORDER BY created_at,id FOR UPDATE", { type: QueryTypes.SELECT, transaction: tx });
    for (const application of applications) {
      const [profile] = await sequelize.query<Row>('SELECT gender FROM student_profiles WHERE user_id=:studentUserId FOR UPDATE', { replacements: { studentUserId: application.student_user_id }, type: QueryTypes.SELECT, transaction: tx });
      const preferences = typeof application.preferences === 'string' ? JSON.parse(application.preferences) as Record<string, unknown> : (application.preferences as Record<string, unknown> | null) ?? {};
      const genderMatches = bed.gender_policy === 'MIXED' || String(profile?.gender ?? '').toUpperCase() === bed.gender_policy;
      const roomMatches = !preferences.roomType || preferences.roomType === bed.room_type;
      if (!profile?.gender || !genderMatches || !roomMatches || (await getStudentStatus(Number(application.student_user_id), tx)) !== 'ACTIVE') continue;
      const [existing] = await sequelize.query<Row>("SELECT id FROM hostel_allocations WHERE active_student_key=:studentUserId LIMIT 1 FOR UPDATE", { replacements: { studentUserId: application.student_user_id }, type: QueryTypes.SELECT, transaction: tx }); if (existing) continue;
      const [inserted] = await sequelize.query("INSERT INTO hostel_allocations (student_user_id,bed_id,semester_id,start_date,status,active_student_key,active_bed_key,created_at,updated_at) VALUES (:studentUserId,:bedId,:semesterId,CURDATE(),'ACTIVE',:studentUserId,:bedId,NOW(),NOW())", { replacements: { studentUserId: application.student_user_id, bedId, semesterId: application.semester_id }, type: QueryTypes.INSERT, transaction: tx });
      const allocationId = Number(inserted); await sequelize.query("UPDATE hostel_beds SET status='OCCUPIED',version=version+1,updated_at=NOW() WHERE id=:bedId", { replacements: { bedId }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query("UPDATE hostel_applications SET status='APPROVED',reason='Promoted from waitlist',updated_at=NOW() WHERE id=:applicationId", { replacements: { applicationId: application.id }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query("INSERT INTO hostel_allocation_history (allocation_id,action,to_bed_id,created_at) VALUES (:allocationId,'WAITLIST_PROMOTED',:bedId,NOW())", { replacements: { allocationId, bedId }, type: QueryTypes.INSERT, transaction: tx }); return { claimed: true, promoted: { applicationId: application.id, allocationId, studentUserId: application.student_user_id, bedId } };
    }
    return { claimed: true, promoted: null };
  });
}

export async function closeAllocationAndPromote(id: number, action: 'VACATED'|'TRANSFERRED', actorId: number | null, toBedId?: number) { const [before] = await sequelize.query<Row>('SELECT bed_id FROM hostel_allocations WHERE id=:id', { replacements: { id }, type: QueryTypes.SELECT }); const result = await closeAllocation(id, action, actorId, toBedId); if (before?.bed_id) await promoteWaitlistForBed(Number(before.bed_id)); return result; }

export async function transferAllocation(id: number, toBedId: number, actorId: number | null) {
  return withTransaction(async (tx) => {
    const [current] = await sequelize.query<Row>('SELECT * FROM hostel_allocations WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx });
    if (!current || current.status !== 'ACTIVE') throw new ConflictError('The allocation is not active.');
    await studentActive(Number(current.student_user_id), tx);
    const [bed] = await sequelize.query<Row>('SELECT * FROM hostel_beds WHERE id=:bedId FOR UPDATE', { replacements: { bedId: toBedId }, type: QueryTypes.SELECT, transaction: tx });
    if (!bed || bed.status !== 'AVAILABLE') throw new ConflictError('The transfer bed is not available.');
    const [newAllocation] = await sequelize.query("INSERT INTO hostel_allocations (student_user_id,bed_id,semester_id,start_date,status,active_student_key,active_bed_key,fee_plan_id,created_at,updated_at) VALUES (:studentUserId,:bedId,:semesterId,CURDATE(),'ACTIVE',:studentUserId,:bedId,:feePlanId,NOW(),NOW())", { replacements: { studentUserId: current.student_user_id, bedId: toBedId, semesterId: current.semester_id, feePlanId: current.fee_plan_id }, type: QueryTypes.INSERT, transaction: tx });
    const newId = Number(newAllocation); await sequelize.query("UPDATE hostel_allocations SET status='TRANSFERRED',end_date=CURDATE(),active_student_key=NULL,active_bed_key=NULL,updated_at=NOW() WHERE id=:id", { replacements: { id }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query("UPDATE hostel_beds SET status='AVAILABLE',version=version+1,updated_at=NOW() WHERE id=:bedId", { replacements: { bedId: current.bed_id }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query("UPDATE hostel_beds SET status='OCCUPIED',version=version+1,updated_at=NOW() WHERE id=:bedId", { replacements: { bedId: toBedId }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query("INSERT INTO hostel_allocation_history (allocation_id,action,from_bed_id,to_bed_id,actor_user_id,created_at) VALUES (:id,'TRANSFERRED',:fromBed,:toBed,:actorId,NOW()),(:newId,'TRANSFERRED',:fromBed,:toBed,:actorId,NOW())", { replacements: { id, newId, fromBed: current.bed_id, toBed: toBedId, actorId }, type: QueryTypes.INSERT, transaction: tx });
    const [chargeRow] = await sequelize.query<Row>("SELECT amount,fee_head_id,semester_id FROM student_ledger_entries WHERE reference_type='HOSTEL_ALLOCATION' AND reference_id=:id AND amount>0 LIMIT 1", { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); const [plan] = await sequelize.query<Row>('SELECT period,refund_rule FROM hostel_fee_plans WHERE id=:id', { replacements: { id: current.fee_plan_id }, type: QueryTypes.SELECT, transaction: tx }); await charge(Number(current.student_user_id), calculateRefund(Number(chargeRow?.amount ?? 0), current.start_date, plan?.period, plan?.refund_rule), 'HOSTEL_TRANSFER_CREDIT', id, 'credit', tx, chargeRow?.fee_head_id ?? null, chargeRow?.semester_id ?? null); await charge(Number(current.student_user_id), Number(chargeRow?.amount ?? 0), 'HOSTEL_TRANSFER_CHARGE', newId, 'charge', tx, chargeRow?.fee_head_id ?? null, chargeRow?.semester_id ?? null);
    const [row] = await sequelize.query<Row>('SELECT * FROM hostel_allocations WHERE id=:id', { replacements: { id: newId }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function transportReports() {
  const seatsByRoute = await sequelize.query<Row>('SELECT r.id,r.code,r.name,SUM(rv.seats_total) AS seatsTotal,SUM(rv.seats_taken) AS seatsTaken,SUM(rv.seats_total-rv.seats_taken) AS seatsAvailable FROM transport_routes r LEFT JOIN transport_route_vehicles rv ON rv.route_id=r.id GROUP BY r.id,r.code,r.name ORDER BY r.name', { type: QueryTypes.SELECT });
  const subscribersByRoute = await sequelize.query<Row>("SELECT r.id,r.code,r.name,COUNT(s.id) AS subscribers FROM transport_routes r LEFT JOIN transport_route_vehicles rv ON rv.route_id=r.id LEFT JOIN transport_subscriptions s ON s.route_vehicle_id=rv.id AND s.status='ACTIVE' GROUP BY r.id,r.code,r.name ORDER BY r.name", { type: QueryTypes.SELECT });
  const unpaid = await sequelize.query<Row>("SELECT s.student_user_id AS studentUserId,COALESCE(SUM(le.amount),0) AS unpaidTransportDues FROM transport_subscriptions s JOIN student_ledger_entries le ON le.student_user_id=s.student_user_id WHERE s.student_user_id IS NOT NULL AND le.reference_type LIKE 'TRANSPORT_%' GROUP BY s.student_user_id HAVING unpaidTransportDues>0", { type: QueryTypes.SELECT });
  return { seatsByRoute, subscribersByRoute, unpaidTransportDues: unpaid };
}

export async function transferSubscription(id: number, routeVehicleId: number, stopId: number, actorId: number | null) {
  return withTransaction(async (tx) => {
    const [current] = await sequelize.query<Row>('SELECT * FROM transport_subscriptions WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); if (!current || current.status !== 'ACTIVE') throw new ConflictError('The subscription is not active.');
    const [target] = await sequelize.query<Row>('SELECT * FROM transport_route_vehicles WHERE id=:id FOR UPDATE', { replacements: { id: routeVehicleId }, type: QueryTypes.SELECT, transaction: tx }); if (!target || Number(target.seats_taken) >= Number(target.seats_total)) throw new ConflictError('No seats are available on the target route.');
    const personKey = current.active_person_key; await sequelize.query("UPDATE transport_subscriptions SET status='ENDED',end_date=CURDATE(),active_person_key=NULL,updated_at=NOW() WHERE id=:id", { replacements: { id }, type: QueryTypes.UPDATE, transaction: tx }); await sequelize.query('UPDATE transport_route_vehicles SET seats_taken=GREATEST(0,seats_taken-1),version=version+1,updated_at=NOW() WHERE id=:id', { replacements: { id: current.route_vehicle_id }, type: QueryTypes.UPDATE, transaction: tx });
    const [inserted] = await sequelize.query("INSERT INTO transport_subscriptions (person_type,student_user_id,hr_employee_id,route_vehicle_id,stop_id,start_date,status,active_person_key,fee_plan_id,created_at,updated_at) VALUES (:personType,:studentUserId,:hrEmployeeId,:routeVehicleId,:stopId,CURDATE(),'ACTIVE',:personKey,:feePlanId,NOW(),NOW())", { replacements: { personType: current.person_type, studentUserId: current.student_user_id, hrEmployeeId: current.hr_employee_id, routeVehicleId, stopId, personKey, feePlanId: current.fee_plan_id }, type: QueryTypes.INSERT, transaction: tx }); const newId = Number(inserted); await sequelize.query('UPDATE transport_route_vehicles SET seats_taken=seats_taken+1,version=version+1,updated_at=NOW() WHERE id=:id AND seats_taken<seats_total', { replacements: { id: routeVehicleId }, type: QueryTypes.UPDATE, transaction: tx });
    const [chargeRow] = await sequelize.query<Row>("SELECT amount,fee_head_id,semester_id FROM student_ledger_entries WHERE reference_type='TRANSPORT_SUBSCRIPTION' AND reference_id=:id AND amount>0 LIMIT 1", { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); const [plan] = await sequelize.query<Row>('SELECT period,refund_rule FROM transport_fee_plans WHERE id=:id', { replacements: { id: current.fee_plan_id }, type: QueryTypes.SELECT, transaction: tx }); if (current.student_user_id) { await charge(current.student_user_id, calculateRefund(Number(chargeRow?.amount ?? 0), current.start_date, plan?.period, plan?.refund_rule), 'TRANSPORT_TRANSFER_CREDIT', id, 'credit', tx, chargeRow?.fee_head_id ?? null, chargeRow?.semester_id ?? null); await charge(current.student_user_id, Number(chargeRow?.amount ?? 0), 'TRANSPORT_TRANSFER_CHARGE', newId, 'charge', tx, chargeRow?.fee_head_id ?? null, chargeRow?.semester_id ?? null); }
    await sequelize.query("INSERT INTO transport_subscription_history (subscription_id,action,actor_user_id,details,created_at) VALUES (:id,'TRANSFERRED',:actorId,:details,NOW()),(:newId,'TRANSFERRED',:actorId,:details,NOW())", { replacements: { id, newId, actorId, details: JSON.stringify({ fromRouteVehicleId: current.route_vehicle_id, toRouteVehicleId: routeVehicleId }) }, type: QueryTypes.INSERT, transaction: tx }); const [row] = await sequelize.query<Row>('SELECT * FROM transport_subscriptions WHERE id=:id', { replacements: { id: newId }, type: QueryTypes.SELECT, transaction: tx }); return output(row);
  });
}

export async function requestTransportSubscription(input: Parameters<typeof subscribe>[0]) {
  const [settings] = await sequelize.query<Row>('SELECT auto_approve FROM transport_settings ORDER BY id LIMIT 1', { type: QueryTypes.SELECT });
  if (settings?.auto_approve) return { approved: true, subscription: await subscribe(input) };
  return withTransaction(async (tx) => {
    if (input.personType === 'STUDENT') { if (!input.studentUserId) throw new ConflictError('studentUserId is required.'); await studentActive(input.studentUserId, tx); }
    const [inserted] = await sequelize.query("INSERT INTO transport_subscription_requests (person_type,student_user_id,hr_employee_id,route_vehicle_id,stop_id,start_date,fee_plan_id,status,created_at,updated_at) VALUES (:personType,:studentUserId,:hrEmployeeId,:routeVehicleId,:stopId,:startDate,:feePlanId,'PENDING',NOW(),NOW())", { replacements: { ...input, studentUserId: input.studentUserId ?? null, hrEmployeeId: input.hrEmployeeId ?? null, feePlanId: input.feePlanId ?? null }, type: QueryTypes.INSERT, transaction: tx });
    const [row] = await sequelize.query<Row>('SELECT * FROM transport_subscription_requests WHERE id=:id', { replacements: { id: Number(inserted) }, type: QueryTypes.SELECT, transaction: tx }); return { approved: false, request: output(row) };
  });
}

export async function decideTransportRequest(id: number, decision: 'APPROVE'|'REJECT', reason: string | null, actorId: number | null) { return withTransaction(async (tx) => { const [request] = await sequelize.query<Row>('SELECT * FROM transport_subscription_requests WHERE id=:id FOR UPDATE', { replacements: { id }, type: QueryTypes.SELECT, transaction: tx }); if (!request || request.status !== 'PENDING') throw new ConflictError('The transport request is no longer pending.'); if (decision === 'REJECT') { await sequelize.query("UPDATE transport_subscription_requests SET status='REJECTED',reviewed_by=:actorId,reason=:reason,updated_at=NOW() WHERE id=:id", { replacements: { id, actorId, reason }, type: QueryTypes.UPDATE, transaction: tx }); return { request: output({ ...request, status: 'REJECTED' }) }; } const subscription = await subscribe({ personType: request.person_type, studentUserId: request.student_user_id, hrEmployeeId: request.hr_employee_id, routeVehicleId: request.route_vehicle_id, stopId: request.stop_id, startDate: request.start_date, feePlanId: request.fee_plan_id, actorId }); await sequelize.query("UPDATE transport_subscription_requests SET status='APPROVED',reviewed_by=:actorId,reason=:reason,updated_at=NOW() WHERE id=:id", { replacements: { id, actorId, reason }, type: QueryTypes.UPDATE, transaction: tx }); return { request: output({ ...request, status: 'APPROVED' }), subscription }; }); }
