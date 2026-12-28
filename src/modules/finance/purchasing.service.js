import { sequelize } from '../../db/connection.js';
import { insertRow } from '../../shared/db/query.js';
import { audit } from '../identity/index.js';
import { assertSod, exec, fail, MONEY, nextNumber, notFound, one, round2, rows } from './shared.js';

/** Cost centres (F28) and purchase orders (F27) — docs/13 §10.0 (A-609 tab, A-615). */

const wrongField = (path, message) => fail(422, 'VALIDATION_FAILED', 'Please correct the highlighted fields', [{ path, message }]);
const QUANTITIES = [...MONEY, 'quantity', 'unitPrice', 'receivedQty', 'version', 'billed', 'receivedValue', 'billable'];

// ── Cost centres: spent = posted expense lines of the centre in the fiscal year that holds today ─
export const listCostCenters = () => rows(`SELECT c.id, c.code, c.name, c.department_id, c.status, d.name AS department_name,
    (SELECT COALESCE(SUM(l.debit - l.credit), 0) FROM journal_lines l JOIN journal_entries j ON j.id = l.journal_entry_id JOIN chart_of_accounts a ON a.id = l.account_id
      JOIN fiscal_years y ON CURRENT_DATE BETWEEN y.starts_on AND y.ends_on
      WHERE l.cost_center_id = c.id AND a.account_type = 'expense' AND j.status IN ('posted', 'reversed') AND j.entry_date BETWEEN y.starts_on AND y.ends_on) AS spent
  FROM cost_centers c LEFT JOIN departments d ON d.id = c.department_id ORDER BY c.status, c.code`);

export async function saveCostCenter(id, data, actor) {
  if (id && !await one('SELECT id FROM cost_centers WHERE id = :id', { id })) throw notFound('Cost centre');
  if (await one('SELECT id FROM cost_centers WHERE code = :code AND id <> :id', { code: data.code, id: id ?? 0 })) throw fail(409, 'DUPLICATE_CODE', 'Please correct the highlighted fields', [{ path: 'code', message: 'This code is already used' }]);
  if (data.departmentId && !await one('SELECT id FROM departments WHERE id = :departmentId AND deleted_at IS NULL', data)) throw wrongField('departmentId', 'Choose a department');
  const values = { code: data.code, name: data.name, departmentId: data.departmentId ?? null, status: data.status };
  if (id) await exec('UPDATE cost_centers SET code = :code, name = :name, department_id = :departmentId, status = :status WHERE id = :id', { ...values, id });
  else id = await insertRow('cost_centers', values);
  await audit({ userId: actor.userId, action: 'save', entityType: 'cost_center', entityId: id, after: values, context: actor.context });
  return { id };
}
/** A centre that may be put on something new. */
export async function openCostCenter(id, path, transaction) {
  if (id && !await one("SELECT id FROM cost_centers WHERE id = :id AND status = 'active'", { id }, transaction)) throw wrongField(path, 'Choose an active cost centre');
}

// ── Purchase orders: draft → approved by another person → received (in parts) → billed ─
const ORDER = `SELECT o.id, o.order_no, o.vendor_id, o.cost_center_id, o.order_date, o.needed_by, o.description, o.subtotal, o.tax, o.total, o.status, o.version, o.created_by, o.approved_at, v.name AS vendor_name, v.code AS vendor_code,
    v.phone AS vendor_phone, v.email AS vendor_email, v.address AS vendor_address, v.tax_id AS vendor_tax_id, c.code AS cost_center_code, c.name AS cost_center_name, cu.full_name AS created_by_name, au.full_name AS approved_by_name,
    (SELECT COALESCE(SUM(b.total), 0) FROM bills b WHERE b.purchase_order_id = o.id AND b.status <> 'cancelled') AS billed,
    (SELECT COALESCE(SUM(l.received_qty * l.unit_price), 0) FROM purchase_order_lines l WHERE l.order_id = o.id) AS received_value
  FROM purchase_orders o JOIN vendors v ON v.id = o.vendor_id LEFT JOIN cost_centers c ON c.id = o.cost_center_id LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users au ON au.id = o.approved_by`;

