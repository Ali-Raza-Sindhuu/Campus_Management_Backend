import * as payables from '../../modules/finance/payables.service.js';
import * as purchasing from '../../modules/finance/purchasing.service.js';
import { moveApplication } from '../../modules/hr/hiring.service.js';
import { createOfferLink } from '../../modules/hr/offers.service.js';
import { day, demoTools, staffUser } from './demo.js';

/** Cost centres and purchase orders in every state (docs/13 F27, F28), an open job offer (HR22), bus stops on the map (TP9) and a warden of one hostel (RS11). */
export const productionSafe = false;

/** Approximate places of the demo stops. */
const PLACES = {
  'DHA Phase 5': [31.4622, 74.4180], 'Cavalry Ground': [31.4990, 74.3650], 'Walton Road': [31.4870, 74.3560], 'Model Town Link Road': [31.4720, 74.3180], 'Faisal Town': [31.4780, 74.3040],
  'Barkat Market': [31.5010, 74.3190], 'Johar Town G Block': [31.4640, 74.2800], 'Wapda Town': [31.4310, 74.2650], 'Thokar Niaz Baig': [31.4710, 74.2420], Shahdara: [31.6210, 74.2840],
  'Ravi Road': [31.5930, 74.3030], 'Data Darbar': [31.5790, 74.3050], 'Mall Road': [31.5600, 74.3240],
};

export async function run(sequelize) {
  const tools = demoTools(sequelize, 'purchasing and services'); const { rows, one, exec, actor, part } = tools;
  const accountant = await actor('accountant'); const manager = await actor('finance.manager');

  await part('cost centres', 'cost_centers', async () => {
    const department = async (code) => { const found = await one('SELECT id FROM departments WHERE code = :code AND deleted_at IS NULL', { code }); return found ? Number(found.id) : null; };
    const CENTRES = [['CC-CS', 'Computer Science labs', await department('CS')], ['CC-LIB', 'Library', null], ['CC-HOS', 'Hostels', null], ['CC-EST', 'Buildings and gardens', null], ['CC-HR', 'Human resources office', await department('HRO')]];
    for (const [code, name, departmentId] of CENTRES) await purchasing.saveCostCenter(null, { code, name, departmentId, status: 'active' }, manager);
    return CENTRES.length;
  });

  await part('purchase orders', 'purchase_orders', async () => {
    const vendor = async (code) => (await one("SELECT id FROM vendors WHERE code = :code AND status = 'active'", { code }) ?? await one("SELECT id FROM vendors WHERE status = 'active' ORDER BY id LIMIT 1"))?.id;
    const centre = async (code) => Number((await one('SELECT id FROM cost_centers WHERE code = :code', { code }))?.id) || undefined;
    const account = Number((await one("SELECT id FROM chart_of_accounts WHERE code = '5140'")).id);
    // vendor, centre, days ago, what for, tax, lines [text, quantity, price], how far it goes
    const ORDERS = [
      ['PAPERLINE', 'CC-LIB', 24, 'Shelf labels and book covers', 1800, [['Barcode label sheets, pack of 100', 10, 950], ['Clear book covers, roll', 5, 1700]], 'billed'],
      ['COOLAIR', 'CC-HOS', 16, 'Room heaters for the hostels', 21600, [['Gas heater with thermostat', 12, 14500], ['Fitting and safety check', 12, 500]], 'partly'],
      ['NETSPAN', 'CC-CS', 10, 'Network switches for Lab 2', 13500, [['24-port switch', 3, 28000], ['Patch cable 3 m', 60, 250]], 'received'],
      ['GREENSCAPE', 'CC-EST', 6, 'Spring plants for the main lawn', 0, [['Seasonal flower trays', 80, 450], ['Garden soil, trolley', 4, 6500]], 'approved'],
      ['PAPERLINE', 'CC-HR', 2, 'Personnel files and folders', 900, [['Personnel file with lock', 60, 180]], 'draft'],
      ['COOLAIR', 'CC-CS', 20, 'Second air conditioner for the server room', 0, [['Split unit 1.5 ton', 1, 198000]], 'cancelled'],
    ];
    for (const [code, center, ago, description, tax, lines, step] of ORDERS) {
      const input = { vendorId: Number(await vendor(code)), costCenterId: await centre(center), orderDate: day(-ago), neededBy: day(-ago + 21), description, tax, lines: lines.map(([text, quantity, unitPrice]) => ({ description: text, quantity, unitPrice, expenseAccountId: account })) };
      let order = await purchasing.saveOrder(null, input, accountant);
      if (step === 'draft') continue;
      if (step === 'cancelled') { await purchasing.cancelOrder(order.id, order.version, accountant); continue; }
      order = await purchasing.approveOrder(order.id, order.version, manager);
      if (step === 'approved') continue;
      const part = step === 'partly' ? 7 / 12 : 1;
      order = await purchasing.receiveOrder(order.id, { version: order.version, lines: order.lines.map((line) => ({ id: Number(line.id), quantity: Math.round(line.quantity * part) })) }, accountant);
      if (step !== 'billed') continue;
      const { id } = await payables.createBill({ vendorId: input.vendorId, billNo: `${code.slice(0, 2)}-${order.orderNo.slice(-4)}`, billDate: day(-ago + 6), dueDate: day(-ago + 36), description, tax, purchaseOrderId: Number(order.id), costCenterId: input.costCenterId, lines: input.lines.map((line) => ({ description: line.description, amount: line.quantity * line.unitPrice, expenseAccountId: account })) }, accountant);
      await payables.approveBill(id, manager);
    }
    return ORDERS.length;
  });

  await part('job offer', 'job_offers', async () => {
    const office = await actor('emp-2018-0001');
    const waiting = () => one("SELECT id FROM candidate_applications WHERE stage = 'offered' AND offered_joining_date >= :soon ORDER BY id LIMIT 1", { soon: day(14) });
    const chosen = await waiting() ? null : await one("SELECT id, version FROM candidate_applications WHERE stage = 'selected' ORDER BY id LIMIT 1");
    if (chosen) await moveApplication(Number(chosen.id), { stage: 'offered', version: Number(chosen.version), offeredSalary: 165000, offeredJoiningDate: day(35) }, office);
    const offer = await waiting(); if (!offer) return 0;
    await createOfferLink(Number(offer.id), { replyBy: day(10) }, office);
    return 1;
  });

  await part('bus stops on the map', 'transport_stops', async () => {
    let count = 0;
    for (const stop of await rows('SELECT id, name FROM transport_stops WHERE latitude IS NULL')) {
      const place = PLACES[stop.name]; if (!place) continue;
      await exec('UPDATE transport_stops SET latitude = :latitude, longitude = :longitude WHERE id = :id', { id: stop.id, latitude: place[0], longitude: place[1] }); count += 1;
    }
    return count;
  }, 'latitude IS NOT NULL');

  await part('warden of one hostel', 'user_roles', async () => {
    const hall = await one("SELECT id FROM buildings WHERE building_type = 'hostel' AND gender_restriction = 'female' AND deleted_at IS NULL ORDER BY id LIMIT 1");
    if (!hall) return 0;
    const id = await staffUser(tools, { username: 'girls.warden', fullName: 'Rubina Tariq', role: 'HOSTEL_WARDEN' });
    await exec("UPDATE user_roles SET scope_type = 'building', scope_id = :hall WHERE user_id = :id AND role_id = (SELECT id FROM roles WHERE code = 'HOSTEL_WARDEN')", { id, hall: hall.id });
    return 1;
  }, "scope_type = 'building'");
}