/** What may still be billed: the received goods with their share of the tax, less the bills already entered. */
export function billable({ subtotal, total, receivedValue, billed }) {
  if (!Number(subtotal)) return 0;
  return Math.max(0, round2((Number(receivedValue) * Number(total)) / Number(subtotal) - Number(billed)));
}
const shape = (row) => ({ ...row, billable: billable(row) });

export const listOrders = async () => (await rows(`${ORDER} ORDER BY o.order_date DESC, o.id DESC LIMIT 1000`, {}, undefined, QUANTITIES)).map(shape);
export async function getOrder(id) {
  const order = await one(`${ORDER} WHERE o.id = :id`, { id }, undefined, QUANTITIES);
  if (!order) throw notFound('Purchase order');
  const lines = await rows(`SELECT l.id, l.description, l.quantity, l.unit_price, l.amount, l.received_qty, l.expense_account_id, a.code AS account_code, a.name AS account_name
    FROM purchase_order_lines l LEFT JOIN chart_of_accounts a ON a.id = l.expense_account_id WHERE l.order_id = :id ORDER BY l.id`, { id }, undefined, QUANTITIES);
  const bills = await rows('SELECT id, bill_no, bill_date, total, status FROM bills WHERE purchase_order_id = :id ORDER BY id', { id });
  return { ...shape(order), lines, bills };
}

const locked = async (id, version, transaction) => {
  const order = await one('SELECT id, order_no, status, version, created_by FROM purchase_orders WHERE id = :id FOR UPDATE', { id }, transaction, ['version']);
  if (!order) throw notFound('Purchase order');
  if (order.version !== version) throw fail(409, 'VERSION_CONFLICT', 'This order changed. Reload and try again.');
  return order;
};

export async function saveOrder(id, data, actor) {
  const orderId = await sequelize.transaction(async (transaction) => {
    if (!await one("SELECT id FROM vendors WHERE id = :vendorId AND status = 'active'", data, transaction)) throw wrongField('vendorId', 'Choose an active vendor');
    if (data.neededBy && data.neededBy < data.orderDate) throw wrongField('neededBy', 'This date cannot be before the order date');
    await openCostCenter(data.costCenterId, 'costCenterId', transaction);
    for (const [index, line] of data.lines.entries()) {
      if (line.expenseAccountId && !await one("SELECT id FROM chart_of_accounts WHERE id = :expenseAccountId AND account_type = 'expense' AND is_postable = 1 AND status = 'active'", line, transaction)) throw wrongField(`lines.${index}.expenseAccountId`, 'Choose an active expense account');
    }
    const lines = data.lines.map((line) => ({ description: line.description, quantity: line.quantity, unitPrice: line.unitPrice, amount: round2(line.quantity * line.unitPrice), expenseAccountId: line.expenseAccountId ?? null }));
    const subtotal = round2(lines.reduce((sum, line) => sum + line.amount, 0));
    const head = { vendorId: data.vendorId, costCenterId: data.costCenterId ?? null, orderDate: data.orderDate, neededBy: data.neededBy ?? null, description: data.description, subtotal, tax: data.tax, total: round2(subtotal + data.tax) };
    let target = id;
    if (id) {
      if ((await locked(id, data.version, transaction)).status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft order can be changed.');
      await exec(`UPDATE purchase_orders SET vendor_id = :vendorId, cost_center_id = :costCenterId, order_date = :orderDate, needed_by = :neededBy, description = :description, subtotal = :subtotal, tax = :tax, total = :total, version = version + 1 WHERE id = :id`, { ...head, id }, transaction);
      await exec('DELETE FROM purchase_order_lines WHERE order_id = :id', { id }, transaction);
    } else target = await insertRow('purchase_orders', { ...head, orderNo: await nextNumber('PO', data.orderDate, transaction), status: 'draft', createdBy: actor.userId }, transaction);
    for (const line of lines) await insertRow('purchase_order_lines', { orderId: target, ...line }, transaction);
    return target;
  });
  await audit({ userId: actor.userId, action: id ? 'update' : 'create', entityType: 'purchase_order', entityId: orderId, after: data, context: actor.context });
  return getOrder(orderId);
}

export async function approveOrder(id, version, actor) {
  await sequelize.transaction(async (transaction) => {
    const order = await locked(id, version, transaction);
    if (order.status !== 'draft') throw fail(409, 'INVALID_STATE', 'Only a draft order can be approved.');
    assertSod(order.createdBy, actor, 'You wrote this order, so someone else must approve it.');
    await exec("UPDATE purchase_orders SET status = 'approved', approved_by = :userId, approved_at = NOW(3), version = version + 1 WHERE id = :id", { id, userId: actor.userId }, transaction);
  });
  await audit({ userId: actor.userId, action: 'approve', entityType: 'purchase_order', entityId: id, context: actor.context });
  return getOrder(id);
}

/** Adds what arrived now to each line; never more than was ordered. */
export async function receiveOrder(id, { version, lines }, actor) {
  await sequelize.transaction(async (transaction) => {
    const order = await locked(id, version, transaction);
    if (!['approved', 'partly_received'].includes(order.status)) throw fail(409, 'INVALID_STATE', 'Goods can be received only on an approved order.');
    const have = await rows('SELECT id, quantity, received_qty FROM purchase_order_lines WHERE order_id = :id', { id }, transaction, ['quantity', 'receivedQty']);
    if (new Set(lines.map((line) => line.id)).size !== lines.length) throw fail(422, 'VALIDATION_FAILED', 'A line stands twice.');
    for (const [index, line] of lines.entries()) {
      const row = have.find((item) => Number(item.id) === line.id);
      if (!row) throw notFound('Order line');
      if (round2(row.receivedQty + line.quantity) > row.quantity) throw wrongField(`lines.${index}.quantity`, `At most ${round2(row.quantity - row.receivedQty)} are still open`);
      row.receivedQty = round2(row.receivedQty + line.quantity);
      await exec('UPDATE purchase_order_lines SET received_qty = :receivedQty WHERE id = :id', row, transaction);
    }
    const status = have.every((row) => row.receivedQty >= row.quantity) ? 'received' : 'partly_received';
    await exec('UPDATE purchase_orders SET status = :status, version = version + 1 WHERE id = :id', { id, status }, transaction);
  });
  await audit({ userId: actor.userId, action: 'receive', entityType: 'purchase_order', entityId: id, after: { lines }, context: actor.context });
  return getOrder(id);
}

export async function cancelOrder(id, version, actor) {
  await sequelize.transaction(async (transaction) => {
    const order = await locked(id, version, transaction);
    if (!['draft', 'approved'].includes(order.status)) throw fail(409, 'INVALID_STATE', 'Goods have already arrived on this order.');
    await exec("UPDATE purchase_orders SET status = 'cancelled', version = version + 1 WHERE id = :id", { id }, transaction);
  });
  await audit({ userId: actor.userId, action: 'cancel', entityType: 'purchase_order', entityId: id, context: actor.context });
  return getOrder(id);
}

/** F27 — a bill on an order: same vendor, and never more than what arrived. Locks the order; answers its cost centre. */
export async function checkOrderBill({ purchaseOrderId, vendorId, total }, transaction) {
  if (!await one('SELECT id FROM purchase_orders WHERE id = :purchaseOrderId FOR UPDATE', { purchaseOrderId }, transaction)) throw wrongField('purchaseOrderId', 'Choose a purchase order');
  const order = await one(`${ORDER} WHERE o.id = :purchaseOrderId`, { purchaseOrderId }, transaction, QUANTITIES);
  if (Number(order.vendorId) !== Number(vendorId)) throw wrongField('vendorId', `${order.orderNo} was placed with ${order.vendorName}`);
  const open = billable(order);
  if (total > open + 0.5) throw fail(409, 'ORDER_LIMIT', `Goods for PKR ${open.toLocaleString('en-US')} have arrived on ${order.orderNo} and are not billed yet. This bill is PKR ${round2(total).toLocaleString('en-US')}.`);
  return order.costCenterId;
}
